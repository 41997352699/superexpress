import fs from 'fs';
import path from 'path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  Browsers,
  BufferJSON,
  DisconnectReason,
  fetchLatestBaileysVersion,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
  type WASocket,
} from '@whiskeysockets/baileys';
import { eq, like } from 'drizzle-orm';
import { db, getAppSecret, setAppSecret } from './db.ts';
import { appSecrets, users } from '../src/db/schema.ts';

const WA_COURIER_CONFIG_KEY = 'whatsapp_courier_config:v1';
const WA_COURIER_OUTBOX_KEY = 'whatsapp_courier_outbox:v1';
const WA_AUTH_PREFIX = 'whatsapp_baileys_v1:';
const WA_DISPATCHED_PREFIX = 'whatsapp_courier_dispatched:';
const DEFAULT_SENDER_PHONE = '(41) 99735-2699';

export interface CourierWhatsAppConfig {
  enabled: boolean;
  sender_phone: string;
  send_text: boolean;
  send_audio: boolean;
}

export interface CourierWhatsAppStatus {
  connectionState: 'disconnected' | 'connecting' | 'qr_ready' | 'pairing_ready' | 'connected';
  connectedPhone: string | null;
  connectedName: string | null;
  qrDataUrl: string | null;
  pairingCode: string | null;
  lastError: string | null;
  lastConnectedAt: string | null;
  senderPhone: string;
  hasSavedSession: boolean;
}

export interface CourierWhatsAppDispatchLog {
  id: string;
  order_id: number;
  order_code: string;
  courier_id: number;
  courier_name: string;
  phone: string;
  text_sent: boolean;
  audio_sent: boolean;
  status: 'sent' | 'partial' | 'failed' | 'skipped';
  error?: string;
  reason?: string;
  created_at: string;
}

type SseBroadcastFn = (event: string, data: unknown) => void;
let sseAdminBroadcaster: SseBroadcastFn | null = null;

export function registerWhatsAppSseBroadcaster(fn: SseBroadcastFn): void {
  sseAdminBroadcaster = fn;
}

function emitAdminEvent(event: string, data: unknown): void {
  try {
    sseAdminBroadcaster?.(event, data);
  } catch {
    // ignore SSE broadcast error
  }
}

export function normalizeBrPhoneDigits(raw: string | null | undefined): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 10) return '';
  return digits.startsWith('55') ? digits : `55${digits}`;
}

function formatBrPhoneDisplay(digits: string | null | undefined): string | null {
  const clean = String(digits || '').replace(/\D/g, '');
  if (!clean) return null;
  const local = clean.startsWith('55') && clean.length >= 12 ? clean.slice(2) : clean;
  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }
  if (local.length === 10) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  }
  return `+${clean}`;
}

function formatMoneyBrl(val: unknown): string {
  const num = Number(val);
  const safe = Number.isFinite(num) ? num : 0;
  return `R$ ${safe.toFixed(2).replace('.', ',')}`;
}

export async function getCourierWhatsAppConfig(): Promise<CourierWhatsAppConfig> {
  try {
    const raw = await getAppSecret(WA_COURIER_CONFIG_KEY);
    if (!raw) {
      return {
        enabled: true,
        sender_phone: DEFAULT_SENDER_PHONE,
        send_text: true,
        send_audio: true,
      };
    }
    const parsed = JSON.parse(raw);
    return {
      enabled: parsed?.enabled !== false,
      sender_phone:
        typeof parsed?.sender_phone === 'string' && parsed.sender_phone.trim()
          ? parsed.sender_phone.trim()
          : DEFAULT_SENDER_PHONE,
      send_text: parsed?.send_text !== false,
      send_audio: parsed?.send_audio !== false,
    };
  } catch {
    return {
      enabled: true,
      sender_phone: DEFAULT_SENDER_PHONE,
      send_text: true,
      send_audio: true,
    };
  }
}

export async function saveCourierWhatsAppConfig(
  patch: Partial<CourierWhatsAppConfig>
): Promise<CourierWhatsAppConfig> {
  const current = await getCourierWhatsAppConfig();
  const next: CourierWhatsAppConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    sender_phone:
      patch.sender_phone !== undefined
        ? String(patch.sender_phone || '').trim().slice(0, 32) || DEFAULT_SENDER_PHONE
        : current.sender_phone,
    send_text: patch.send_text !== undefined ? Boolean(patch.send_text) : current.send_text,
    send_audio: patch.send_audio !== undefined ? Boolean(patch.send_audio) : current.send_audio,
  };
  await setAppSecret(WA_COURIER_CONFIG_KEY, JSON.stringify(next));
  return next;
}

export async function getCourierWhatsAppOutbox(): Promise<CourierWhatsAppDispatchLog[]> {
  try {
    const raw = await getAppSecret(WA_COURIER_OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function appendCourierWhatsAppOutbox(entry: CourierWhatsAppDispatchLog): Promise<void> {
  try {
    const cur = await getCourierWhatsAppOutbox();
    const next = [entry, ...cur].slice(0, 50);
    await setAppSecret(WA_COURIER_OUTBOX_KEY, JSON.stringify(next));
  } catch {
    // ignore storage warning
  }
}

// =========================================================================
// PostgreSQL-backed Baileys AuthenticationState (persisted in app_secrets)
// =========================================================================
async function hasSavedBaileysCreds(): Promise<boolean> {
  try {
    const raw = await getAppSecret(`${WA_AUTH_PREFIX}creds`);
    if (!raw) return false;
    const parsed = JSON.parse(raw, BufferJSON.reviver);
    return Boolean(parsed?.me?.id || parsed?.registered);
  } catch {
    return false;
  }
}

async function clearPostgresBaileysAuthState(): Promise<void> {
  try {
    await db.delete(appSecrets).where(like(appSecrets.key, `${WA_AUTH_PREFIX}%`));
  } catch (err) {
    console.warn('[WhatsApp Baileys] Failed clearing auth state:', (err as any)?.message || err);
  }
}

async function usePostgresAuthState(): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}> {
  const memoryCache = new Map<string, any>();

  const existingRows = await db
    .select({ key: appSecrets.key, value: appSecrets.value })
    .from(appSecrets)
    .where(like(appSecrets.key, `${WA_AUTH_PREFIX}%`));

  for (const row of existingRows) {
    try {
      memoryCache.set(row.key, JSON.parse(row.value, BufferJSON.reviver));
    } catch {
      // ignore corrupted entry
    }
  }

  const credsKey = `${WA_AUTH_PREFIX}creds`;
  const creds: AuthenticationCreds = memoryCache.get(credsKey) || initAuthCreds();
  memoryCache.set(credsKey, creds);

  const writeKey = async (fullKey: string, value: unknown): Promise<void> => {
    memoryCache.set(fullKey, value);
    await setAppSecret(fullKey, JSON.stringify(value, BufferJSON.replacer));
  };

  const removeKey = async (fullKey: string): Promise<void> => {
    memoryCache.delete(fullKey);
    await db.delete(appSecrets).where(eq(appSecrets.key, fullKey)).catch(() => {});
  };

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const data: { [id: string]: SignalDataTypeMap[T] } = {};
          for (const id of ids) {
            const fullKey = `${WA_AUTH_PREFIX}${type}:${id}`;
            let value = memoryCache.get(fullKey);
            if (value === undefined) {
              const raw = await getAppSecret(fullKey);
              if (raw) {
                try {
                  value = JSON.parse(raw, BufferJSON.reviver);
                  memoryCache.set(fullKey, value);
                } catch {
                  value = undefined;
                }
              }
            }
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            if (value !== null && value !== undefined) {
              data[id] = value;
            }
          }
          return data;
        },
        set: async (data: SignalDataSet) => {
          const ops: Promise<void>[] = [];
          for (const category of Object.keys(data) as Array<keyof SignalDataTypeMap>) {
            const bucket = data[category];
            if (!bucket) continue;
            for (const id of Object.keys(bucket)) {
              const value = bucket[id];
              const fullKey = `${WA_AUTH_PREFIX}${category}:${id}`;
              if (value) {
                ops.push(writeKey(fullKey, value));
              } else {
                ops.push(removeKey(fullKey));
              }
            }
          }
          await Promise.all(ops);
        },
      },
    },
    saveCreds: async () => {
      await writeKey(credsKey, creds);
    },
  };
}

// =========================================================================
// Socket Lifecycle Manager
// =========================================================================
let activeSocket: WASocket | null = null;
let socketSeq = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let connectInFlight: Promise<CourierWhatsAppStatus> | null = null;
let pendingConnectMode: 'qr' | 'pairing' = 'qr';
let pendingPairingPhone = '';
let pairingRequestedForSeq = 0;
let manualDisconnectFlag = false;

const runtimeStatus: {
  connectionState: CourierWhatsAppStatus['connectionState'];
  connectedPhone: string | null;
  connectedName: string | null;
  qrDataUrl: string | null;
  pairingCode: string | null;
  lastError: string | null;
  lastConnectedAt: string | null;
} = {
  connectionState: 'disconnected',
  connectedPhone: null,
  connectedName: null,
  qrDataUrl: null,
  pairingCode: null,
  lastError: null,
  lastConnectedAt: null,
};

function clearReconnectTimer(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

export async function getCourierWhatsAppStatus(): Promise<CourierWhatsAppStatus> {
  const [cfg, hasSavedSession] = await Promise.all([
    getCourierWhatsAppConfig(),
    hasSavedBaileysCreds(),
  ]);
  return {
    ...runtimeStatus,
    senderPhone: cfg.sender_phone || DEFAULT_SENDER_PHONE,
    hasSavedSession,
  };
}

async function broadcastStatus(): Promise<void> {
  const status = await getCourierWhatsAppStatus();
  emitAdminEvent('whatsapp_courier_status', { status });
}

function closeActiveSocketSilently(): void {
  if (!activeSocket) return;
  const sock = activeSocket;
  activeSocket = null;
  try {
    sock.ev.removeAllListeners('connection.update');
    sock.ev.removeAllListeners('creds.update');
    sock.end(undefined);
  } catch {
    // ignore cleanup error
  }
}

export async function connectCourierWhatsApp(opts?: {
  mode?: 'qr' | 'pairing';
  phone?: string;
  autoRestore?: boolean;
}): Promise<CourierWhatsAppStatus> {
  if (connectInFlight && opts?.autoRestore) {
    return connectInFlight;
  }

  const run = async (): Promise<CourierWhatsAppStatus> => {
    clearReconnectTimer();
    manualDisconnectFlag = false;

    const cfg = await getCourierWhatsAppConfig();
    const targetMode: 'qr' | 'pairing' = opts?.mode === 'pairing' ? 'pairing' : 'qr';
    const pairingDigits = normalizeBrPhoneDigits(opts?.phone || cfg.sender_phone || DEFAULT_SENDER_PHONE);

    if (opts?.autoRestore) {
      const hasSession = await hasSavedBaileysCreds();
      if (!hasSession) {
        return getCourierWhatsAppStatus();
      }
    }

    // If not autoRestore and requesting a fresh pairing/QR while disconnected or resetting, clear stale un-registered creds
    if (!opts?.autoRestore) {
      const savedRegistered = await hasSavedBaileysCreds();
      if (activeSocket && runtimeStatus.connectionState === 'connected') {
        return getCourierWhatsAppStatus();
      }
      if (!savedRegistered) {
        await clearPostgresBaileysAuthState();
      }
    }

    pendingConnectMode = targetMode;
    pendingPairingPhone = pairingDigits;
    pairingRequestedForSeq = 0;

    closeActiveSocketSilently();

    runtimeStatus.connectionState = 'connecting';
    runtimeStatus.qrDataUrl = null;
    runtimeStatus.pairingCode = null;
    runtimeStatus.lastError = null;
    await broadcastStatus();

    const seq = ++socketSeq;
    const { state, saveCreds } = await usePostgresAuthState();

    let waVersion: [number, number, number] | undefined;
    try {
      const latest = await Promise.race([
        fetchLatestBaileysVersion(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
      if (latest?.version) waVersion = latest.version;
    } catch {
      // fallback to Baileys default bundled version
    }

    const sock = makeWASocket({
      auth: state,
      ...(waVersion ? { version: waVersion } : {}),
      browser: Browsers.macOS('Chrome'),
      logger: pino({ level: 'silent' }) as any,
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      connectTimeoutMs: 30_000,
      defaultQueryTimeoutMs: 25_000,
      keepAliveIntervalMs: 25_000,
    });

    activeSocket = sock;

    sock.ev.on('creds.update', async () => {
      if (seq !== socketSeq) return;
      try {
        await saveCreds();
      } catch (err) {
        console.warn('[WhatsApp] Failed saving creds:', (err as any)?.message || err);
      }
    });

    sock.ev.on('connection.update', async (update) => {
      if (seq !== socketSeq) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        if (pendingConnectMode === 'pairing' && !state.creds.registered && pendingPairingPhone) {
          if (pairingRequestedForSeq !== seq) {
            pairingRequestedForSeq = seq;
            try {
              const rawCode = await sock.requestPairingCode(pendingPairingPhone);
              const formatted =
                rawCode.length === 8 ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}` : rawCode;
              runtimeStatus.pairingCode = formatted;
              runtimeStatus.qrDataUrl = null;
              runtimeStatus.connectionState = 'pairing_ready';
              runtimeStatus.lastError = null;
              await broadcastStatus();
            } catch (err: any) {
              runtimeStatus.lastError =
                err?.message || 'Não foi possível gerar o código de pareamento. Tente via QR Code.';
              // Fallback to rendering QR Code so admin is never stuck
              try {
                runtimeStatus.qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
                runtimeStatus.connectionState = 'qr_ready';
              } catch {
                // ignore
              }
              await broadcastStatus();
            }
          }
        } else {
          try {
            runtimeStatus.qrDataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 1 });
            runtimeStatus.pairingCode = null;
            runtimeStatus.connectionState = 'qr_ready';
            runtimeStatus.lastError = null;
            await broadcastStatus();
          } catch (err: any) {
            runtimeStatus.lastError = err?.message || 'Falha ao gerar QR Code.';
            await broadcastStatus();
          }
        }
      }

      if (connection === 'open') {
        reconnectAttempts = 0;
        const rawJid = sock.user?.id || state.creds.me?.id || '';
        const digits = rawJid.split(':')[0].split('@')[0];
        runtimeStatus.connectionState = 'connected';
        runtimeStatus.connectedPhone = formatBrPhoneDisplay(digits) || digits || null;
        runtimeStatus.connectedName = sock.user?.name || state.creds.me?.name || null;
        runtimeStatus.qrDataUrl = null;
        runtimeStatus.pairingCode = null;
        runtimeStatus.lastError = null;
        runtimeStatus.lastConnectedAt = new Date().toISOString();
        console.log(
          `[WhatsApp Baileys] Connected as ${runtimeStatus.connectedPhone || 'unknown'} (${runtimeStatus.connectedName || 'Central'})`
        );
        await broadcastStatus();
      } else if (connection === 'close') {
        const statusCode = Number((lastDisconnect?.error as any)?.output?.statusCode || 0);
        const errMsg = String((lastDisconnect?.error as any)?.message || '');
        const isLoggedOut =
          statusCode === DisconnectReason.loggedOut ||
          statusCode === 401 ||
          errMsg.toLowerCase().includes('logged out');

        if (activeSocket === sock) {
          activeSocket = null;
        }

        if (manualDisconnectFlag) {
          runtimeStatus.connectionState = 'disconnected';
          runtimeStatus.qrDataUrl = null;
          runtimeStatus.pairingCode = null;
          await broadcastStatus();
          return;
        }

        if (isLoggedOut) {
          await clearPostgresBaileysAuthState();
          runtimeStatus.connectionState = 'disconnected';
          runtimeStatus.connectedPhone = null;
          runtimeStatus.connectedName = null;
          runtimeStatus.qrDataUrl = null;
          runtimeStatus.pairingCode = null;
          runtimeStatus.lastError = 'Sessão do WhatsApp desconectada no celular. Conecte novamente.';
          await broadcastStatus();
          return;
        }

        // Wait for QR/pairing or reconnect saved session
        const hasCreds = await hasSavedBaileysCreds();
        if (!hasCreds && statusCode === DisconnectReason.restartRequired) {
          // Restart required right after QR scan
          reconnectTimer = setTimeout(() => {
            connectCourierWhatsApp({ mode: pendingConnectMode, phone: pendingPairingPhone }).catch(() => {});
          }, 1000);
          return;
        }

        if (!hasCreds && statusCode === DisconnectReason.timedOut) {
          runtimeStatus.connectionState = 'disconnected';
          runtimeStatus.qrDataUrl = null;
          runtimeStatus.pairingCode = null;
          runtimeStatus.lastError = 'Tempo limite para leitura do QR Code expirado. Gere novamente.';
          await broadcastStatus();
          return;
        }

        if (hasCreds || statusCode === DisconnectReason.restartRequired) {
          reconnectAttempts += 1;
          const delayMs = Math.min(30_000, 1500 * Math.pow(1.6, Math.min(reconnectAttempts, 5)));
          runtimeStatus.connectionState = 'connecting';
          runtimeStatus.lastError =
            statusCode === 440
              ? 'Conflito de sessão WhatsApp (440). Reconectando...'
              : errMsg || 'Reconectando WhatsApp da Central...';
          await broadcastStatus();
          reconnectTimer = setTimeout(() => {
            connectCourierWhatsApp({ autoRestore: true }).catch(() => {});
          }, delayMs);
        } else {
          runtimeStatus.connectionState = 'disconnected';
          runtimeStatus.qrDataUrl = null;
          runtimeStatus.pairingCode = null;
          runtimeStatus.lastError = errMsg || 'Conexão encerrada. Clique em Conectar para gerar novo QR Code.';
          await broadcastStatus();
        }
      }
    });

    return getCourierWhatsAppStatus();
  };

  connectInFlight = run().finally(() => {
    connectInFlight = null;
  });
  return connectInFlight;
}

export async function disconnectCourierWhatsApp(): Promise<CourierWhatsAppStatus> {
  manualDisconnectFlag = true;
  clearReconnectTimer();
  const sock = activeSocket;
  socketSeq += 1;
  if (sock) {
    try {
      await sock.logout().catch(() => {});
    } catch {
      // ignore logout error
    }
    try {
      sock.end(undefined);
    } catch {
      // ignore
    }
    activeSocket = null;
  }
  await clearPostgresBaileysAuthState();
  runtimeStatus.connectionState = 'disconnected';
  runtimeStatus.connectedPhone = null;
  runtimeStatus.connectedName = null;
  runtimeStatus.qrDataUrl = null;
  runtimeStatus.pairingCode = null;
  runtimeStatus.lastError = null;
  await broadcastStatus();
  return getCourierWhatsAppStatus();
}

export async function restoreCourierWhatsAppIfSaved(): Promise<void> {
  try {
    const hasCreds = await hasSavedBaileysCreds();
    if (!hasCreds) return;
    await connectCourierWhatsApp({ autoRestore: true });
  } catch (err) {
    console.warn('[WhatsApp] Auto-restore warning:', (err as any)?.message || err);
  }
}

// =========================================================================
// Audio Loading + JID Resolution + Sending Text + Audio
// =========================================================================
const audioBufferCache = new Map<string, Buffer>();

function loadAlertAudioBuffer(isSiren: boolean): { buffer: Buffer; mimetype: string; filename: string } | null {
  const filename = isSiren ? 'whatsapp-alerta-sirene.ogg' : 'whatsapp-alerta-corrida.ogg';
  const cached = audioBufferCache.get(filename);
  if (cached) {
    return { buffer: cached, mimetype: 'audio/ogg; codecs=opus', filename };
  }
  const candidates = [
    path.resolve(process.cwd(), 'public', filename),
    path.resolve(process.cwd(), 'dist', filename),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const buf = fs.readFileSync(candidate);
        if (buf.length > 64) {
          audioBufferCache.set(filename, buf);
          return { buffer: buf, mimetype: 'audio/ogg; codecs=opus', filename };
        }
      }
    } catch {
      // try next path
    }
  }
  return null;
}

async function resolveTargetWhatsAppJid(sock: WASocket, rawPhone: string): Promise<string> {
  const digits = normalizeBrPhoneDigits(rawPhone);
  if (!digits) return '';

  const candidates = [digits];
  // Brazilian mobile 9-digit check: 55 + DDD (2) + 9 + 8 digits = 13 digits
  if (digits.startsWith('55') && digits.length === 13 && digits[4] === '9') {
    candidates.push(`${digits.slice(0, 4)}${digits.slice(5)}`);
  } else if (digits.startsWith('55') && digits.length === 12) {
    candidates.push(`${digits.slice(0, 4)}9${digits.slice(4)}`);
  }

  try {
    const check = await Promise.race([
      sock.onWhatsApp(...candidates),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 4000)),
    ]);
    if (Array.isArray(check)) {
      const found = check.find((item) => item?.exists && item?.jid);
      if (found?.jid) return found.jid;
    }
  } catch {
    // fallback to canonical jid
  }

  return `${digits}@s.whatsapp.net`;
}

export interface CourierRideMessageOrder {
  id: number;
  order_code: string;
  client_name: string;
  pickup_address: string;
  pickup_neighborhood?: string;
  pickup_city?: string;
  delivery_address: string;
  delivery_neighborhood?: string;
  delivery_city?: string;
  total_amount: number;
  courier_amount: number;
  payment_method: string;
  has_return?: number;
  is_full?: number;
  is_scheduled?: number;
  scheduled_for?: string | null;
  notes?: string;
  courier_instructions?: string;
}

export function buildCourierRideWhatsAppText(
  order: CourierRideMessageOrder,
  opts?: { courierName?: string; appBaseUrl?: string }
): string {
  const isFull = order.is_full === 1;
  const isScheduled = order.is_scheduled === 1;
  const header = isFull
    ? '🚨 *SIRENE FULL — NOVA CORRIDA SUPER EXPRESS!*'
    : isScheduled
    ? '⏰ *CORRIDA AGENDADA ABERTA — SUPER EXPRESS!*'
    : '🏍️ *NOVA CORRIDA — SUPER EXPRESS MOTOBOY!*';

  const coletaLocal = [order.pickup_address, order.pickup_neighborhood, order.pickup_city]
    .filter(Boolean)
    .join(' — ');
  const entregaLocal = [order.delivery_address, order.delivery_neighborhood, order.delivery_city]
    .filter(Boolean)
    .join(' — ');

  const payLabels: Record<string, string> = {
    dinheiro: 'Dinheiro',
    pix: 'PIX',
    cartao: 'Cartão',
    faturado: 'Faturado',
  };
  const payText = payLabels[String(order.payment_method || '').toLowerCase()] || order.payment_method || '';
  const baseUrl = String(opts?.appBaseUrl || process.env.APP_URL || '').replace(/\/+$/, '');
  const openUrl = baseUrl ? `${baseUrl}/?orderId=${order.id}` : '';

  const lines = [
    header,
    opts?.courierName ? `Olá *${opts.courierName.split(' ')[0]}*, chegou corrida perto de você!` : '',
    '',
    `📋 *Corrida:* ${order.order_code}`,
    `🏢 *Cliente:* ${order.client_name}`,
    `📍 *Coleta:* ${coletaLocal}`,
    `🏁 *Entrega:* ${entregaLocal}`,
    `💰 *Seu ganho:* ${formatMoneyBrl(order.courier_amount)} (Valor corrida: ${formatMoneyBrl(order.total_amount)}${payText ? ` · ${payText}` : ''})`,
    order.has_return === 1 ? '🔁 *Com retorno:* Sim' : '',
    isFull ? '⚡ *Modalidade:* FULL (Exclusiva)' : '',
    isScheduled && order.scheduled_for
      ? `📅 *Horário:* ${new Date(order.scheduled_for).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`
      : '',
    order.courier_instructions ? `📌 *Instruções:* ${order.courier_instructions}` : '',
    order.notes ? `📝 *Obs:* ${order.notes}` : '',
    openUrl ? `\n👉 *Abrir no app para aceitar:* ${openUrl}` : '\n👉 *Abra o app Super Express para aceitar agora!*',
  ];

  return lines.filter((l) => l !== '').join('\n');
}

async function sendTextAndAudioDirect(params: {
  phone: string;
  text: string;
  isSiren: boolean;
  sendText: boolean;
  sendAudio: boolean;
}): Promise<{ textSent: boolean; audioSent: boolean; error?: string }> {
  const sock = activeSocket;
  if (!sock || runtimeStatus.connectionState !== 'connected') {
    return {
      textSent: false,
      audioSent: false,
      error: 'WhatsApp da Central não conectado (escaneie o QR Code em Configurações → WhatsApp).',
    };
  }

  const jid = await resolveTargetWhatsAppJid(sock, params.phone);
  if (!jid) {
    return { textSent: false, audioSent: false, error: 'Número de telefone inválido.' };
  }

  let textSent = false;
  let audioSent = false;
  const errors: string[] = [];

  if (params.sendText) {
    try {
      await sock.sendMessage(jid, { text: params.text });
      textSent = true;
    } catch (err: any) {
      errors.push(`Texto: ${err?.message || 'falha no envio'}`);
    }
  }

  if (params.sendAudio) {
    const audioAsset = loadAlertAudioBuffer(params.isSiren);
    if (audioAsset) {
      try {
        if (textSent) {
          await new Promise((r) => setTimeout(r, 250));
        }
        await sock.sendMessage(jid, {
          audio: audioAsset.buffer,
          mimetype: audioAsset.mimetype,
          ptt: true,
        });
        audioSent = true;
      } catch (err: any) {
        errors.push(`Áudio: ${err?.message || 'falha no envio'}`);
      }
    } else {
      errors.push('Arquivo de áudio de alerta não encontrado.');
    }
  }

  return {
    textSent,
    audioSent,
    ...(errors.length > 0 ? { error: errors.join(' | ') } : {}),
  };
}

// In-memory + PostgreSQL deduplication per (orderId, courierId)
const dispatchedOrderCourierCache = new Map<number, Set<number>>();
const orderDispatchLocks = new Map<number, Promise<void>>();

async function withOrderDispatchLock(orderId: number, fn: () => Promise<void>): Promise<void> {
  const prev = orderDispatchLocks.get(orderId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  orderDispatchLocks.set(orderId, next);
  try {
    await next;
  } finally {
    if (orderDispatchLocks.get(orderId) === next) {
      orderDispatchLocks.delete(orderId);
    }
  }
}

async function getDispatchedSetForOrder(orderId: number): Promise<Set<number>> {
  let set = dispatchedOrderCourierCache.get(orderId);
  if (set) return set;
  set = new Set<number>();
  try {
    const raw = await getAppSecret(`${WA_DISPATCHED_PREFIX}${orderId}`);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        for (const id of arr) {
          const num = Number(id);
          if (Number.isInteger(num) && num > 0) set.add(num);
        }
      }
    }
  } catch {
    // ignore
  }
  dispatchedOrderCourierCache.set(orderId, set);
  return set;
}

async function saveDispatchedSetForOrder(orderId: number, set: Set<number>): Promise<void> {
  dispatchedOrderCourierCache.set(orderId, set);
  await setAppSecret(`${WA_DISPATCHED_PREFIX}${orderId}`, JSON.stringify(Array.from(set)));
}

export async function clearOrderWhatsAppDispatchHistory(orderId: number): Promise<void> {
  dispatchedOrderCourierCache.delete(orderId);
  await db
    .delete(appSecrets)
    .where(eq(appSecrets.key, `${WA_DISPATCHED_PREFIX}${orderId}`))
    .catch(() => {});
}

export async function notifyCouriersWhatsAppForOrder(params: {
  order: CourierRideMessageOrder;
  targetCourierIds: number[];
  forceResend?: boolean;
  reason?: string;
}): Promise<void> {
  const uniqueIds = Array.from(
    new Set((params.targetCourierIds || []).filter((id) => Number.isInteger(id) && id > 0))
  );
  if (uniqueIds.length === 0) return;

  const cfg = await getCourierWhatsAppConfig();
  if (!cfg.enabled) return;

  await withOrderDispatchLock(params.order.id, async () => {
    if (params.forceResend) {
      await clearOrderWhatsAppDispatchHistory(params.order.id);
    }
    const alreadyDispatched = await getDispatchedSetForOrder(params.order.id);
    const pendingIds = uniqueIds.filter((id) => !alreadyDispatched.has(id));
    if (pendingIds.length === 0) return;

    const courierRows = await db
      .select({
        id: users.id,
        full_name: users.full_name,
        phone: users.phone,
        role: users.role,
      })
      .from(users);

    const courierMap = new Map(
      courierRows.filter((u) => u.role === 'courier').map((u) => [u.id, u])
    );

    const isSiren = params.order.is_full === 1 || params.order.is_scheduled === 1;
    let changedSet = false;

    for (const cid of pendingIds) {
      const courier = courierMap.get(cid);
      if (!courier) continue;

      const phoneDigits = normalizeBrPhoneDigits(courier.phone);
      if (!phoneDigits) {
        const skippedLog: CourierWhatsAppDispatchLog = {
          id: `wa_c_${params.order.id}_${cid}_${Date.now()}`,
          order_id: params.order.id,
          order_code: params.order.order_code,
          courier_id: cid,
          courier_name: courier.full_name,
          phone: courier.phone || '',
          text_sent: false,
          audio_sent: false,
          status: 'skipped',
          error: 'Motoboy sem telefone válido cadastrado.',
          reason: params.reason,
          created_at: new Date().toISOString(),
        };
        await appendCourierWhatsAppOutbox(skippedLog);
        emitAdminEvent('whatsapp_courier_dispatch', { item: skippedLog });
        alreadyDispatched.add(cid);
        changedSet = true;
        continue;
      }

      const text = buildCourierRideWhatsAppText(params.order, {
        courierName: courier.full_name,
      });

      const sendRes = await sendTextAndAudioDirect({
        phone: phoneDigits,
        text,
        isSiren,
        sendText: cfg.send_text,
        sendAudio: cfg.send_audio,
      });

      const status: CourierWhatsAppDispatchLog['status'] =
        sendRes.textSent && (!cfg.send_audio || sendRes.audioSent)
          ? 'sent'
          : sendRes.textSent || sendRes.audioSent
          ? 'partial'
          : 'failed';

      const logItem: CourierWhatsAppDispatchLog = {
        id: `wa_c_${params.order.id}_${cid}_${Date.now()}`,
        order_id: params.order.id,
        order_code: params.order.order_code,
        courier_id: cid,
        courier_name: courier.full_name,
        phone: formatBrPhoneDisplay(phoneDigits) || phoneDigits,
        text_sent: sendRes.textSent,
        audio_sent: sendRes.audioSent,
        status,
        ...(sendRes.error ? { error: sendRes.error } : {}),
        reason: params.reason,
        created_at: new Date().toISOString(),
      };

      await appendCourierWhatsAppOutbox(logItem);
      emitAdminEvent('whatsapp_courier_dispatch', { item: logItem });

      // Mark dispatched if at least text or audio succeeded so 15s loop never double-texts
      if (sendRes.textSent || sendRes.audioSent) {
        alreadyDispatched.add(cid);
        changedSet = true;
      }
    }

    if (changedSet) {
      await saveDispatchedSetForOrder(params.order.id, alreadyDispatched);
    }
  });
}

export async function sendTestCourierWhatsApp(params: {
  phone: string;
  isSiren?: boolean;
}): Promise<{
  ok: boolean;
  textSent: boolean;
  audioSent: boolean;
  error?: string;
  log: CourierWhatsAppDispatchLog;
}> {
  const cfg = await getCourierWhatsAppConfig();
  const digits = normalizeBrPhoneDigits(params.phone);
  const sampleOrder: CourierRideMessageOrder = {
    id: 0,
    order_code: 'COR-TESTE',
    client_name: 'Cliente Exemplo (Teste Central)',
    pickup_address: 'Av. Sete de Setembro, 3400',
    pickup_neighborhood: 'Centro',
    pickup_city: 'Curitiba',
    delivery_address: 'Rua XV de Novembro, 1200',
    delivery_neighborhood: 'Centro',
    delivery_city: 'Curitiba',
    total_amount: 24,
    courier_amount: 18,
    payment_method: 'pix',
    is_full: params.isSiren ? 1 : 0,
  };
  const text = buildCourierRideWhatsAppText(sampleOrder);
  const res = await sendTextAndAudioDirect({
    phone: digits,
    text,
    isSiren: Boolean(params.isSiren),
    sendText: cfg.send_text,
    sendAudio: cfg.send_audio,
  });

  const log: CourierWhatsAppDispatchLog = {
    id: `wa_test_${Date.now()}`,
    order_id: 0,
    order_code: 'TESTE',
    courier_id: 0,
    courier_name: 'Teste de Disparo',
    phone: formatBrPhoneDisplay(digits) || params.phone,
    text_sent: res.textSent,
    audio_sent: res.audioSent,
    status: res.textSent && (!cfg.send_audio || res.audioSent) ? 'sent' : res.textSent || res.audioSent ? 'partial' : 'failed',
    ...(res.error ? { error: res.error } : {}),
    reason: 'test',
    created_at: new Date().toISOString(),
  };
  await appendCourierWhatsAppOutbox(log);
  emitAdminEvent('whatsapp_courier_dispatch', { item: log });

  return {
    ok: res.textSent || res.audioSent,
    textSent: res.textSent,
    audioSent: res.audioSent,
    error: res.error,
    log,
  };
}
