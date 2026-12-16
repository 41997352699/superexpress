import 'dotenv/config';
import fs from 'fs';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import zlib from 'zlib';
import nodemailer from 'nodemailer';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, lt, ne, or, sql, sum } from 'drizzle-orm';
import {
  db,
  ensureDatabaseInitialized,
  hashPassword,
  verifyPassword,
  generateNextRegistrationNumber,
  generateNextOrderCode,
  getAppSecret,
  haversineKm,
  recordOrderHistory,
  setAppSecret,
  syncPostgresSequences,
} from './server/db.ts';
import { getBusinessHoursStatus } from './src/utils/businessHours.ts';
import {
  appSecrets,
  authAttempts,
  authLockouts,
  chatMessages,
  clientPayments,
  favoriteAddresses,
  noticeReads,
  notices,
  orderHistory,
  orders,
  passwordResets,
  revokedTokens,
  securityAlerts,
  settings as settingsTable,
  users,
  zoneRates,
  zones,
} from './src/db/schema.ts';
import {
  signSession,
  verifySession,
  extractToken,
  revokeSessionToken,
  isTokenRevoked,
  sanitizeUser,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from './server/auth.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import {
  computeDirectRouteDistanceKm,
  isApproximateOrFakeCoord,
  isGenericCenterCoord,
  optimizeMultiStopRoute,
  resolveAddressCoordinates,
  saveStreetNeighborhoodOverride,
  searchOpenStreetMapAddresses,
  type OptimizableRouteStop,
} from './server/geocode.ts';
import {
  getFcmDiagnostics,
  getPublicVapidKey,
  getUserPushSubscriptionStatus,
  getUserNativePushStatus,
  savePushSubscription,
  saveNativePushToken,
  deletePushSubscription,
  deleteNativePushToken,
  sendPushToUsers,
} from './server/push.ts';
import {
  connectCourierWhatsApp,
  disconnectCourierWhatsApp,
  getCourierWhatsAppConfig,
  getCourierWhatsAppOutbox,
  getCourierWhatsAppStatus,
  notifyCouriersWhatsAppForOrder,
  registerWhatsAppSseBroadcaster,
  restoreCourierWhatsAppIfSaved,
  saveCourierWhatsAppConfig,
  sendTestCourierWhatsApp,
} from './server/whatsapp.ts';
import type { ChatChannel, ChatMessage, ChatThread, Order, UserProfile } from './src/types.ts';

const BACKUP_DIR = path.resolve(process.cwd(), 'data', 'backups');

const wrap =
  (fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<any> | any) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as AuthedRequest, res, next)).catch(next);
  };

async function runDailyBackup(force = false): Promise<{ filename: string; created: boolean }> {
  await ensureDatabaseInitialized();
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
  const now = new Date();
  const datePart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
  const filename = `super_express_${datePart}.json`;
  const destPath = path.join(BACKUP_DIR, filename);

  if (!force && fs.existsSync(destPath)) {
    return { filename, created: false };
  }

  const [
    settingsRows,
    zoneRows,
    rateRows,
    userRows,
    orderRows,
    historyRows,
    paymentRows,
    noticeRows,
  ] = await Promise.all([
    db.select().from(settingsTable),
    db.select().from(zones).orderBy(asc(zones.id)),
    db.select().from(zoneRates).orderBy(asc(zoneRates.id)),
    db.select().from(users).orderBy(asc(users.id)),
    db.select().from(orders).orderBy(asc(orders.id)),
    db.select().from(orderHistory).orderBy(asc(orderHistory.id)),
    db.select().from(clientPayments).orderBy(asc(clientPayments.id)),
    db.select().from(notices).orderBy(asc(notices.id)),
  ]);

  const snapshot = {
    exported_at: now.toISOString(),
    settings: settingsRows,
    zones: zoneRows,
    zone_rates: rateRows,
    users: userRows.map(({ password_hash: _omit, ...u }) => u),
    orders: orderRows,
    order_history: historyRows,
    client_payments: paymentRows,
    notices: noticeRows,
  };

  fs.writeFileSync(destPath, JSON.stringify(snapshot, null, 2), 'utf8');

  const files = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => /^super_express_\d{4}-\d{2}-\d{2}\.(json|db)$/.test(f))
    .sort()
    .reverse();
  for (const oldFile of files.slice(30)) {
    try {
      fs.unlinkSync(path.join(BACKUP_DIR, oldFile));
    } catch {
      // ignore
    }
  }
  return { filename, created: true };
}

const app = express();
app.use(express.json({ limit: '10mb' }));

function isAllowedCapacitorOrigin(origin: string): boolean {
  if (!origin) return false;
  if (
    origin === 'https://localhost' ||
    origin === 'http://localhost' ||
    origin === 'capacitor://localhost' ||
    origin === 'ionic://localhost'
  ) {
    return true;
  }
  const configuredAppUrl = (process.env.APP_URL || '').trim();
  if (configuredAppUrl) {
    try {
      if (new URL(configuredAppUrl).origin === origin) return true;
    } catch {
      // ignore invalid APP_URL
    }
  }
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname.endsWith('.run.app') || parsed.hostname.endsWith('.ai.studio'))
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

app.use('/api', (req, res, next) => {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (origin && isAllowedCapacitorOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Session-Token, X-Requested-With'
    );
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.path !== '/events') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (req.method !== 'HEAD' && acceptEnc.includes('gzip')) {
    const origJson = res.json.bind(res);
    res.json = ((body: any) => {
      if (body === undefined || res.headersSent) {
        return origJson(body);
      }
      const jsonStr = JSON.stringify(body);
      if (typeof jsonStr !== 'string') {
        return origJson(body);
      }
      const rawBuf = Buffer.from(jsonStr, 'utf8');
      if (rawBuf.length < 1024) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.send(rawBuf);
      }
      zlib.gzip(rawBuf, { level: 6 }, (err, compressed) => {
        if (res.headersSent) return;
        if (err || !compressed || compressed.length >= rawBuf.length) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.send(rawBuf);
          return;
        }
        res.vary('Accept-Encoding');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(compressed.length));
        res.end(compressed);
      });
      return res;
    }) as any;
  }
  next();
});

// Lazy DB seed check on API requests (no startup probe)
app.use('/api', async (_req, res, next) => {
  try {
    await ensureDatabaseInitialized();
    next();
  } catch (err) {
    console.error('Database initialization error on request:', err);
    res.status(503).json({ error: 'Serviço temporariamente indisponível. Tente novamente.' });
  }
});

// SSE Real-time connected clients
interface SseClient {
  id: number;
  userId: number;
  role: string;
  res: express.Response;
}
let sseSeq = 1;
let sseEventSeq = 1;
const SERVER_BOOT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const sseClients = new Map<number, SseClient>();

interface PublicTrackSseClient {
  id: number;
  orderId: number;
  res: express.Response;
}
let publicTrackSseSeq = 1;
const publicTrackSseClients = new Map<number, PublicTrackSseClient>();

function broadcastPublicTrackEvent(orderId: number, eventName: string, payload: unknown) {
  if (!Number.isInteger(orderId) || orderId <= 0 || publicTrackSseClients.size === 0) return;
  const dataStr = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of publicTrackSseClients.values()) {
    if (client.orderId === orderId) {
      try {
        client.res.write(dataStr);
      } catch {
        publicTrackSseClients.delete(client.id);
      }
    }
  }
}

function broadcastSse(
  eventName: string,
  payload: unknown,
  filter?: (client: SseClient) => boolean,
  skipWsMirror = false
) {
  const evtSeq =
    payload && typeof payload === 'object' && !Array.isArray(payload) && typeof (payload as any)._evtSeq === 'number'
      ? (payload as any)._evtSeq
      : ++sseEventSeq;
  const envelope =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? { ...(payload as Record<string, unknown>), _evtSeq: evtSeq, _bootId: SERVER_BOOT_ID }
      : { value: payload, _evtSeq: evtSeq, _bootId: SERVER_BOOT_ID };

  const dataStr = `event: ${eventName}\ndata: ${JSON.stringify(envelope)}\n\n`;
  for (const client of sseClients.values()) {
    if (!filter || filter(client)) {
      try {
        client.res.write(dataStr);
      } catch {
        sseClients.delete(client.id);
      }
    }
  }

  if (
    eventName === 'order_updated' &&
    payload &&
    typeof payload === 'object' &&
    (payload as any).order?.id
  ) {
    const ord = (payload as any).order;
    broadcastPublicTrackEvent(Number(ord.id), 'order_updated', {
      status: ord.status,
      arrived_at: ord.arrived_at || null,
      collected_at: ord.collected_at || null,
      started_at: ord.started_at || null,
      delivered_at: ord.delivered_at || null,
      courier_lat: ord.courier_lat ?? null,
      courier_lng: ord.courier_lng ?? null,
    });
  }

  if (!skipWsMirror) {
    broadcastWsEvent(
      { type: eventName, ...envelope },
      filter
        ? (c) => filter({ id: 0, userId: c.userId, role: c.role, res: null as any })
        : undefined
    );
  }
}

// WebSocket Real-Time Chat Clients
interface WsChatClient {
  ws: WebSocket;
  userId: number;
  role: string;
}
const wsChatClients = new Set<WsChatClient>();

function broadcastWsEvent(payload: unknown, filter?: (client: WsChatClient) => boolean) {
  const raw = JSON.stringify(payload);
  for (const client of wsChatClients) {
    if (client.ws.readyState !== WebSocket.OPEN) {
      wsChatClients.delete(client);
      continue;
    }
    if (!filter || filter(client)) {
      try {
        client.ws.send(raw);
      } catch {
        wsChatClients.delete(client);
      }
    }
  }
}

// High-frequency, cost-optimized real-time courier location engine
// Keeps live coordinates in memory for sub-50ms WebSocket/SSE broadcast to Central & Clients,
// caches active order recipients (10s TTL), and throttles PostgreSQL writes (every 10s or >=120m moved).
interface CourierLiveState {
  lat: number;
  lng: number;
  heading: number | null;
  speed: number | null;
  battery_level: number | null;
  battery_updated_at: string | null;
  updatedAtMs: number;
  lastBroadcastAtMs: number;
  lastDbWriteAtMs: number;
  lastDbLat: number | null;
  lastDbLng: number | null;
  dirty: boolean;
  activeOrderIds: number[];
  activeClientIds: Set<number>;
  ordersCheckedAtMs: number;
}
const courierLiveLocations = new Map<number, CourierLiveState>();
const LIVE_DB_FLUSH_INTERVAL_MS = 10_000;
const LIVE_DB_FLUSH_DISTANCE_KM = 0.12;
const LIVE_ORDERS_CACHE_TTL_MS = 10_000;
const LIVE_MIN_BROADCAST_INTERVAL_MS = 500;

function invalidateCourierActiveOrdersCache(courierId?: number | null) {
  if (!courierId || !Number.isInteger(courierId) || courierId <= 0) return;
  const state = courierLiveLocations.get(courierId);
  if (state) {
    state.ordersCheckedAtMs = 0;
  }
}

async function getClientActiveCourierPayloads(clientId: number): Promise<Array<Record<string, unknown>>> {
  if (!Number.isInteger(clientId) || clientId <= 0 || courierLiveLocations.size === 0) {
    return [];
  }
  const activeOrders = await db
    .select({ courier_id: orders.courier_id })
    .from(orders)
    .where(
      and(
        eq(orders.client_id, clientId),
        eq(orders.is_deleted, 0),
        inArray(orders.status, ['accepted', 'collected', 'in_transit'])
      )
    );
  const seen = new Set<number>();
  const payloads: Array<Record<string, unknown>> = [];
  for (const row of activeOrders) {
    const cid = row.courier_id;
    if (!cid || seen.has(cid)) continue;
    seen.add(cid);
    const live = courierLiveLocations.get(cid);
    if (!live) continue;
    const locIso = new Date(live.updatedAtMs).toISOString();
    payloads.push({
      type: 'courier_location',
      _bootId: SERVER_BOOT_ID,
      userId: cid,
      lat: live.lat,
      lng: live.lng,
      heading: live.heading,
      speed: live.speed,
      location_updated_at: locIso,
      updated_at: locIso,
      ...(live.battery_level !== null
        ? {
            battery_level: live.battery_level,
            battery_updated_at: live.battery_updated_at,
          }
        : {}),
    });
  }
  return payloads;
}

async function getCourierActiveOrderRecipients(
  courierId: number,
  state: CourierLiveState
): Promise<{ activeOrderIds: number[]; activeClientIds: Set<number> }> {
  const now = Date.now();
  if (now - state.ordersCheckedAtMs < LIVE_ORDERS_CACHE_TTL_MS) {
    return { activeOrderIds: state.activeOrderIds, activeClientIds: state.activeClientIds };
  }
  const activeOrders = await db
    .select({ id: orders.id, client_id: orders.client_id })
    .from(orders)
    .where(
      and(
        eq(orders.courier_id, courierId),
        eq(orders.is_deleted, 0),
        inArray(orders.status, ['accepted', 'collected', 'in_transit'])
      )
    );
  state.activeOrderIds = activeOrders.map((r) => r.id);
  state.activeClientIds = new Set(
    activeOrders.map((r) => r.client_id).filter((cid): cid is number => cid != null)
  );
  state.ordersCheckedAtMs = now;
  return { activeOrderIds: state.activeOrderIds, activeClientIds: state.activeClientIds };
}

async function flushCourierLiveStateToDb(
  courierId: number,
  state: CourierLiveState,
  force = false
): Promise<UserProfile | null> {
  const now = Date.now();
  const movedKm =
    state.lastDbLat != null && state.lastDbLng != null
      ? haversineKm(state.lastDbLat, state.lastDbLng, state.lat, state.lng)
      : 999;
  const shouldWrite =
    force ||
    (state.dirty &&
      (state.lastDbWriteAtMs === 0 ||
        now - state.lastDbWriteAtMs >= LIVE_DB_FLUSH_INTERVAL_MS ||
        movedKm >= LIVE_DB_FLUSH_DISTANCE_KM));

  if (!shouldWrite) return null;

  state.lastDbWriteAtMs = now;
  state.lastDbLat = state.lat;
  state.lastDbLng = state.lng;
  state.dirty = false;

  const patch: Record<string, any> = {
    lat: state.lat,
    lng: state.lng,
    location_updated_at: new Date(state.updatedAtMs).toISOString(),
  };
  if (state.battery_level !== null && state.battery_updated_at) {
    patch.battery_level = state.battery_level;
    patch.battery_updated_at = state.battery_updated_at;
  }

  try {
    const [updatedRow] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, courierId))
      .returning();
    return updatedRow ? sanitizeUser(updatedRow) : null;
  } catch (err) {
    state.dirty = true;
    console.error(`[LiveLocation] DB flush error for courier ${courierId}:`, err);
    return null;
  }
}

async function processCourierLocationUpdate(opts: {
  courierId: number;
  lat: number;
  lng: number;
  heading?: number | null;
  speed?: number | null;
  batteryLevel?: number | null;
  fixAtMs?: number | null;
  fixAgeMs?: number | null;
  source: 'ws' | 'http';
  forceDbPersist?: boolean;
}): Promise<{
  ok: boolean;
  lat: number;
  lng: number;
  battery_level: number | null;
  location_updated_at?: string | null;
  user?: UserProfile | null;
}> {
  const { courierId, lat, lng, source, forceDbPersist } = opts;
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180 ||
    (lat === 0 && lng === 0)
  ) {
    return { ok: false, lat, lng, battery_level: null };
  }

  const now = Date.now();
  const fixAgeMs =
    opts.fixAgeMs != null && Number.isFinite(Number(opts.fixAgeMs)) && Number(opts.fixAgeMs) >= 0
      ? Number(opts.fixAgeMs)
      : null;
  const fixAtMs =
    opts.fixAtMs != null && Number.isFinite(Number(opts.fixAtMs)) ? Number(opts.fixAtMs) : null;
  // Prefer device-computed fixAgeMs (immune to phone-vs-server clock drift).
  // For older clients sending only fixAtMs, tolerate minor clock drift up to 5 min while still rejecting hours-old cached fixes.
  if (fixAgeMs !== null) {
    if (fixAgeMs > 180_000) {
      return { ok: false, lat, lng, battery_level: null };
    }
  } else if (fixAtMs !== null && fixAtMs > 0 && now - fixAtMs > 300_000) {
    return { ok: false, lat, lng, battery_level: null };
  }

  const nowIso = new Date(now).toISOString();
  const heading =
    opts.heading != null && Number.isFinite(Number(opts.heading)) ? Number(opts.heading) : null;
  const speed =
    opts.speed != null && Number.isFinite(Number(opts.speed)) ? Number(opts.speed) : null;
  const batteryLevel =
    opts.batteryLevel != null && Number.isFinite(Number(opts.batteryLevel))
      ? Math.max(0, Math.min(100, Math.round(Number(opts.batteryLevel))))
      : null;

  let state = courierLiveLocations.get(courierId);
  const batteryChanged =
    batteryLevel !== null && (!state || state.battery_level !== batteryLevel);

  if (!state) {
    state = {
      lat,
      lng,
      heading,
      speed,
      battery_level: batteryLevel,
      battery_updated_at: batteryLevel !== null ? nowIso : null,
      updatedAtMs: now,
      lastBroadcastAtMs: 0,
      lastDbWriteAtMs: 0,
      lastDbLat: null,
      lastDbLng: null,
      dirty: true,
      activeOrderIds: [],
      activeClientIds: new Set(),
      ordersCheckedAtMs: 0,
    };
    courierLiveLocations.set(courierId, state);
  } else {
    state.lat = lat;
    state.lng = lng;
    if (heading !== null) state.heading = heading;
    if (speed !== null) state.speed = speed;
    if (batteryLevel !== null) {
      state.battery_level = batteryLevel;
      state.battery_updated_at = nowIso;
    }
    state.updatedAtMs = now;
    state.dirty = true;
  }

  const { activeOrderIds, activeClientIds } = await getCourierActiveOrderRecipients(
    courierId,
    state
  );

  // Guard against accidental flood while keeping real-time movement instantaneous
  if (
    now - state.lastBroadcastAtMs >= LIVE_MIN_BROADCAST_INTERVAL_MS ||
    batteryChanged ||
    forceDbPersist
  ) {
    state.lastBroadcastAtMs = now;
    const livePayload: Record<string, unknown> = {
      userId: courierId,
      lat,
      lng,
      heading: state.heading,
      speed: state.speed,
      location_updated_at: nowIso,
      updated_at: nowIso,
    };
    if (batteryLevel !== null) {
      livePayload.battery_level = batteryLevel;
      livePayload.battery_updated_at = nowIso;
    }

    // Immediate push over WebSocket + SSE to Central, the courier, and active clients
    broadcastSse(
      'courier_location',
      livePayload,
      (c) =>
        c.role === 'admin' ||
        c.userId === courierId ||
        (c.role === 'client' && activeClientIds.has(c.userId))
    );

    // Immediate push to public WhatsApp tracking links
    for (const aoId of activeOrderIds) {
      broadcastPublicTrackEvent(aoId, 'courier_location', { lat, lng });
    }
  }

  const shouldForceDb = Boolean(forceDbPersist || batteryChanged);
  if (source === 'ws') {
    // Non-blocking throttled PostgreSQL flush so WebSocket latency stays < 5ms
    void flushCourierLiveStateToDb(courierId, state, shouldForceDb);
    return {
      ok: true,
      lat,
      lng,
      battery_level: state.battery_level,
      location_updated_at: nowIso,
    };
  }

  const persistedUser = await flushCourierLiveStateToDb(courierId, state, shouldForceDb);
  return {
    ok: true,
    lat,
    lng,
    battery_level: state.battery_level,
    location_updated_at: nowIso,
    user: persistedUser,
  };
}

// Auth Rate-Limiting (5 attempts in 10 minutes -> 15-minute lockout + Central alert)
const AUTH_WINDOW_MS = 10 * 60 * 1000;
const AUTH_LOCKOUT_MS = 15 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 5;

function getRequestIp(req: express.Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'desconhecido';
}

async function getActiveAuthLockout(
  lockKey: string
): Promise<{ remainingMinutes: number; whoLabel: string } | null> {
  const nowMs = Date.now();
  const rows = await db
    .select()
    .from(authLockouts)
    .where(eq(authLockouts.lock_key, lockKey))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.locked_until_ms <= nowMs) {
    await db.delete(authLockouts).where(eq(authLockouts.lock_key, lockKey));
    return null;
  }
  return {
    remainingMinutes: Math.max(1, Math.ceil((row.locked_until_ms - nowMs) / 60000)),
    whoLabel: row.who_label,
  };
}

async function recordAuthAttemptAndCheckBlock(params: {
  attemptKey: string;
  attemptType: 'login' | 'register';
  identifier: string;
  ipAddress: string;
  whoLabel: string;
}): Promise<{ blocked: boolean; remainingMinutes: number }> {
  const nowMs = Date.now();
  const cutoffMs = nowMs - AUTH_WINDOW_MS;

  await db.delete(authAttempts).where(lt(authAttempts.created_at_ms, cutoffMs));

  await db.insert(authAttempts).values({
    attempt_key: params.attemptKey,
    attempt_type: params.attemptType,
    identifier: params.identifier,
    ip_address: params.ipAddress,
    created_at_ms: nowMs,
  });

  const countRows = await db
    .select({ c: count() })
    .from(authAttempts)
    .where(
      and(eq(authAttempts.attempt_key, params.attemptKey), gte(authAttempts.created_at_ms, cutoffMs))
    );
  const totalAttempts = Number(countRows[0]?.c || 0);

  if (totalAttempts > AUTH_MAX_ATTEMPTS) {
    const lockedUntilMs = nowMs + AUTH_LOCKOUT_MS;
    const nowIso = new Date(nowMs).toISOString();
    const formattedTime = new Date(nowMs).toLocaleString('pt-BR');
    const actionLabel = params.attemptType === 'login' ? 'Login' : 'Cadastro';
    const alertMsg = `⚠️ ALERTA: Muitas tentativas de acesso (${actionLabel}) — ${params.whoLabel} em ${formattedTime} (bloqueado por 15 min)`;

    await db
      .insert(authLockouts)
      .values({
        lock_key: params.attemptKey,
        attempt_type: params.attemptType,
        who_label: params.whoLabel,
        locked_until_ms: lockedUntilMs,
        created_at: nowIso,
      })
      .onConflictDoUpdate({
        target: authLockouts.lock_key,
        set: {
          who_label: params.whoLabel,
          locked_until_ms: lockedUntilMs,
          created_at: nowIso,
        },
      });

    await db.delete(authAttempts).where(eq(authAttempts.attempt_key, params.attemptKey));

    const [alertRow] = await db
      .insert(securityAlerts)
      .values({
        alert_type: 'rate_limit_block',
        who_label: params.whoLabel,
        attempt_type: params.attemptType,
        message: alertMsg,
        is_acknowledged: 0,
        created_at: nowIso,
      })
      .returning();

    await recordOrderHistory({
      orderId: null,
      orderCode: 'SEGURANCA',
      eventType: 'security_alert',
      actorId: null,
      actorName: params.whoLabel,
      actorRole: 'system',
      details: alertMsg,
      createdAt: nowIso,
    });

    broadcastSse('security_alert', { alert: alertRow }, (c) => c.role === 'admin');
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    broadcastWsEvent({ type: 'security_alert', alert: alertRow }, (c) => c.role === 'admin');

    return { blocked: true, remainingMinutes: 15 };
  }

  return { blocked: false, remainingMinutes: 0 };
}

async function clearAuthAttempts(attemptKey: string): Promise<void> {
  await db.delete(authAttempts).where(eq(authAttempts.attempt_key, attemptKey));
}

function normalizeCourierSplit(
  courierPctInput?: unknown,
  adminPctInput?: unknown
): { courierPercent: number; adminPercent: number } {
  const hasCourier = courierPctInput !== undefined && courierPctInput !== null && courierPctInput !== '';
  const hasAdmin = adminPctInput !== undefined && adminPctInput !== null && adminPctInput !== '';
  if (hasCourier) {
    const raw = Number(courierPctInput);
    const clamped = Number.isNaN(raw) ? 75 : Math.min(100, Math.max(0, raw));
    const courierPercent = Number(clamped.toFixed(2));
    const adminPercent = Number((100 - courierPercent).toFixed(2));
    return { courierPercent, adminPercent };
  }
  if (hasAdmin) {
    const raw = Number(adminPctInput);
    const clamped = Number.isNaN(raw) ? 25 : Math.min(100, Math.max(0, raw));
    const adminPercent = Number(clamped.toFixed(2));
    const courierPercent = Number((100 - adminPercent).toFixed(2));
    return { courierPercent, adminPercent };
  }
  return { courierPercent: 75, adminPercent: 25 };
}

async function getCourierSplit(
  courierId?: number | null
): Promise<{ courierPercent: number; adminPercent: number }> {
  if (!courierId) return { courierPercent: 75, adminPercent: 25 };
  const rows = await db
    .select({ courier_percent: users.courier_percent, admin_percent: users.admin_percent })
    .from(users)
    .where(eq(users.id, courierId))
    .limit(1);
  const row = rows[0];
  if (!row) return { courierPercent: 75, adminPercent: 25 };
  return normalizeCourierSplit(row.courier_percent, row.admin_percent);
}

function computeSplitAmounts(
  totalAmount: number,
  courierPercent = 75
): { courierAmount: number; adminAmount: number; courierPercent: number; adminPercent: number } {
  const split = normalizeCourierSplit(courierPercent);
  const courierAmount = Number(((totalAmount * split.courierPercent) / 100).toFixed(2));
  const adminAmount = Number((totalAmount - courierAmount).toFixed(2));
  return {
    courierAmount,
    adminAmount,
    courierPercent: split.courierPercent,
    adminPercent: split.adminPercent,
  };
}

function doesCourierMatchOrderZone(
  courier: Pick<UserProfile, 'assigned_zone_id' | 'restrict_to_assigned_zone'>,
  order: Pick<
    Order,
    'client_id' | 'pickup_neighborhood' | 'pickup_city' | 'delivery_neighborhood' | 'delivery_city'
  >,
  allZoneRates: Array<{ zone_id: number; neighborhood: string; city: string }>,
  clientZoneIdMap: Map<number, number | null>
): boolean {
  if (courier.restrict_to_assigned_zone !== 1 || !courier.assigned_zone_id) {
    return true;
  }
  const cZoneId = courier.assigned_zone_id;
  if (order.client_id && clientZoneIdMap.get(order.client_id) === cZoneId) {
    return true;
  }
  const ratesForZone = allZoneRates.filter((r) => r.zone_id === cZoneId);
  if (ratesForZone.length === 0) return false;

  const matchesPoint = (neighborhood: string, city: string) => {
    const targetN = normalizeStr(neighborhood);
    const targetC = normalizeStr(city || 'Curitiba');
    if (!targetN) return false;
    return ratesForZone.some(
      (r) =>
        normalizeStr(r.city) === targetC &&
        (normalizeStr(r.neighborhood) === targetN ||
          normalizeStr(r.neighborhood).includes(targetN) ||
          targetN.includes(normalizeStr(r.neighborhood)))
    );
  };

  return (
    matchesPoint(order.pickup_neighborhood, order.pickup_city) ||
    matchesPoint(order.delivery_neighborhood, order.delivery_city)
  );
}

async function hydrateOrders(
  rows: any[],
  viewer?: { id: number; role: string }
): Promise<Order[]> {
  if (rows.length === 0) return [];

  const clientIds = Array.from(
    new Set(rows.filter((r) => r.client_id).map((r) => Number(r.client_id)))
  );
  const courierIds = Array.from(
    new Set(rows.filter((r) => r.courier_id).map((r) => Number(r.courier_id)))
  );

  const clientZoneNameMap = new Map<number, string>();
  const clientZoneIdMap = new Map<number, number | null>();
  const clientPhoneMap = new Map<number, string>();
  if (clientIds.length > 0) {
    const zRows = await db
      .select({
        userId: users.id,
        assignedZoneId: users.assigned_zone_id,
        zoneName: zones.name,
        phone: users.phone,
      })
      .from(users)
      .leftJoin(zones, eq(zones.id, users.assigned_zone_id))
      .where(inArray(users.id, clientIds));
    for (const r of zRows) {
      if (r.zoneName) clientZoneNameMap.set(r.userId, r.zoneName);
      clientZoneIdMap.set(r.userId, r.assignedZoneId ?? null);
      if (r.phone) clientPhoneMap.set(r.userId, r.phone);
    }
  }

  const courierInfoMap = new Map<
    number,
    {
      plate: string | null;
      phone: string | null;
      lat: number | null;
      lng: number | null;
      location_updated_at: string | null;
      photo_data: string | null;
    }
  >();
  const courierRatingAvgMap = new Map<number, number | null>();
  if (courierIds.length > 0) {
    const [cRows, rRows] = await Promise.all([
      db
        .select({
          id: users.id,
          plate: users.plate,
          phone: users.phone,
          lat: users.lat,
          lng: users.lng,
          location_updated_at: users.location_updated_at,
          photo_data: users.photo_data,
        })
        .from(users)
        .where(inArray(users.id, courierIds)),
      db
        .select({
          courier_id: orders.courier_id,
          courier_rating: orders.courier_rating,
        })
        .from(orders)
        .where(
          and(
            inArray(orders.courier_id, courierIds),
            eq(orders.is_deleted, 0),
            isNotNull(orders.courier_rating)
          )
        ),
    ]);
    for (const r of cRows) {
      const hasTrustedGps = Boolean(r.location_updated_at);
      courierInfoMap.set(r.id, {
        plate: r.plate || null,
        phone: r.phone || null,
        lat: hasTrustedGps ? (r.lat ?? null) : null,
        lng: hasTrustedGps ? (r.lng ?? null) : null,
        location_updated_at: r.location_updated_at ?? null,
        photo_data: r.photo_data || null,
      });
    }
    const bucket = new Map<number, { sum: number; count: number }>();
    for (const rr of rRows) {
      if (!rr.courier_id || rr.courier_rating == null) continue;
      const cur = bucket.get(rr.courier_id) || { sum: 0, count: 0 };
      cur.sum += Number(rr.courier_rating);
      cur.count += 1;
      bucket.set(rr.courier_id, cur);
    }
    for (const [cid, st] of bucket.entries()) {
      courierRatingAvgMap.set(cid, Number((st.sum / st.count).toFixed(2)));
    }
  }

  const hasOpenWaiting = rows.some(
    (r) => r.status === 'waiting' && (r.is_scheduled !== 1 || r.schedule_opened === 1)
  );
  let onlineCouriersList: Array<{
    id: number;
    assigned_zone_id: number | null;
    restrict_to_assigned_zone: number;
  }> = [];
  let cachedRates: Array<{ zone_id: number; neighborhood: string; city: string }> = [];
  if (hasOpenWaiting) {
    onlineCouriersList = await db
      .select({
        id: users.id,
        assigned_zone_id: users.assigned_zone_id,
        restrict_to_assigned_zone: users.restrict_to_assigned_zone,
      })
      .from(users)
      .where(
        and(
          eq(users.role, 'courier'),
          eq(users.approval_status, 'approved'),
          eq(users.is_online, 1),
          eq(users.is_deleted, 0),
          eq(users.is_blocked, 0)
        )
      );
    if (onlineCouriersList.some((c) => c.restrict_to_assigned_zone === 1)) {
      cachedRates = (await getAllZoneRatesCached()).map((r) => ({
        zone_id: r.zone_id,
        neighborhood: r.neighborhood,
        city: r.city,
      }));
    }
  }

  const dispatchMap = await getOrdersDispatchMap(
    rows.map((r) => Number(r.id)).filter((id) => Number.isInteger(id) && id > 0)
  );

  return rows.map((row) => {
    let rejected: number[] = [];
    try {
      rejected = JSON.parse(row.rejected_by_couriers || '[]');
    } catch {
      rejected = [];
    }
    let rejectionReasons: any[] = [];
    try {
      rejectionReasons = JSON.parse(row.rejection_reasons || '[]');
      if (!Array.isArray(rejectionReasons)) rejectionReasons = [];
    } catch {
      rejectionReasons = [];
    }
    const zoneName =
      row.zone_name || (row.client_id ? clientZoneNameMap.get(row.client_id) || '' : '');
    const cInfo = row.courier_id ? courierInfoMap.get(row.courier_id) : undefined;
    const courierPlate = row.courier_plate ?? (cInfo?.plate || null);
    const split = normalizeCourierSplit(row.courier_percent, row.admin_percent);

    const canSeeClientPhone =
      !viewer || viewer.role === 'admin' || (row.courier_id && row.courier_id === viewer.id);
    const canSeeCourierDetails =
      !viewer ||
      viewer.role === 'admin' ||
      (row.courier_id && row.courier_id === viewer.id) ||
      (row.client_id && row.client_id === viewer.id);
    const canSeeRejectionReasons = !viewer || viewer.role === 'admin';

    const dispatchMeta = dispatchMap.get(Number(row.id));
    const excludedIds = dispatchMeta?.excluded_courier_ids ?? [];
    const notifiedCouriers = dispatchMeta?.notified_couriers ?? [];
    const viewedByCouriers = dispatchMeta?.viewed_by_couriers ?? [];

    let viewingCount = 0;
    if (row.status === 'waiting' && (row.is_scheduled !== 1 || row.schedule_opened === 1)) {
      viewingCount = onlineCouriersList.filter((c) => {
        if (rejected.includes(c.id)) return false;
        if (excludedIds.includes(c.id)) return false;
        if (row.courier_id && row.courier_id !== c.id) return false;
        return doesCourierMatchOrderZone(c, row, cachedRates, clientZoneIdMap);
      }).length;
    }

    return {
      ...row,
      courier_percent: split.courierPercent,
      admin_percent: split.adminPercent,
      zone_name: zoneName,
      courier_plate: courierPlate,
      client_phone: canSeeClientPhone && row.client_id ? clientPhoneMap.get(row.client_id) || null : null,
      courier_phone: canSeeCourierDetails ? cInfo?.phone || null : null,
      courier_lat: canSeeCourierDetails
        ? (row.courier_id ? courierLiveLocations.get(row.courier_id)?.lat : null) ?? cInfo?.lat ?? null
        : null,
      courier_lng: canSeeCourierDetails
        ? (row.courier_id ? courierLiveLocations.get(row.courier_id)?.lng : null) ?? cInfo?.lng ?? null
        : null,
      courier_location_updated_at: canSeeCourierDetails
        ? (row.courier_id && courierLiveLocations.get(row.courier_id)
            ? new Date(courierLiveLocations.get(row.courier_id)!.updatedAtMs).toISOString()
            : null) ??
          cInfo?.location_updated_at ??
          null
        : null,
      courier_photo_data: canSeeCourierDetails ? cInfo?.photo_data || null : null,
      courier_rating_avg:
        canSeeCourierDetails && row.courier_id ? courierRatingAvgMap.get(row.courier_id) ?? null : null,
      tip_amount: Number(row.tip_amount || 0),
      online_couriers_viewing_count: viewingCount,
      rejected_by_couriers: rejected,
      rejection_reasons: canSeeRejectionReasons ? rejectionReasons : [],
      excluded_courier_ids: excludedIds,
      notified_couriers: canSeeRejectionReasons ? notifiedCouriers : [],
      viewed_by_couriers: canSeeRejectionReasons ? viewedByCouriers : [],
      extra_stops: dispatchMeta?.extra_stops ?? [],
      delivery_signature_data: dispatchMeta?.delivery_signature_data ?? null,
      tracking_token:
        !viewer || viewer.role === 'admin' || (row.client_id && row.client_id === viewer.id)
          ? dispatchMeta?.tracking_token ?? null
          : null,
    } as Order;
  });
}

type OrderDispatchNotified = { courier_id: number; courier_name: string; notified_at: string };
type OrderDispatchViewed = { courier_id: number; courier_name: string; viewed_at: string };
type OrderExtraStopMeta = {
  id: string;
  type: 'pickup' | 'delivery';
  address: string;
  neighborhood: string;
  city: string;
  note?: string;
  completed_at?: string | null;
};
type OrderDispatchMeta = {
  excluded_courier_ids: number[];
  notified_couriers: OrderDispatchNotified[];
  viewed_by_couriers: OrderDispatchViewed[];
  extra_stops: OrderExtraStopMeta[];
  delivery_signature_data: string | null;
  tracking_token: string | null;
  wave_last_expanded_at: string | null;
  delayed_alerted_at?: string | null;
};

const ORDER_DISPATCH_KEY_PREFIX = 'order_dispatch:';
const TRACK_TOKEN_KEY_PREFIX = 'track_token:';
const COURIER_PAYOUTS_KEY = 'courier_payouts:v1';
const WHATSAPP_CONFIG_KEY = 'whatsapp_auto_config:v1';
const WHATSAPP_OUTBOX_KEY = 'whatsapp_outbox:v1';
const DAILY_REPORT_KEY_PREFIX = 'daily_report:';

function sanitizeExtraStops(raw: unknown): OrderExtraStopMeta[] {
  if (!Array.isArray(raw)) return [];
  const result: OrderExtraStopMeta[] = [];
  for (let i = 0; i < Math.min(raw.length, 15); i++) {
    const item = raw[i] as any;
    if (!item || typeof item !== 'object') continue;
    const address = String(item.address || '').trim().slice(0, 220);
    if (!address) continue;
    const stopType = item.type === 'pickup' ? 'pickup' : 'delivery';
    result.push({
      id:
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim().slice(0, 40)
          : `stop_${i + 1}_${crypto.randomBytes(3).toString('hex')}`,
      type: stopType,
      address,
      neighborhood: String(item.neighborhood || '').trim().slice(0, 100),
      city: String(item.city || 'Curitiba').trim().slice(0, 80) || 'Curitiba',
      note: String(item.note || '').trim().slice(0, 200) || undefined,
      completed_at: typeof item.completed_at === 'string' && item.completed_at ? item.completed_at : null,
    });
  }
  return result;
}

function parseOrderDispatchMeta(raw: string | null | undefined): OrderDispatchMeta {
  const empty: OrderDispatchMeta = {
    excluded_courier_ids: [],
    notified_couriers: [],
    viewed_by_couriers: [],
    extra_stops: [],
    delivery_signature_data: null,
    tracking_token: null,
    wave_last_expanded_at: null,
  };
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      excluded_courier_ids: Array.isArray(parsed.excluded_courier_ids)
        ? parsed.excluded_courier_ids
            .map((n: any) => Number(n))
            .filter((n: number) => Number.isInteger(n) && n > 0)
        : [],
      notified_couriers: Array.isArray(parsed.notified_couriers) ? parsed.notified_couriers : [],
      viewed_by_couriers: Array.isArray(parsed.viewed_by_couriers) ? parsed.viewed_by_couriers : [],
      extra_stops: Array.isArray(parsed.extra_stops) ? parsed.extra_stops : [],
      delivery_signature_data:
        typeof parsed.delivery_signature_data === 'string' && parsed.delivery_signature_data
          ? parsed.delivery_signature_data
          : null,
      tracking_token:
        typeof parsed.tracking_token === 'string' && parsed.tracking_token
          ? parsed.tracking_token
          : null,
      wave_last_expanded_at:
        typeof parsed.wave_last_expanded_at === 'string' && parsed.wave_last_expanded_at
          ? parsed.wave_last_expanded_at
          : null,
      delayed_alerted_at:
        typeof parsed.delayed_alerted_at === 'string' && parsed.delayed_alerted_at
          ? parsed.delayed_alerted_at
          : null,
    };
  } catch {
    return empty;
  }
}

async function getOrderDispatch(orderId: number): Promise<OrderDispatchMeta> {
  if (!Number.isInteger(orderId) || orderId <= 0) return parseOrderDispatchMeta(null);
  try {
    const raw = await getAppSecret(`${ORDER_DISPATCH_KEY_PREFIX}${orderId}`);
    return parseOrderDispatchMeta(raw);
  } catch {
    return parseOrderDispatchMeta(null);
  }
}

async function getOrdersDispatchMap(orderIds: number[]): Promise<Map<number, OrderDispatchMeta>> {
  const map = new Map<number, OrderDispatchMeta>();
  const uniqueIds = Array.from(new Set(orderIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (uniqueIds.length === 0) return map;
  try {
    const chunkSize = 500;
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      const chunkKeys = uniqueIds
        .slice(i, i + chunkSize)
        .map((id) => `${ORDER_DISPATCH_KEY_PREFIX}${id}`);
      const secretRows = await db
        .select({ key: appSecrets.key, value: appSecrets.value })
        .from(appSecrets)
        .where(inArray(appSecrets.key, chunkKeys));
      for (const s of secretRows) {
        const id = Number(s.key.slice(ORDER_DISPATCH_KEY_PREFIX.length));
        if (Number.isInteger(id) && id > 0) {
          map.set(id, parseOrderDispatchMeta(s.value));
        }
      }
    }
  } catch (err) {
    console.error('[OrderDispatch] Failed to load batch metadata:', err);
  }
  return map;
}

async function saveOrderDispatch(
  orderId: number,
  patch: Partial<OrderDispatchMeta>
): Promise<OrderDispatchMeta> {
  const current = await getOrderDispatch(orderId);
  const next: OrderDispatchMeta = {
    excluded_courier_ids:
      patch.excluded_courier_ids !== undefined
        ? patch.excluded_courier_ids
        : current.excluded_courier_ids,
    notified_couriers:
      patch.notified_couriers !== undefined ? patch.notified_couriers : current.notified_couriers,
    viewed_by_couriers:
      patch.viewed_by_couriers !== undefined ? patch.viewed_by_couriers : current.viewed_by_couriers,
    extra_stops: patch.extra_stops !== undefined ? patch.extra_stops : current.extra_stops,
    delivery_signature_data:
      patch.delivery_signature_data !== undefined
        ? patch.delivery_signature_data
        : current.delivery_signature_data,
    tracking_token:
      patch.tracking_token !== undefined ? patch.tracking_token : current.tracking_token,
    wave_last_expanded_at:
      patch.wave_last_expanded_at !== undefined
        ? patch.wave_last_expanded_at
        : current.wave_last_expanded_at,
    delayed_alerted_at:
      patch.delayed_alerted_at !== undefined
        ? patch.delayed_alerted_at
        : current.delayed_alerted_at ?? null,
  };
  await setAppSecret(`${ORDER_DISPATCH_KEY_PREFIX}${orderId}`, JSON.stringify(next));
  return next;
}

async function appendNotifiedCouriers(
  orderId: number,
  courierIds: number[]
): Promise<OrderDispatchNotified[]> {
  const uniqueIds = Array.from(
    new Set(courierIds.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))
  );
  if (uniqueIds.length === 0) return [];
  try {
    const meta = await getOrderDispatch(orderId);
    const current = [...meta.notified_couriers];
    const existingSet = new Set(current.map((e) => Number(e.courier_id)));
    const missingIds = uniqueIds.filter((id) => !existingSet.has(id));
    if (missingIds.length === 0) return current;

    const courierRows = await db
      .select({ id: users.id, full_name: users.full_name })
      .from(users)
      .where(and(inArray(users.id, missingIds), eq(users.role, 'courier')));
    const nowIso = new Date().toISOString();
    for (const c of courierRows) {
      current.push({
        courier_id: c.id,
        courier_name: c.full_name,
        notified_at: nowIso,
      });
    }
    await saveOrderDispatch(orderId, { notified_couriers: current });
    return current;
  } catch {
    return [];
  }
}

async function hydrateOrder(row: any, viewer?: { id: number; role: string }): Promise<Order> {
  const list = await hydrateOrders(row ? [row] : [], viewer);
  return list[0];
}

async function cleanupExpiredRejectedRegistrations(): Promise<number> {
  const cutoffMs = Date.now() - 30 * 60 * 1000;
  const rows = await db
    .select({ id: users.id, rejected_at: users.rejected_at })
    .from(users)
    .where(and(eq(users.approval_status, 'rejected'), isNotNull(users.rejected_at)));

  const idsToDelete: number[] = [];
  for (const r of rows) {
    if (!r.rejected_at) continue;
    const rejectedMs = new Date(r.rejected_at).getTime();
    if (!Number.isNaN(rejectedMs) && rejectedMs <= cutoffMs) {
      idsToDelete.push(r.id);
    }
  }
  if (idsToDelete.length === 0) return 0;
  await db.delete(users).where(inArray(users.id, idsToDelete));
  return idsToDelete.length;
}

const OVERDUE_TOLERANCE_DAYS = 15;
const OVERDUE_TOLERANCE_MS = OVERDUE_TOLERANCE_DAYS * 24 * 60 * 60 * 1000;
const AUTO_OVERDUE_BLOCK_REASON =
  'Seu cadastro está bloqueado por pagamento em atraso. Regularize para voltar a utilizar.';

type ClientOverdueInfo = {
  total_billed: number;
  total_paid: number;
  overdue_balance: number;
  overdue_days: number;
  oldest_unpaid_at: string | null;
  is_overdue_15d: boolean;
};

const EMPTY_OVERDUE_INFO: ClientOverdueInfo = {
  total_billed: 0,
  total_paid: 0,
  overdue_balance: 0,
  overdue_days: 0,
  oldest_unpaid_at: null,
  is_overdue_15d: false,
};

async function computeClientsOverdueInfoMap(
  clientIds: number[]
): Promise<Map<number, ClientOverdueInfo>> {
  const result = new Map<number, ClientOverdueInfo>();
  const uniqueIds = Array.from(
    new Set(clientIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))
  );
  if (uniqueIds.length === 0) return result;

  const ordersByClient = new Map<number, Array<{
    id: number;
    total_amount: any;
    cancel_fee: any;
    status: string;
    pix_payment_status: string | null;
    is_paid: number;
    created_at: string;
  }>>();
  const manualPaidByClient = new Map<number, number>();

  const chunkSize = 500;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const [orderRows, manualRows] = await Promise.all([
      db
        .select({
          client_id: orders.client_id,
          id: orders.id,
          total_amount: orders.total_amount,
          cancel_fee: orders.cancel_fee,
          status: orders.status,
          pix_payment_status: orders.pix_payment_status,
          is_paid: orders.is_paid,
          created_at: orders.created_at,
        })
        .from(orders)
        .where(and(inArray(orders.client_id, chunk), eq(orders.is_deleted, 0)))
        .orderBy(asc(orders.created_at), asc(orders.id)),
      db
        .select({
          client_id: clientPayments.client_id,
          s: sum(clientPayments.amount),
        })
        .from(clientPayments)
        .where(inArray(clientPayments.client_id, chunk))
        .groupBy(clientPayments.client_id),
    ]);

    for (const o of orderRows) {
      if (!o.client_id) continue;
      let list = ordersByClient.get(o.client_id);
      if (!list) {
        list = [];
        ordersByClient.set(o.client_id, list);
      }
      list.push(o);
    }
    for (const m of manualRows) {
      if (!m.client_id) continue;
      manualPaidByClient.set(m.client_id, Number(m.s || 0));
    }
  }

  const nowMs = Date.now();
  for (const cid of uniqueIds) {
    const clientOrders = ordersByClient.get(cid) || [];
    const billable = clientOrders.filter(
      (o) => o.status !== 'cancelled' || Number(o.cancel_fee || 0) > 0
    );

    let totalBilled = 0;
    let pixPaid = 0;
    const unpaidCandidates: Array<{ amount: number; created_at: string }> = [];

    for (const o of billable) {
      const charge =
        o.status === 'cancelled' ? Number(o.cancel_fee || 0) : Number(o.total_amount || 0);
      totalBilled += charge;
      if ((o.pix_payment_status === 'paid' || o.is_paid === 1) && o.status !== 'cancelled') {
        pixPaid += charge;
      } else if (charge > 0) {
        unpaidCandidates.push({ amount: charge, created_at: o.created_at });
      }
    }

    const manualPaid = manualPaidByClient.get(cid) || 0;
    let remainingManual = manualPaid;
    let oldestUnpaidAt: string | null = null;

    for (const item of unpaidCandidates) {
      if (remainingManual >= item.amount - 0.005) {
        remainingManual -= item.amount;
      } else {
        oldestUnpaidAt = item.created_at;
        break;
      }
    }

    const totalPaid = pixPaid + manualPaid;
    const overdueBalance = Math.max(0, Number((totalBilled - totalPaid).toFixed(2)));
    let overdueDays = 0;
    let isOverdue15 = false;

    if (overdueBalance > 0.01 && oldestUnpaidAt) {
      const oldestMs = new Date(oldestUnpaidAt).getTime();
      if (!Number.isNaN(oldestMs)) {
        const diffMs = Math.max(0, nowMs - oldestMs);
        overdueDays = Math.floor(diffMs / (24 * 60 * 60 * 1000));
        isOverdue15 = diffMs >= OVERDUE_TOLERANCE_MS;
      }
    }

    result.set(cid, {
      total_billed: Number(totalBilled.toFixed(2)),
      total_paid: Number(totalPaid.toFixed(2)),
      overdue_balance: overdueBalance,
      overdue_days: overdueDays,
      oldest_unpaid_at: oldestUnpaidAt,
      is_overdue_15d: isOverdue15,
    });
  }

  return result;
}

async function computeClientOverdueInfo(clientId: number): Promise<ClientOverdueInfo> {
  if (!Number.isInteger(clientId) || clientId <= 0) return { ...EMPTY_OVERDUE_INFO };
  const map = await computeClientsOverdueInfoMap([clientId]);
  return map.get(clientId) || { ...EMPTY_OVERDUE_INFO };
}

const CLIENT_COURIER_PREFS_KEY_PREFIX = 'client_courier_prefs:';

interface ClientCourierPrefs {
  preferred_courier_id: number | null;
  blocked_courier_ids: number[];
}

function normalizeClientCourierPrefs(raw: {
  preferred_courier_id?: any;
  blocked_courier_ids?: any;
}): ClientCourierPrefs {
  const prefNum =
    raw.preferred_courier_id !== undefined &&
    raw.preferred_courier_id !== null &&
    raw.preferred_courier_id !== ''
      ? Number(raw.preferred_courier_id)
      : null;
  const preferred_courier_id =
    prefNum !== null && Number.isInteger(prefNum) && prefNum > 0 ? prefNum : null;
  const rawBlocked = Array.isArray(raw.blocked_courier_ids) ? raw.blocked_courier_ids : [];
  const blocked_courier_ids = Array.from(
    new Set(
      rawBlocked
        .map((id: any) => Number(id))
        .filter((id: number) => Number.isInteger(id) && id > 0 && id !== preferred_courier_id)
    )
  );
  return { preferred_courier_id, blocked_courier_ids };
}

async function getClientCourierPrefsMap(
  clientIds: number[]
): Promise<Map<number, ClientCourierPrefs>> {
  const map = new Map<number, ClientCourierPrefs>();
  const uniqueIds = Array.from(
    new Set(clientIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))
  );
  if (uniqueIds.length === 0) return map;
  try {
    const chunkSize = 500;
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      const chunkKeys = uniqueIds
        .slice(i, i + chunkSize)
        .map((id) => `${CLIENT_COURIER_PREFS_KEY_PREFIX}${id}`);
      const rows = await db
        .select({ key: appSecrets.key, value: appSecrets.value })
        .from(appSecrets)
        .where(inArray(appSecrets.key, chunkKeys));
      for (const row of rows) {
        const cid = Number(row.key.slice(CLIENT_COURIER_PREFS_KEY_PREFIX.length));
        if (!Number.isInteger(cid) || cid <= 0 || !row.value) continue;
        try {
          map.set(cid, normalizeClientCourierPrefs(JSON.parse(row.value)));
        } catch {
          // ignore malformed pref entry
        }
      }
    }
  } catch {
    // ignore pref lookup failures
  }
  return map;
}

async function getClientCourierPrefs(clientId: number): Promise<ClientCourierPrefs> {
  if (!Number.isInteger(clientId) || clientId <= 0) {
    return { preferred_courier_id: null, blocked_courier_ids: [] };
  }
  const map = await getClientCourierPrefsMap([clientId]);
  return map.get(clientId) || { preferred_courier_id: null, blocked_courier_ids: [] };
}

async function saveClientCourierPrefs(
  clientId: number,
  prefs: ClientCourierPrefs
): Promise<ClientCourierPrefs> {
  const normalized = normalizeClientCourierPrefs(prefs);
  await setAppSecret(
    `${CLIENT_COURIER_PREFS_KEY_PREFIX}${clientId}`,
    JSON.stringify(normalized)
  );
  return normalized;
}

async function attachClientsOverdueMetadata(profiles: UserProfile[]): Promise<UserProfile[]> {
  const allClientIds = profiles.filter((p) => p.role === 'client').map((p) => p.id);
  if (allClientIds.length === 0) return profiles;
  const approvedClientIds = profiles
    .filter((p) => p.role === 'client' && p.approval_status === 'approved')
    .map((p) => p.id);

  const [prefsMap, overdueMap] = await Promise.all([
    getClientCourierPrefsMap(allClientIds),
    computeClientsOverdueInfoMap(approvedClientIds),
  ]);

  return profiles.map((profile) => {
    if (profile.role !== 'client') return profile;
    const prefs = prefsMap.get(profile.id) || {
      preferred_courier_id: null,
      blocked_courier_ids: [],
    };
    if (profile.approval_status !== 'approved') {
      return {
        ...profile,
        preferred_courier_id: prefs.preferred_courier_id,
        blocked_courier_ids: prefs.blocked_courier_ids,
      };
    }
    const info = overdueMap.get(profile.id) || EMPTY_OVERDUE_INFO;
    const isOverdue =
      info.is_overdue_15d || (profile.is_blocked === 1 && info.overdue_balance > 0.01);
    return {
      ...profile,
      overdue_balance: info.overdue_balance,
      overdue_days: info.overdue_days,
      oldest_unpaid_at: info.oldest_unpaid_at,
      is_overdue: isOverdue,
      preferred_courier_id: prefs.preferred_courier_id,
      blocked_courier_ids: prefs.blocked_courier_ids,
    };
  });
}

async function attachClientOverdueMetadata(profile: UserProfile): Promise<UserProfile> {
  if (profile.role !== 'client') return profile;
  const [enriched] = await attachClientsOverdueMetadata([profile]);
  return enriched;
}

async function enforce15DayOverdueBlocks(targetClientId?: number): Promise<number> {
  const baseCond = and(
    eq(users.role, 'client'),
    eq(users.approval_status, 'approved'),
    eq(users.is_deleted, 0),
    eq(users.is_blocked, 0)
  );
  const clients = targetClientId
    ? await db
        .select()
        .from(users)
        .where(and(eq(users.id, targetClientId), baseCond))
    : await db.select().from(users).where(baseCond);

  if (clients.length === 0) return 0;

  const overdueMap = await computeClientsOverdueInfoMap(clients.map((c) => c.id));
  const blockedIdsToLog: Array<{ row: typeof clients[number]; info: ClientOverdueInfo }> = [];

  for (const c of clients) {
    const info = overdueMap.get(c.id);
    if (info?.is_overdue_15d) {
      blockedIdsToLog.push({ row: c, info });
    }
  }
  if (blockedIdsToLog.length === 0) return 0;

  let newlyBlocked = 0;
  for (const { row: c, info } of blockedIdsToLog) {
    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(users)
      .set({
        is_blocked: 1,
        blocked_at: nowIso,
        block_reason: AUTO_OVERDUE_BLOCK_REASON,
        is_online: 0,
      })
      .where(eq(users.id, c.id))
      .returning();

    await recordOrderHistory({
      orderId: null,
      orderCode: c.registration_number,
      eventType: 'blocked',
      actorId: null,
      actorName: 'Sistema (Prazo 15 dias)',
      actorRole: 'admin',
      details: `Cliente bloqueado automaticamente após ${info.overdue_days} dias em atraso (Saldo R$ ${info.overdue_balance.toFixed(2)}): ${c.full_name} (${c.registration_number}) — "${AUTO_OVERDUE_BLOCK_REASON}"`,
      createdAt: nowIso,
    });

    for (const wsClient of wsChatClients) {
      if (wsClient.userId === c.id) {
        try {
          wsClient.ws.close(4003, 'blocked');
        } catch {
          // ignore
        }
        wsChatClients.delete(wsClient);
      }
    }
    broadcastSse('force_logout', { reason: AUTO_OVERDUE_BLOCK_REASON }, (cl) => cl.userId === c.id);

    if (updatedRow) {
      const enriched = await attachClientOverdueMetadata(sanitizeUser(updatedRow, true));
      broadcastSse('profile_updated', { user: enriched }, (cl) => cl.role === 'admin');
    }
    newlyBlocked += 1;
  }

  if (newlyBlocked > 0) {
    broadcastSse('history_updated', {}, (cl) => cl.role === 'admin');
  }
  return newlyBlocked;
}

async function maybeAutoUnblockClient(clientId: number | null | undefined): Promise<void> {
  if (!clientId) return;
  const rows = await db
    .select()
    .from(users)
    .where(and(eq(users.id, clientId), eq(users.role, 'client'), eq(users.is_deleted, 0)))
    .limit(1);
  const row = rows[0];
  if (!row || row.is_blocked !== 1) return;

  const isOverdueBlock =
    row.block_reason === AUTO_OVERDUE_BLOCK_REASON ||
    (row.block_reason && String(row.block_reason).toLowerCase().includes('falta de pagamento')) ||
    (row.block_reason && String(row.block_reason).toLowerCase().includes('pagamento em atraso'));
  if (!isOverdueBlock) return;

  const info = await computeClientOverdueInfo(clientId);
  if (info.overdue_balance <= 0.01) {
    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(users)
      .set({ is_blocked: 0, blocked_at: null, block_reason: null })
      .where(eq(users.id, clientId))
      .returning();

    await recordOrderHistory({
      orderId: null,
      orderCode: row.registration_number,
      eventType: 'unblocked',
      actorId: null,
      actorName: 'Sistema (Quitação)',
      actorRole: 'admin',
      details: `Cliente desbloqueado automaticamente após quitação do saldo: ${row.full_name} (${row.registration_number})`,
      createdAt: nowIso,
    });
    if (updatedRow) {
      const refreshed = await attachClientOverdueMetadata(sanitizeUser(updatedRow, true));
      broadcastSse('profile_updated', { user: refreshed }, (cl) => cl.role === 'admin');
    }
    broadcastSse('history_updated', {}, (cl) => cl.role === 'admin');
  }
}

function normalizeStr(s: string): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const CITY_SUFFIX_MATCHERS: Array<{ canonical: string; pattern: RegExp }> = [
  {
    canonical: 'sao jose dos pinhais',
    pattern: /\b(?:sao\s+jose\s+dos\s+pinhais|sao\s+jose\s+pinhais|sao\s+jose|sjp|s\s+j\s+p)\b/i,
  },
  {
    canonical: 'fazenda rio grande',
    pattern: /\b(?:fazenda\s+rio\s+grande|frg)\b/i,
  },
  {
    canonical: 'almirante tamandare',
    pattern: /\b(?:almirante\s+tamandare|alm\s+tamandare)\b/i,
  },
  {
    canonical: 'campina grande do sul',
    pattern: /\b(?:campina\s+grande\s+do\s+sul|campina\s+gde\s+do\s+sul)\b/i,
  },
  {
    canonical: 'rio branco do sul',
    pattern: /\b(?:rio\s+branco\s+do\s+sul|rbs)\b/i,
  },
  {
    canonical: 'bocaiuva do sul',
    pattern: /\b(?:bocaiuva\s+do\s+sul)\b/i,
  },
  {
    canonical: 'quatro barras',
    pattern: /\b(?:quatro\s+barras)\b/i,
  },
  {
    canonical: 'campo largo',
    pattern: /\b(?:campo\s+largo)\b/i,
  },
  {
    canonical: 'piraquara',
    pattern: /\b(?:piraquara)\b/i,
  },
  {
    canonical: 'pinhais',
    pattern: /\b(?:pinhais)\b/i,
  },
  {
    canonical: 'colombo',
    pattern: /\b(?:colombo)\b/i,
  },
  {
    canonical: 'araucaria',
    pattern: /\b(?:araucaria)\b/i,
  },
  {
    canonical: 'itaperucu',
    pattern: /\b(?:itaperucu)\b/i,
  },
  {
    canonical: 'curitiba',
    pattern: /\b(?:curitiba|cwb)\b/i,
  },
];

function detectCityNameInSegment(rawSegment: string): string | null {
  const norm = normalizeStr(rawSegment)
    .replace(/\s*(?:[-–—,/]|\s+)(?:estado\s+d[oe]\s+)?(?:pr|parana|br|brasil)\b.*$/i, '')
    .replace(/[.,;:/\-–—()'"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return null;
  if (/^(?:rua|r|av|avenida|al|alameda|tv|travessa|est|estrada|rod|rodovia|pca|praca|largo|via|jardinete)\b/.test(norm)) {
    return null;
  }
  for (const item of CITY_SUFFIX_MATCHERS) {
    const exactMatch = norm.match(item.pattern);
    if (exactMatch && exactMatch[0] === norm) {
      return item.canonical;
    }
  }
  return null;
}

function extractInlineCityFromNeighborhood(rawNeighborhood: string): string | null {
  const norm = normalizeStr(rawNeighborhood);
  if (!norm) return null;
  const whole = detectCityNameInSegment(norm);
  if (whole) return whole;
  const trailing = norm.match(/(?:[-–—,/]|[(])\s*([^()\-–—,/]+?)\s*[)]?\s*$/);
  if (trailing) {
    const cleanedTrailing = trailing[1]
      .replace(/\s*(?:[-–—,/]|\s+)(?:pr|parana|br|brasil)\b.*$/i, '')
      .trim();
    const detected = detectCityNameInSegment(cleanedTrailing);
    if (detected) return detected;
  }
  return null;
}

function normalizeNeighborhoodKey(s: string): string {
  let clean = normalizeStr(s)
    // Strip trailing city/state suffixes if a geocoder or user appended them (e.g. "Centro - Curitiba", "Batel (Curitiba)", "Água Verde, PR")
    .replace(
      /\s*(?:[-–—,/]|[(])\s*(?:curitiba|sao jose dos pinhais|sjp|colombo|pinhais|araucaria|fazenda rio grande|almirante tamandare|campo largo|piraquara|quatro barras|campina grande do sul|bocaiuva do sul|rio branco do sul|itaperucu|mandirituba|contenda|balsa nova|pr|parana|br|brasil)\b.*$/i,
      ''
    )
    .replace(/^(?:bairro|regiao)\s+/i, '')
    .replace(/[.,;:/\-–—()'"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  clean = clean
    .replace(/^jd\s+/i, 'jardim ')
    .replace(/^vl\s+/i, 'vila ')
    .replace(/^sta\s+/i, 'santa ')
    .replace(/^sto\s+/i, 'santo ')
    .replace(/^pq\s+/i, 'parque ')
    .replace(/^cj\s+/i, 'conjunto ')
    .replace(/^s\s+/i, 'sao ')
    .replace(/\bn\s+sra\b/gi, 'nossa senhora')
    .replace(/\bnsa\s+sra\b/gi, 'nossa senhora');
  if (
    clean === 'cic' ||
    clean === 'cidade industrial' ||
    clean === 'cidade industrial de curitiba'
  ) {
    return 'cic';
  }
  return clean;
}

function getNeighborhoodKeyAliases(normalizedKey: string, cityKey = ''): string[] {
  const aliases: string[] = [];
  const pushAlias = (val: string) => {
    if (val && !aliases.includes(val)) aliases.push(val);
  };

  pushAlias(normalizedKey);
  const withoutZona = normalizedKey.replace(/^(?:zona|z)\s+/i, '').trim();
  if (withoutZona && withoutZona !== normalizedKey) {
    pushAlias(withoutZona);
  }

  for (const base of [...aliases]) {
    if (base === 'vila isabel') pushAlias('vila izabel');
    if (base === 'vila izabel') pushAlias('vila isabel');

    if (base === 'alto da rua xv' || base === 'alto xv') {
      pushAlias('alto da xv');
    } else if (base === 'alto da xv') {
      pushAlias('alto da rua xv');
    }

    if (base === 'campo de santana') pushAlias('campo do santana');
    if (base === 'campo do santana') pushAlias('campo de santana');

    if (base === 'sao bras') pushAlias('sao braz');
    if (base === 'sao braz') pushAlias('sao bras');

    if (base === 'ecoville') pushAlias('mossungue');
    if (base === 'mossungue') pushAlias('ecoville');
    if (base === 'champagnat') pushAlias('bigorrilho');
    if (base === 'bigorrilho') pushAlias('champagnat');

    if (base === 'thomas coelho') pushAlias('thomaz coelho');
    if (base === 'thomaz coelho') pushAlias('thomas coelho');

    if (base === 'quissisana') pushAlias('quississana');
    if (base === 'quississana') pushAlias('quissisana');

    if (base === 'jardim oreste') pushAlias('jardim orestes');
    if (base === 'jardim orestes') pushAlias('jardim oreste');

    if (cityKey === 'piraquara') {
      if (base === 'guaraituba') pushAlias('guarituba');
      if (base === 'capoeira dos pires') pushAlias('capoeira dos dinos');
      if (base === 'capoeira dos dinos') pushAlias('capoeira dos pires');
    }
    if (cityKey === 'sao jose dos pinhais') {
      if (base === 'campo largo da roseira') pushAlias('campo largo');
    }
    if (cityKey === 'rio branco do sul') {
      if (base === 'rio branco') pushAlias('rio branco do sul');
      if (base === 'nossa senhora') pushAlias('nossa senhora da conceicao');
    }
  }

  return aliases;
}

function normalizeCityKey(s: string): string {
  let clean = normalizeStr(s || 'Curitiba')
    .replace(/\s*(?:[-–—,/]|\s+)(?:estado\s+d[oe]\s+)?(?:pr|parana|br|brasil)\b.*$/i, '')
    .replace(/\s*(?:[-–—,/]|\s+)regiao\s+metropolitana.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return 'curitiba';
  if (clean === 'cwb') return 'curitiba';
  if (clean === 'sjp' || clean === 's j p' || clean === 'sao jose' || clean === 'sao jose pinhais') {
    return 'sao jose dos pinhais';
  }
  if (clean === 'frg' || clean === 'fazenda') {
    return 'fazenda rio grande';
  }
  if (clean === 'alm tamandare' || clean === 'almirante') {
    return 'almirante tamandare';
  }
  if (clean === 'campina gde do sul' || clean === 'campina grande') {
    return 'campina grande do sul';
  }
  if (clean === 'rbs') {
    return 'rio branco do sul';
  }
  return clean;
}

let cachedAllZoneRates: Array<typeof zoneRates.$inferSelect> | null = null;
let cachedAllZoneRatesAt = 0;
let inflightZoneRatesPromise: Promise<Array<typeof zoneRates.$inferSelect>> | null = null;

function invalidateZoneRatesCache() {
  cachedAllZoneRates = null;
  cachedAllZoneRatesAt = 0;
}

async function getAllZoneRatesCached(): Promise<Array<typeof zoneRates.$inferSelect>> {
  const now = Date.now();
  if (cachedAllZoneRates && now - cachedAllZoneRatesAt < 120_000) {
    return cachedAllZoneRates;
  }
  if (inflightZoneRatesPromise) {
    return inflightZoneRatesPromise;
  }
  inflightZoneRatesPromise = db
    .select()
    .from(zoneRates)
    .orderBy(asc(zoneRates.city), asc(zoneRates.neighborhood))
    .then((rows) => {
      cachedAllZoneRates = rows;
      cachedAllZoneRatesAt = Date.now();
      return rows;
    })
    .finally(() => {
      inflightZoneRatesPromise = null;
    });
  return inflightZoneRatesPromise;
}

async function findZoneRate(zoneId: number | null, neighborhood: string, city: string) {
  if (!zoneId) return null;
  const rawNeighborhood = String(neighborhood || '').trim();
  const rawCityInput = String(city || '').trim();
  const extractedCity = extractInlineCityFromNeighborhood(rawNeighborhood);
  const effectiveCityStr =
    extractedCity && (!rawCityInput || normalizeCityKey(rawCityInput) === 'curitiba')
      ? extractedCity
      : rawCityInput;

  const wholeAsCity = detectCityNameInSegment(rawNeighborhood);
  const targetN = wholeAsCity || normalizeNeighborhoodKey(rawNeighborhood);
  if (!targetN) return null;

  // STRICTLY query ONLY the client's assigned/selected zone table (never any other table)
  const allRates = await getAllZoneRatesCached();
  const rates = allRates.filter((r) => r.zone_id === zoneId);
  if (rates.length === 0) return null;

  const rawCity = String(effectiveCityStr || '').trim();
  const targetC = normalizeCityKey(rawCity || 'Curitiba');
  const candidateKeys = getNeighborhoodKeyAliases(targetN, targetC);

  const rowMatchesKey = (rowNeighborhood: string, key: string, rowCityKey: string) => {
    const rowWholeCity = detectCityNameInSegment(rowNeighborhood);
    const rowNorm = rowWholeCity || normalizeNeighborhoodKey(rowNeighborhood);
    const rowAliases = getNeighborhoodKeyAliases(rowNorm, rowCityKey);
    return rowAliases.includes(key);
  };

  for (const key of candidateKeys) {
    const exact = rates.find((r) => {
      const rCity = normalizeCityKey(r.city || 'Curitiba');
      return rCity === targetC && rowMatchesKey(r.neighborhood, key, rCity);
    });
    if (exact) return exact;
  }

  // Fallback within the EXACT SAME table ONLY when city was omitted or left at the default 'Curitiba'
  // (NEVER cross-match a Curitiba or different-city row when an explicit RMC city like 'Piraquara' was requested)
  if (!rawCity || targetC === 'curitiba') {
    for (const key of candidateKeys) {
      const sameNeighborhood = rates.filter((r) => {
        const rCity = normalizeCityKey(r.city || 'Curitiba');
        return rowMatchesKey(r.neighborhood, key, rCity);
      });
      if (sameNeighborhood.length === 1) return sameNeighborhood[0];
      if (sameNeighborhood.length > 1) {
        const uniqueCities = new Set(
          sameNeighborhood.map((r) => normalizeCityKey(r.city || 'Curitiba'))
        );
        if (uniqueCities.size === 1) return sameNeighborhood[0];
        // If neighborhood itself names an RMC city (e.g. "Campo Largo" or "Piraquara" when city defaulted to Curitiba), prefer its own city
        const selfCityMatch = sameNeighborhood.find(
          (r) => normalizeCityKey(r.city || '') === key
        );
        if (selfCityMatch) return selfCityMatch;
        if (!rawCity) {
          const curitibaMatch = sameNeighborhood.find(
            (r) => normalizeCityKey(r.city || 'Curitiba') === 'curitiba'
          );
          if (curitibaMatch) return curitibaMatch;
        }
      }
    }
  }

  return null;
}

async function extractZoneRateFromAddressText(
  zoneId: number | null,
  address: string,
  city: string
): Promise<{ rate: typeof zoneRates.$inferSelect | null; detectedCity: string | null }> {
  if (!zoneId) return { rate: null, detectedCity: null };
  const cleanAddr = String(address || '').trim();
  if (!cleanAddr) return { rate: null, detectedCity: null };

  const segments = cleanAddr
    .split(/[,/\n()]+|\s+[-–—]+\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  const rawCityTrimmed = String(city || '').trim();
  let effectiveCity = rawCityTrimmed || 'Curitiba';
  const baseCityKey = normalizeCityKey(effectiveCity);
  let detectedCity: string | null = null;

  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (/^\d+[a-zA-Z]?$/.test(seg)) continue;
    const c = detectCityNameInSegment(seg);
    if (c) {
      detectedCity = c;
      if (!rawCityTrimmed || baseCityKey === 'curitiba') {
        effectiveCity = c;
      }
      break;
    }
  }

  // 1. Try explicit non-city segmented parts first (e.g. "Rua X, 123 - Centro, Piraquara" checks "Centro" before city-wide "Piraquara")
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (/^\d+[a-zA-Z]?$/.test(seg)) continue;
    if (detectCityNameInSegment(seg)) continue;
    const hit = await findZoneRate(zoneId, seg, effectiveCity);
    if (hit) return { rate: hit, detectedCity };
  }

  // 2. Match exact table neighborhoods cleanly on word boundaries when the text names a specific neighborhood from THIS table
  const allRates = await getAllZoneRatesCached();
  const rates = allRates.filter((r) => r.zone_id === zoneId);
  const normAddr = ` ${normalizeStr(cleanAddr).replace(/[.,;:/\-–—()'"]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const targetC = normalizeCityKey(effectiveCity || 'Curitiba');

  const sortedRates = [...rates].sort(
    (a, b) => normalizeNeighborhoodKey(b.neighborhood).length - normalizeNeighborhoodKey(a.neighborhood).length
  );

  for (const r of sortedRates) {
    const rCity = normalizeCityKey(r.city || 'Curitiba');
    if (rCity !== targetC) continue;
    const k = normalizeNeighborhoodKey(r.neighborhood);
    if (k.length < 4 || k === 'centro' || k === rCity) continue;
    const aliases = getNeighborhoodKeyAliases(k, rCity);
    for (const alias of aliases) {
      if (alias.length < 4 || alias === 'centro' || alias === rCity) continue;
      if (normAddr.includes(` ${alias} `)) {
        return { rate: r, detectedCity };
      }
    }
  }

  if (!rawCityTrimmed || targetC === 'curitiba') {
    for (const r of sortedRates) {
      const rCity = normalizeCityKey(r.city || 'Curitiba');
      const k = normalizeNeighborhoodKey(r.neighborhood);
      if (k.length < 4 || k === 'centro' || k === rCity) continue;
      const aliases = getNeighborhoodKeyAliases(k, rCity);
      for (const alias of aliases) {
        if (alias.length < 4 || alias === 'centro' || alias === rCity) continue;
        if (normAddr.includes(` ${alias} `)) {
          return { rate: await findZoneRate(zoneId, r.neighborhood, effectiveCity), detectedCity };
        }
      }
    }
  }

  return { rate: null, detectedCity };
}

async function resolveRateForEndpoint(params: {
  zoneId: number | null;
  address: string;
  neighborhood: string;
  city: string;
  cep?: string;
}) {
  const { zoneId, address, neighborhood, city, cep } = params;
  const rawN = String(neighborhood || '').trim();
  const rawCity = String(city || '').trim();
  const extractedCityFromN = extractInlineCityFromNeighborhood(rawN);
  const effectiveCityInput =
    extractedCityFromN && (!rawCity || normalizeCityKey(rawCity) === 'curitiba')
      ? extractedCityFromN
      : rawCity || 'Curitiba';

  if (!zoneId) {
    return {
      rate: null,
      resolvedNeighborhood: rawN,
      resolvedCity: effectiveCityInput,
      preGeo: null as Awaited<ReturnType<typeof resolveAddressCoordinates>> | null,
    };
  }

  const normN = normalizeNeighborhoodKey(rawN);
  const normC = normalizeCityKey(effectiveCityInput);
  // Avoid treating city name stuffed into neighborhood ("Curitiba" in Curitiba, or "Piraquara" in Piraquara) as a specific neighborhood
  const isCityStuffedAsNeighborhood = Boolean(normN && normN === 'curitiba' && normC === 'curitiba');
  const rawNIsCityItself = Boolean(
    rawN && detectCityNameInSegment(rawN) === normC && normC !== 'curitiba'
  );

  if (rawN && !isCityStuffedAsNeighborhood && !rawNIsCityItself) {
    const direct = await findZoneRate(zoneId, rawN, effectiveCityInput);
    if (direct) {
      return {
        rate: direct,
        resolvedNeighborhood: direct.neighborhood,
        resolvedCity: direct.city || effectiveCityInput,
        preGeo: null,
      };
    }
  }

  // Fallback 1: inspect address segments / explicit neighborhood mention inside address text (same zoneId ONLY)
  let detectedCityFromAddr: string | null = null;
  if (address) {
    const fromAddr = await extractZoneRateFromAddressText(zoneId, address, effectiveCityInput);
    detectedCityFromAddr = fromAddr.detectedCity;
    if (fromAddr.rate) {
      return {
        rate: fromAddr.rate,
        resolvedNeighborhood: fromAddr.rate.neighborhood,
        resolvedCity: fromAddr.rate.city || effectiveCityInput,
        preGeo: null,
      };
    }
  }

  let resolvedCity =
    detectedCityFromAddr && (!rawCity || normalizeCityKey(rawCity) === 'curitiba')
      ? detectedCityFromAddr
      : effectiveCityInput;
  let resolvedNeighborhood = rawN;
  let preGeo: Awaited<ReturnType<typeof resolveAddressCoordinates>> | null = null;

  // Fallback 2: if neighborhood was blank, city-placeholder, or just the RMC city name, resolve official neighborhood via geocoder/CEP
  const cleanCepDigits = String(cep || '').replace(/\D/g, '');
  if (
    (!rawN || isCityStuffedAsNeighborhood || rawNIsCityItself) &&
    (address.trim().length >= 3 || cleanCepDigits.length === 8) &&
    !(rawNIsCityItself && detectCityNameInSegment(address) === normC)
  ) {
    const geo = await resolveAddressCoordinates({
      address,
      neighborhood: '',
      city: resolvedCity,
      cep,
      allowNeighborhoodFallback: false,
    });
    if (geo.resolved) preGeo = geo;
    if (geo.city && (!rawCity || normalizeCityKey(rawCity) === 'curitiba' || normalizeCityKey(geo.city) === normalizeCityKey(resolvedCity))) {
      resolvedCity = geo.city;
    }
    const geoNb = String(geo.neighborhood || '').trim();
    const geoCityKey = normalizeCityKey(geo.city || resolvedCity);
    const geoNbIsCityItself = Boolean(geoNb && detectCityNameInSegment(geoNb) === geoCityKey);
    if (geoNb && normalizeNeighborhoodKey(geoNb) !== 'curitiba' && !geoNbIsCityItself) {
      resolvedNeighborhood = geoNb;
      const fromGeo = await findZoneRate(zoneId, geoNb, geo.city || resolvedCity);
      if (fromGeo) {
        return {
          rate: fromGeo,
          resolvedNeighborhood: fromGeo.neighborhood,
          resolvedCity: fromGeo.city || geo.city || resolvedCity,
          preGeo,
        };
      }
    }
  }

  // Fallback 3 (STRICT TABLE PRIORITY): For any non-Curitiba RMC city (e.g. Piraquara),
  // if the specific neighborhood wasn't listed individually in this client's table,
  // ALWAYS check the city-wide row in THAT SAME table (e.g. "Piraquara" / "Piraquara" = R$ 60,00)
  // rather than inventing/substituting an out_of_table_km calculation.
  const finalCityKey = normalizeCityKey(resolvedCity);
  if (finalCityKey && finalCityKey !== 'curitiba') {
    const cityWideRate = await findZoneRate(zoneId, finalCityKey, finalCityKey);
    if (cityWideRate) {
      return {
        rate: cityWideRate,
        resolvedNeighborhood: resolvedNeighborhood || cityWideRate.neighborhood,
        resolvedCity: cityWideRate.city || resolvedCity,
        preGeo,
      };
    }
  }

  return {
    rate: null,
    resolvedNeighborhood: resolvedNeighborhood || rawN,
    resolvedCity: resolvedCity || effectiveCityInput,
    preGeo,
  };
}

interface CustomRingtoneRecord {
  name: string;
  mimeType: string;
  base64: string;
  updatedAt: string;
}

let cachedCustomRingtone: CustomRingtoneRecord | null | undefined = undefined;

async function getCustomRingtoneRecord(): Promise<CustomRingtoneRecord | null> {
  if (cachedCustomRingtone !== undefined) {
    return cachedCustomRingtone;
  }
  try {
    const raw = await getAppSecret('custom_ringtone_audio');
    if (!raw) {
      cachedCustomRingtone = null;
      return null;
    }
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.base64 === 'string' && typeof parsed.mimeType === 'string') {
      cachedCustomRingtone = {
        name: String(parsed.name || 'som-personalizado.mp3'),
        mimeType: String(parsed.mimeType),
        base64: String(parsed.base64),
        updatedAt: String(parsed.updatedAt || new Date().toISOString()),
      };
      return cachedCustomRingtone;
    }
  } catch {
    // ignore malformed ringtone cache
  }
  cachedCustomRingtone = null;
  return null;
}

let cachedSettingsSnapshot: any | null = null;
let cachedSettingsSnapshotAt = 0;

function invalidateSettingsCache() {
  cachedSettingsSnapshot = null;
  cachedSettingsSnapshotAt = 0;
}

async function getSettingsRow() {
  const now = Date.now();
  if (cachedSettingsSnapshot && now - cachedSettingsSnapshotAt < 60_000) {
    return { ...cachedSettingsSnapshot };
  }
  const [rows, customRingtone] = await Promise.all([
    db.select().from(settingsTable).where(eq(settingsTable.id, 1)).limit(1),
    getCustomRingtoneRecord(),
  ]);
  const base = rows[0] || {
    id: 1,
    company_name: 'Motoboy',
    company_phone: '(41) 99999-0000',
    pix_key_1: '12.345.678/0001-99',
    pix_key_1_label: 'Chave PIX 1 (CNPJ — Com Nota Fiscal)',
    pix_key_2: '41999990000',
    pix_key_2_label: 'Chave PIX 2 (Telefone — Sem Nota Fiscal)',
    pix_key_3: '',
    pix_key_3_label: 'Chave PIX 3',
    full_extra_percent: 30,
    default_cancel_fee: 16,
    fixed_return_fee: 7,
    out_of_table_km_rate: 2.25,
    ringtone_id: 'sirene_express',
  };
  const snapshot = {
    ...base,
    custom_ringtone_name: customRingtone?.name || null,
    custom_ringtone_updated_at: customRingtone?.updatedAt || null,
  };
  cachedSettingsSnapshot = snapshot;
  cachedSettingsSnapshotAt = Date.now();
  return { ...snapshot };
}

async function computeOrderPricing(params: {
  zoneId: number | null;
  pickupZoneId?: number | null;
  deliveryZoneId?: number | null;
  pickupAddress?: string;
  pickupNeighborhood?: string;
  pickupCity?: string;
  pickupCep?: string;
  pickupLat?: number | null;
  pickupLng?: number | null;
  deliveryAddress?: string;
  deliveryNeighborhood: string;
  deliveryCity: string;
  deliveryCep?: string;
  deliveryLat?: number | null;
  deliveryLng?: number | null;
  clientAddress?: string;
  clientNeighborhood?: string;
  clientCity?: string;
  clientLat?: number | null;
  clientLng?: number | null;
  hasReturn: boolean;
  isFull: boolean;
}) {
  const settings = await getSettingsRow();
  const kmRate = Number(settings.out_of_table_km_rate ?? 2.25);
  const fixedReturnFee = Number(settings.fixed_return_fee ?? 7.0);
  const fallbackFee = Number(settings.default_cancel_fee || 16);

  const effectivePickupZone = params.pickupZoneId ?? params.zoneId;
  const effectiveDeliveryZone = params.deliveryZoneId ?? params.zoneId;
  const primaryZoneId = effectiveDeliveryZone ?? effectivePickupZone ?? params.zoneId;

  let zoneName = '';
  if (primaryZoneId) {
    const zRows = await db
      .select({ name: zones.name })
      .from(zones)
      .where(eq(zones.id, primaryZoneId))
      .limit(1);
    zoneName = zRows[0]?.name || '';
  }

  const rawPickupNeighborhood =
    String(params.pickupNeighborhood || '').trim() ||
    String(params.clientNeighborhood || '').trim();
  const rawPickupCity =
    String(params.pickupCity || '').trim() ||
    String(params.clientCity || '').trim() ||
    'Curitiba';
  const rawPickupAddress = String(params.pickupAddress || params.clientAddress || '').trim();

  const rawDeliveryNeighborhood = String(params.deliveryNeighborhood || '').trim();
  const rawDeliveryCity = String(params.deliveryCity || '').trim() || 'Curitiba';
  const rawDeliveryAddress = String(params.deliveryAddress || '').trim();

  const [pickupResolution, deliveryResolution] = await Promise.all([
    resolveRateForEndpoint({
      zoneId: effectivePickupZone,
      address: rawPickupAddress,
      neighborhood: rawPickupNeighborhood,
      city: rawPickupCity,
      cep: params.pickupCep,
    }),
    resolveRateForEndpoint({
      zoneId: effectiveDeliveryZone,
      address: rawDeliveryAddress,
      neighborhood: rawDeliveryNeighborhood,
      city: rawDeliveryCity,
      cep: params.deliveryCep,
    }),
  ]);

  const pickupRate = pickupResolution.rate;
  const deliveryRate = deliveryResolution.rate;
  const effectivePickupNeighborhood = pickupResolution.resolvedNeighborhood || rawPickupNeighborhood;
  const effectivePickupCity = pickupResolution.resolvedCity || rawPickupCity;
  const effectiveDeliveryNeighborhood = deliveryResolution.resolvedNeighborhood || rawDeliveryNeighborhood;
  const effectiveDeliveryCity = deliveryResolution.resolvedCity || rawDeliveryCity;

  const pickupTablePrice = pickupRate ? Number(pickupRate.outbound_price) : null;
  const deliveryTablePrice = deliveryRate ? Number(deliveryRate.outbound_price) : null;

  const clientBaseN = normalizeNeighborhoodKey(String(params.clientNeighborhood || '').trim());
  const pickupN = normalizeNeighborhoodKey(effectivePickupNeighborhood);
  const deliveryN = normalizeNeighborhoodKey(effectiveDeliveryNeighborhood);
  const isPickupAtClientBase =
    !pickupN ||
    (Boolean(clientBaseN) && pickupN === clientBaseN) ||
    (Boolean(params.clientAddress) &&
      Boolean(params.pickupAddress) &&
      normalizeStr(String(params.pickupAddress)) === normalizeStr(String(params.clientAddress)));
  const isDeliveryAtClientBase =
    (Boolean(clientBaseN) && deliveryN === clientBaseN) ||
    (Boolean(params.clientAddress) &&
      Boolean(params.deliveryAddress) &&
      normalizeStr(String(params.deliveryAddress)) === normalizeStr(String(params.clientAddress)));

  // STRICT TABLE PRIORITY:
  // When the selected/assigned zone table explicitly defines the delivery zone/neighborhood rate,
  // ALWAYS honor deliveryTablePrice from that table rather than inventing/replacing with out-of-table KM.
  // Likewise, when returning to the client's base from a neighborhood priced in the table, honor pickupTablePrice.
  const useClientTableDeliveryDirect = deliveryTablePrice !== null && pickupTablePrice === null;
  const useClientTablePickupDirect =
    pickupTablePrice !== null && deliveryTablePrice === null && isDeliveryAtClientBase;

  let distanceKm = 0;
  let distanceSource: 'osrm' | 'haversine' | 'same_point' | 'table' = 'table';
  let outOfTablePrice: number | null = null;
  let pricingRule: 'golden_rule_zones' | 'same_zone' | 'out_of_table_km' | 'fallback' =
    'golden_rule_zones';

  if (pickupTablePrice !== null && deliveryTablePrice !== null) {
    pricingRule = pickupTablePrice === deliveryTablePrice ? 'same_zone' : 'golden_rule_zones';
  } else if (useClientTableDeliveryDirect || useClientTablePickupDirect) {
    pricingRule = 'golden_rule_zones';
  } else {
    // Quando qualquer bairro realmente não estiver na tabela, calcula a distância direta Ponto A (Coleta) -> Ponto B (Entrega)
    let pointALat =
      params.pickupLat != null && Number.isFinite(Number(params.pickupLat))
        ? Number(params.pickupLat)
        : params.clientLat != null && Number.isFinite(Number(params.clientLat))
        ? Number(params.clientLat)
        : null;
    let pointALng =
      params.pickupLng != null && Number.isFinite(Number(params.pickupLng))
        ? Number(params.pickupLng)
        : params.clientLng != null && Number.isFinite(Number(params.clientLng))
        ? Number(params.clientLng)
        : null;

    const pickupAddrText = rawPickupAddress;
    const isApproxOrFakeA = isApproximateOrFakeCoord(
      pointALat,
      pointALng,
      effectivePickupNeighborhood,
      pickupAddrText.trim().length >= 3
    );

    if (
      (pointALat === null || pointALng === null || isApproxOrFakeA) &&
      (pickupAddrText || effectivePickupNeighborhood)
    ) {
      const resolvedA =
        pickupResolution.preGeo && pickupResolution.preGeo.lat != null && pickupResolution.preGeo.lng != null
          ? pickupResolution.preGeo
          : await resolveAddressCoordinates({
              address: pickupAddrText,
              neighborhood: effectivePickupNeighborhood,
              city: effectivePickupCity,
              cep: params.pickupCep,
              allowNeighborhoodFallback: true,
            });
      if (resolvedA.resolved && resolvedA.lat != null && resolvedA.lng != null) {
        pointALat = resolvedA.lat;
        pointALng = resolvedA.lng;
      }
    }

    let pointBLat =
      params.deliveryLat != null && Number.isFinite(Number(params.deliveryLat))
        ? Number(params.deliveryLat)
        : null;
    let pointBLng =
      params.deliveryLng != null && Number.isFinite(Number(params.deliveryLng))
        ? Number(params.deliveryLng)
        : null;

    const deliveryAddrText = rawDeliveryAddress;
    const isApproxOrFakeB = isApproximateOrFakeCoord(
      pointBLat,
      pointBLng,
      effectiveDeliveryNeighborhood,
      deliveryAddrText.trim().length >= 3
    );

    if (
      (pointBLat === null || pointBLng === null || isApproxOrFakeB) &&
      (deliveryAddrText || effectiveDeliveryNeighborhood)
    ) {
      const resolvedB =
        deliveryResolution.preGeo && deliveryResolution.preGeo.lat != null && deliveryResolution.preGeo.lng != null
          ? deliveryResolution.preGeo
          : await resolveAddressCoordinates({
              address: deliveryAddrText,
              neighborhood: effectiveDeliveryNeighborhood,
              city: effectiveDeliveryCity,
              cep: params.deliveryCep,
              allowNeighborhoodFallback: true,
            });
      if (resolvedB.resolved && resolvedB.lat != null && resolvedB.lng != null) {
        pointBLat = resolvedB.lat;
        pointBLng = resolvedB.lng;
      }
    }

    if (pointALat !== null && pointALng !== null && pointBLat !== null && pointBLng !== null) {
      const routeDist = await computeDirectRouteDistanceKm(
        pointALat,
        pointALng,
        pointBLat,
        pointBLng
      );
      distanceKm = routeDist.distanceKm;
      distanceSource = routeDist.source;
      if (distanceKm > 0) {
        outOfTablePrice = Number((distanceKm * kmRate).toFixed(2));
        pricingRule = 'out_of_table_km';
      }
    }
  }

  let baseAmount = 0;
  if (pickupTablePrice !== null && deliveryTablePrice !== null) {
    baseAmount = Math.max(pickupTablePrice, deliveryTablePrice);
  } else if (useClientTableDeliveryDirect && deliveryTablePrice !== null) {
    baseAmount = deliveryTablePrice;
  } else if (useClientTablePickupDirect && pickupTablePrice !== null) {
    baseAmount = pickupTablePrice;
  } else if (outOfTablePrice !== null && outOfTablePrice > 0) {
    baseAmount = outOfTablePrice;
  } else if (pickupTablePrice !== null || deliveryTablePrice !== null) {
    baseAmount = pickupTablePrice ?? deliveryTablePrice ?? fallbackFee;
    pricingRule = 'golden_rule_zones';
  } else {
    baseAmount = fallbackFee;
    pricingRule = 'fallback';
  }

  baseAmount = Number(baseAmount.toFixed(2));
  const returnAmount = params.hasReturn ? Number(fixedReturnFee.toFixed(2)) : 0;

  const subtotal = baseAmount + returnAmount;
  const fullPercent = params.isFull ? Number(settings.full_extra_percent || 30) : 0;
  const fullAmount = params.isFull ? Number(((subtotal * fullPercent) / 100).toFixed(2)) : 0;
  const totalAmount = Number((subtotal + fullAmount).toFixed(2));
  const courierAmount = Number((totalAmount * 0.75).toFixed(2));
  const adminAmount = Number((totalAmount - courierAmount).toFixed(2));

  return {
    zoneId: primaryZoneId ?? null,
    zoneName,
    missingClientZone: !primaryZoneId,
    rateFound: Boolean(pickupRate && deliveryRate),
    pickupFound: Boolean(pickupRate),
    deliveryFound: Boolean(deliveryRate),
    pickupPrice: pickupTablePrice,
    deliveryPrice: deliveryTablePrice,
    distanceKm,
    distanceSource,
    kmRate,
    fixedReturnFee,
    pricingRule,
    baseAmount,
    returnAmount,
    fullPercent,
    fullAmount,
    totalAmount,
    courierAmount,
    adminAmount,
  };
}

async function courierHasActiveFullOrder(courierId: number): Promise<boolean> {
  const rows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.courier_id, courierId),
        eq(orders.is_deleted, 0),
        eq(orders.is_full, 1),
        inArray(orders.status, ['accepted', 'collected', 'in_transit'])
      )
    )
    .limit(1);
  return rows.length > 0;
}

async function courierHasAnyActiveOrder(courierId: number): Promise<boolean> {
  const rows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.courier_id, courierId),
        eq(orders.is_deleted, 0),
        inArray(orders.status, ['accepted', 'collected', 'in_transit'])
      )
    )
    .limit(1);
  return rows.length > 0;
}

async function getTodayAccumulatedCourierTotals(): Promise<Map<number, number>> {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const rows = await db
    .select({
      courier_id: orders.courier_id,
      total: sum(orders.courier_amount),
    })
    .from(orders)
    .where(
      and(
        eq(orders.is_deleted, 0),
        ne(orders.status, 'cancelled'),
        isNotNull(orders.courier_id),
        gte(orders.created_at, startOfDay.toISOString())
      )
    )
    .groupBy(orders.courier_id);

  const map = new Map<number, number>();
  for (const r of rows) {
    if (r.courier_id !== null) {
      map.set(r.courier_id, Number(r.total || 0));
    }
  }
  return map;
}

const PRIMARY_CURITIBA_DISPATCH_KM = 12; // Wave 1+: nearby couriers (~12 km straight-line = ~16 km road) inside Curitiba
const PRIMARY_RMC_DISPATCH_KM = 18; // Região Metropolitana primary proximity radius
const EXTENDED_CURITIBA_DISPATCH_KM = 25; // Extended progressive fallback if nobody closer accepts (covers whole metro zone, still avoids extreme outliers)
const EXTENDED_RMC_DISPATCH_KM = 32; // Extended RMC fallback if nobody closer accepts
const WAVE_STEP_MS = 105 * 1000; // 1m45s (~1:30 to 2:00) exclusivity/escalation per progressive courier wave

async function getOnlineApprovedCouriers(): Promise<UserProfile[]> {
  return (await db
    .select()
    .from(users)
    .where(
      and(
        eq(users.role, 'courier'),
        eq(users.approval_status, 'approved'),
        eq(users.is_online, 1),
        eq(users.is_deleted, 0),
        eq(users.is_blocked, 0)
      )
    )) as unknown as UserProfile[];
}

async function rankEligibleCouriersForOrder(
  order: Order,
  onlineCouriers: UserProfile[]
): Promise<{ ranked: UserProfile[]; preferredCourier: UserProfile | null }> {
  const hasRestricted = onlineCouriers.some((c) => c.restrict_to_assigned_zone === 1);
  let allRates: Array<{ zone_id: number; neighborhood: string; city: string }> = [];
  const clientZoneIdMap = new Map<number, number | null>();
  if (hasRestricted) {
    allRates = await db
      .select({
        zone_id: zoneRates.zone_id,
        neighborhood: zoneRates.neighborhood,
        city: zoneRates.city,
      })
      .from(zoneRates);
    if (order.client_id) {
      const cRows = await db
        .select({ id: users.id, assigned_zone_id: users.assigned_zone_id })
        .from(users)
        .where(eq(users.id, order.client_id))
        .limit(1);
      if (cRows[0]) clientZoneIdMap.set(cRows[0].id, cRows[0].assigned_zone_id ?? null);
    }
  }

  const clientPrefs = order.client_id
    ? await getClientCourierPrefs(order.client_id)
    : { preferred_courier_id: null, blocked_courier_ids: [] };

  const baseEligible: UserProfile[] = [];
  const zoneMatchedEligible: UserProfile[] = [];
  for (const c of onlineCouriers) {
    if (await courierHasActiveFullOrder(c.id)) continue;
    if (order.is_full === 1 && (await courierHasAnyActiveOrder(c.id))) continue;
    if (order.rejected_by_couriers?.includes(c.id)) continue;
    if (order.excluded_courier_ids?.includes(c.id)) continue;
    if (clientPrefs.blocked_courier_ids.includes(c.id)) continue;
    baseEligible.push(c);
    if (doesCourierMatchOrderZone(c, order, allRates, clientZoneIdMap)) {
      zoneMatchedEligible.push(c);
    }
  }
  // If zone filter excluded every single online courier (e.g. neighborhood spelling mismatch),
  // fall back to baseEligible so nearby couriers still get notified.
  const eligible = zoneMatchedEligible.length > 0 ? zoneMatchedEligible : baseEligible;
  if (eligible.length === 0) return { ranked: [], preferredCourier: null };

  const preferredCourier = clientPrefs.preferred_courier_id
    ? eligible.find((c) => c.id === clientPrefs.preferred_courier_id) ?? null
    : null;

  const pLat = order.pickup_lat ?? -25.4372;
  const pLng = order.pickup_lng ?? -49.27;
  const hasNewDelivery = order.delivery_lat != null && order.delivery_lng != null;
  const dLat = order.delivery_lat ?? pLat;
  const dLng = order.delivery_lng ?? pLng;
  const pickupCityNorm = normalizeCityKey(order.pickup_city || 'Curitiba');
  const isCuritibaPickup = !pickupCityNorm || pickupCityNorm === 'curitiba';
  const primaryRadiusKm = isCuritibaPickup
    ? PRIMARY_CURITIBA_DISPATCH_KM
    : PRIMARY_RMC_DISPATCH_KM;
  const maxRadiusKm = isCuritibaPickup
    ? EXTENDED_CURITIBA_DISPATCH_KM
    : EXTENDED_RMC_DISPATCH_KM;

  // Fetch active rides for eligible couriers in one batch query to detect stopped vs same-direction couriers
  const eligibleIds = eligible.map((c) => c.id);
  const activeRows =
    eligibleIds.length > 0
      ? await db
          .select({
            courier_id: orders.courier_id,
            status: orders.status,
            pickup_lat: orders.pickup_lat,
            pickup_lng: orders.pickup_lng,
            delivery_lat: orders.delivery_lat,
            delivery_lng: orders.delivery_lng,
          })
          .from(orders)
          .where(
            and(
              inArray(orders.courier_id, eligibleIds),
              eq(orders.is_deleted, 0),
              inArray(orders.status, ['accepted', 'collected', 'in_transit'])
            )
          )
      : [];

  const activeByCourier = new Map<number, typeof activeRows>();
  for (const row of activeRows) {
    if (!row.courier_id) continue;
    const list = activeByCourier.get(row.courier_id);
    if (list) list.push(row);
    else activeByCourier.set(row.courier_id, [row]);
  }

  const vectorCosine = (ax: number, ay: number, bx: number, by: number): number => {
    const magA = Math.hypot(ax, ay);
    const magB = Math.hypot(bx, by);
    if (magA < 1e-6 || magB < 1e-6) return 0;
    return (ax * bx + ay * by) / (magA * magB);
  };

  // Scale longitude by cos(lat) so directional angles are geometrically accurate
  const lngScale = Math.cos((pLat * Math.PI) / 180);
  const newRideDx = (dLng - pLng) * lngScale;
  const newRideDy = dLat - pLat;

  // Tier 0: inside primaryRadiusKm (always called first in proximity/route order)
  // Tier 1: primaryRadiusKm..maxRadiusKm ("um pouquinho mais longe" fallback waves when nobody closer accepts)
  // Tier 2: online couriers without live GPS yet (called only after GPS couriers in range)
  const scoreByCourier = new Map<number, { tier: number; scoreKm: number; directKm: number }>();
  for (const c of eligible) {
    const hasGps = c.lat != null && c.lng != null;
    if (!hasGps) {
      scoreByCourier.set(c.id, { tier: 2, scoreKm: 9999, directKm: 9999 });
      continue;
    }
    const cLat = Number(c.lat);
    const cLng = Number(c.lng);
    const directKm = haversineKm(cLat, cLng, pLat, pLng);

    // Avoid dispatching extreme cross-region outliers (> 25km Curitiba / > 32km RMC)
    if (directKm > maxRadiusKm) {
      continue;
    }

    const tier = directKm <= primaryRadiusKm ? 0 : 1;
    const courierActive = activeByCourier.get(c.id) || [];

    if (courierActive.length === 0) {
      // Free / stopped courier: pure direct proximity to client's pickup point (never penalized)
      scoreByCourier.set(c.id, { tier, scoreKm: directKm, directKm });
      continue;
    }

    // Active courier: evaluate if heading toward this pickup or along the same corridor
    let bestEffectiveKm = directKm + 2.5;
    for (const act of courierActive) {
      const targetLat = act.delivery_lat ?? act.pickup_lat;
      const targetLng = act.delivery_lng ?? act.pickup_lng;
      if (targetLat == null || targetLng == null) continue;

      const headDx = (targetLng - cLng) * lngScale;
      const headDy = targetLat - cLat;
      const toPickupDx = (pLng - cLng) * lngScale;
      const toPickupDy = pLat - cLat;

      const cosToPickup = vectorCosine(headDx, headDy, toPickupDx, toPickupDy);
      const cosCorridor = hasNewDelivery
        ? vectorCosine(headDx, headDy, newRideDx, newRideDy)
        : 0;
      const routeEndToPickupKm = haversineKm(targetLat, targetLng, pLat, pLng);

      if (cosToPickup >= 0.45 || cosCorridor >= 0.55 || routeEndToPickupKm <= 1.5) {
        // Heading in the same direction or finishing right next to the new pickup
        const candidateKm = Math.min(directKm + 0.3, routeEndToPickupKm + 0.5);
        if (candidateKm < bestEffectiveKm) bestEffectiveKm = candidateKm;
      } else if (cosToPickup < 0) {
        // Moving away from the client's pickup: detour penalty
        const awayKm = directKm + 3.0;
        if (awayKm < bestEffectiveKm) bestEffectiveKm = awayKm;
      } else {
        const neutralKm = Math.min(directKm + 1.2, routeEndToPickupKm + 1.2);
        if (neutralKm < bestEffectiveKm) bestEffectiveKm = neutralKm;
      }
    }

    scoreByCourier.set(c.id, { tier, scoreKm: bestEffectiveKm, directKm });
  }

  const eligibleInRange = eligible.filter((c) => scoreByCourier.has(c.id));
  if (eligibleInRange.length === 0) {
    return { ranked: [], preferredCourier: null };
  }

  eligibleInRange.sort((a, b) => {
    const sA = scoreByCourier.get(a.id) ?? { tier: 2, scoreKm: 9999, directKm: 9999 };
    const sB = scoreByCourier.get(b.id) ?? { tier: 2, scoreKm: 9999, directKm: 9999 };
    if (sA.tier !== sB.tier) {
      return sA.tier - sB.tier;
    }
    if (Math.abs(sA.scoreKm - sB.scoreKm) > 0.05) {
      return sA.scoreKm - sB.scoreKm;
    }
    if (Math.abs(sA.directKm - sB.directKm) > 0.05) {
      return sA.directKm - sB.directKm;
    }
    if (preferredCourier) {
      if (a.id === preferredCourier.id) return -1;
      if (b.id === preferredCourier.id) return 1;
    }
    return a.id - b.id;
  });

  return {
    ranked: eligibleInRange,
    preferredCourier:
      preferredCourier && scoreByCourier.has(preferredCourier.id) ? preferredCourier : null,
  };
}

async function addNextClosestCourierToWave(
  order: Order,
  preloadedOnlineCouriers?: UserProfile[]
): Promise<{
  updatedOrder: Order;
  addedCourier: UserProfile | null;
  activeWaveIds: number[];
}> {
  const onlineCouriers = preloadedOnlineCouriers ?? (await getOnlineApprovedCouriers());
  const { ranked } = await rankEligibleCouriersForOrder(order, onlineCouriers);
  const meta = await getOrderDispatch(order.id);
  const currentNotified = [...meta.notified_couriers];
  const notifiedSet = new Set(currentNotified.map((n) => Number(n.courier_id)));

  // Pick the next highest-priority (closest / same-direction) eligible courier not yet in the wave
  const nextCourier = ranked.find((c) => !notifiedSet.has(c.id)) ?? null;
  const nowIso = new Date().toISOString();

  if (nextCourier) {
    currentNotified.push({
      courier_id: nextCourier.id,
      courier_name: nextCourier.full_name,
      notified_at: nowIso,
    });
    await saveOrderDispatch(order.id, {
      notified_couriers: currentNotified,
      wave_last_expanded_at: nowIso,
    });
    notifiedSet.add(nextCourier.id);
  }

  const activeWaveIds = ranked.filter((c) => notifiedSet.has(c.id)).map((c) => c.id);
  const updatedOrder: Order = {
    ...order,
    notified_couriers: currentNotified,
  };
  return { updatedOrder, addedCourier: nextCourier, activeWaveIds };
}

async function selectBestCourierForOrder(
  order: Order,
  onlineCouriers: UserProfile[]
): Promise<UserProfile | null> {
  const { ranked } = await rankEligibleCouriersForOrder(order, onlineCouriers);
  return ranked[0] ?? null;
}

async function offerOrderToLowestAccumulatedCourier(order: Order): Promise<Order> {
  const nowIso = new Date().toISOString();

  // Open automatic rides with NO 30s lock and unlock ONLY the single closest eligible courier initially.
  // Subsequent nearby couriers are added progressively every WAVE_STEP_MS (1m45s) until accepted.
  const [openRow] = await db
    .update(orders)
    .set({
      courier_id: null,
      courier_name: null,
      assignment_type: 'open',
      assigned_at: null,
      updated_at: nowIso,
    })
    .where(and(eq(orders.id, order.id), eq(orders.status, 'waiting')))
    .returning();

  const hydrated = openRow ? await hydrateOrder(openRow) : order;
  const { updatedOrder } = await addNextClosestCourierToWave(hydrated);
  return updatedOrder;
}

async function findDuplicateOrderForClient(params: {
  clientId: number | null;
  clientName: string;
  targetTimeMs: number;
}): Promise<{ id: number; order_code: string } | null> {
  const rows = await db
    .select({
      id: orders.id,
      order_code: orders.order_code,
      client_id: orders.client_id,
      client_name: orders.client_name,
      scheduled_for: orders.scheduled_for,
      created_at: orders.created_at,
    })
    .from(orders)
    .where(and(eq(orders.is_deleted, 0), ne(orders.status, 'cancelled')));

  const targetDateStr = new Date(params.targetTimeMs).toLocaleDateString('en-CA');
  const normClientName = normalizeStr(params.clientName);

  for (const o of rows) {
    const sameClient =
      params.clientId != null
        ? o.client_id === params.clientId
        : normClientName.length > 0 && normalizeStr(o.client_name) === normClientName;
    if (!sameClient) continue;

    const refIso = o.scheduled_for || o.created_at;
    const refMs = new Date(refIso).getTime();
    if (Number.isNaN(refMs)) continue;
    const refDateStr = new Date(refMs).toLocaleDateString('en-CA');
    if (refDateStr !== targetDateStr) continue;

    if (Math.abs(refMs - params.targetTimeMs) <= 15 * 60 * 1000) {
      return { id: o.id, order_code: o.order_code };
    }
  }
  return null;
}

// Public company info for footer / login
app.get(
  '/api/public/info',
  wrap(async (_req, res) => {
    await cleanupExpiredRejectedRegistrations();
    const s = await getSettingsRow();
    res.json({
      company_name: s.company_name,
      company_phone: s.company_phone,
      full_extra_percent: s.full_extra_percent,
      custom_ringtone_name: s.custom_ringtone_name,
      custom_ringtone_updated_at: s.custom_ringtone_updated_at,
    });
  })
);

const DUAL_ACCOUNT_WHITELIST_EMAIL = 'rafael.superexpress@hotmail.com';
function isDualAccountEmail(email: string): boolean {
  return email.trim().toLowerCase() === DUAL_ACCOUNT_WHITELIST_EMAIL;
}

// Login (with >5 attempts in 10 min -> 15-min lockout + Central alert)
app.post(
  '/api/auth/login',
  wrap(async (req, res) => {
    await cleanupExpiredRejectedRegistrations();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const ip = getRequestIp(req);
    const attemptKey = email ? `login:${email}` : `login_ip:${ip}`;

    const activeLock = await getActiveAuthLockout(attemptKey);
    if (activeLock) {
      res.status(429).json({
        error: `Acesso bloqueado por muitas tentativas. Tente novamente em ${activeLock.remainingMinutes} minuto(s).`,
        locked: true,
        remaining_minutes: activeLock.remainingMinutes,
      });
      return;
    }

    if (!email || !password) {
      res.status(400).json({ error: 'Informe e-mail e senha.' });
      return;
    }

    const userRows = await db
      .select()
      .from(users)
      .where(and(eq(sql`LOWER(${users.email})`, email), eq(users.is_deleted, 0)))
      .orderBy(asc(users.id));

    const firstRow = userRows[0];
    const whoLabel = firstRow
      ? `${firstRow.full_name} (${firstRow.email} · ${firstRow.registration_number})`
      : `${email} (IP: ${ip})`;

    const passwordMatchedRows = userRows.filter((u) => verifyPassword(password, u.password_hash));

    if (passwordMatchedRows.length === 0) {
      const check = await recordAuthAttemptAndCheckBlock({
        attemptKey,
        attemptType: 'login',
        identifier: email,
        ipAddress: ip,
        whoLabel,
      });
      if (check.blocked) {
        res.status(429).json({
          error: `Muitas tentativas de login em 10 minutos. Acesso bloqueado por ${check.remainingMinutes} minutos.`,
          locked: true,
          remaining_minutes: check.remainingMinutes,
        });
        return;
      }
      res.status(401).json({ error: 'E-mail ou senha incorretos.' });
      return;
    }

    const requestedAccountRole =
      req.body?.account_role === 'courier'
        ? 'courier'
        : req.body?.account_role === 'client'
        ? 'client'
        : null;

    let user = passwordMatchedRows[0];
    if (passwordMatchedRows.length > 1) {
      if (requestedAccountRole) {
        user = passwordMatchedRows.find((u) => u.role === requestedAccountRole) || passwordMatchedRows[0];
      } else {
        await clearAuthAttempts(attemptKey);
        res.json({
          requires_account_choice: true,
          accounts: passwordMatchedRows.map((u) => ({
            id: u.id,
            role: u.role,
            full_name: u.full_name,
            registration_number: u.registration_number,
            approval_status: u.approval_status,
          })),
        });
        return;
      }
    }

    if (user.role === 'client' && user.approval_status === 'approved' && user.is_blocked === 0) {
      await enforce15DayOverdueBlocks(user.id);
    }

    const freshRows = await db
      .select()
      .from(users)
      .where(and(eq(users.id, user.id), eq(users.is_deleted, 0)))
      .limit(1);
    const freshUser = freshRows[0];

    if (!freshUser) {
      res.status(401).json({ error: 'Cadastro não encontrado.' });
      return;
    }

    if (freshUser.is_blocked === 1) {
      const blockMsg =
        freshUser.block_reason ||
        (freshUser.role === 'client'
          ? AUTO_OVERDUE_BLOCK_REASON
          : freshUser.role === 'courier'
          ? 'Acesso bloqueado — não está mais ativo na plataforma'
          : 'Acesso bloqueado pela Central.');
      res.status(403).json({
        error: blockMsg,
        blocked: true,
      });
      return;
    }

    if (freshUser.approval_status === 'pending') {
      res.status(403).json({
        error: 'Seu cadastro está aguardando aprovação da Central.',
        approval_status: 'pending',
      });
      return;
    }

    if (freshUser.approval_status === 'rejected') {
      const rejectedAtMs = freshUser.rejected_at ? new Date(freshUser.rejected_at).getTime() : Date.now();
      const remainingMin = Math.max(1, Math.ceil((rejectedAtMs + 30 * 60 * 1000 - Date.now()) / 60000));
      res.status(403).json({
        error: `Cadastro recusado pela Central. Você poderá enviar um novo pedido em ${remainingMin} minuto(s).`,
        approval_status: 'rejected',
        remaining_minutes: remainingMin,
      });
      return;
    }

    await clearAuthAttempts(attemptKey);

    const token = await signSession(freshUser.id, freshUser.role as UserProfile['role']);
    res.cookie('se_session', token, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/',
    });

    const settings = await getSettingsRow();
    res.json({
      token,
      user: sanitizeUser(freshUser, freshUser.role === 'admin'),
      settings,
    });
  })
);

// Firebase Google Sign-In Verification & User Linking
app.post(
  '/api/auth/firebase',
  wrap(async (req, res) => {
    await cleanupExpiredRejectedRegistrations();
    const idToken =
      String(req.body?.idToken || '').trim() ||
      (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : '');
    if (!idToken) {
      res.status(400).json({ error: 'Token de autenticação não informado.' });
      return;
    }

    let decoded;
    try {
      decoded = await adminAuth.verifyIdToken(idToken);
    } catch {
      res.status(401).json({ error: 'Sessão Google inválida ou expirada.' });
      return;
    }

    const email = (decoded.email || '').trim().toLowerCase();
    const uid = decoded.uid;
    if (!email) {
      res.status(400).json({ error: 'Conta Google sem e-mail verificado.' });
      return;
    }

    const requestedRole: 'client' | 'courier' = req.body?.role === 'courier' ? 'courier' : 'client';
    const allowDual = isDualAccountEmail(email);

    let userRows = await db
      .select()
      .from(users)
      .where(and(eq(users.firebase_uid, uid), eq(users.is_deleted, 0)));
    let user = allowDual
      ? userRows.find((r) => r.role === requestedRole) || (req.body?.role ? undefined : userRows[0])
      : userRows[0];

    if (!user) {
      const byEmail = await db
        .select()
        .from(users)
        .where(and(eq(sql`LOWER(${users.email})`, email), eq(users.is_deleted, 0)));
      user = allowDual
        ? byEmail.find((r) => r.role === requestedRole)
        : byEmail[0];
      if (user && userRows.length === 0) {
        const [linked] = await db
          .update(users)
          .set({ firebase_uid: uid })
          .where(eq(users.id, user.id))
          .returning();
        if (linked) user = linked;
      }
    }

    if (!user) {
      const regRole: 'client' | 'courier' = requestedRole;
      const firstZones = await db.select({ id: zones.id }).from(zones).orderBy(asc(zones.id)).limit(1);
      const regNumber = await generateNextRegistrationNumber(regRole);
      const nowIso = new Date().toISOString();
      const uidTaken = userRows.length > 0;
      const [created] = await db
        .insert(users)
        .values({
          firebase_uid: uidTaken ? null : uid,
          registration_number: regNumber,
          email,
          password_hash: hashPassword(crypto.randomBytes(24).toString('hex')),
          role: regRole,
          approval_status: 'pending',
          full_name: decoded.name || email.split('@')[0],
          phone: '',
          address: '',
          neighborhood: '',
          city: 'Curitiba',
          cpf: '',
          cnpj: '',
          rg: '',
          payment_method: 'dinheiro',
          assigned_zone_id: null,
          assigned_pix_slot: 1,
          plate: '',
          vehicle_model: '',
          is_online: 0,
          lat: null,
          lng: null,
          created_at: nowIso,
        })
        .returning();

      broadcastSse('profile_updated', { user: sanitizeUser(created, true) }, (c) => c.role === 'admin');
      res.status(403).json({
        error: `Cadastro enviado (${regNumber})! Aguarde a aprovação da Central para acessar.`,
        approval_status: 'pending',
        registration_number: regNumber,
      });
      return;
    }

    if (user.role === 'client' && user.approval_status === 'approved' && user.is_blocked === 0) {
      await enforce15DayOverdueBlocks(user.id);
    }
    const freshRows = await db
      .select()
      .from(users)
      .where(and(eq(users.id, user.id), eq(users.is_deleted, 0)))
      .limit(1);
    const freshUser = freshRows[0] || user;

    if (freshUser.is_blocked === 1) {
      res.status(403).json({
        error: freshUser.block_reason || AUTO_OVERDUE_BLOCK_REASON,
        blocked: true,
      });
      return;
    }
    if (freshUser.approval_status === 'pending') {
      res.status(403).json({
        error: 'Seu cadastro está aguardando aprovação da Central.',
        approval_status: 'pending',
      });
      return;
    }
    if (freshUser.approval_status === 'rejected') {
      res.status(403).json({
        error: 'Seu cadastro foi recusado pela Central.',
        approval_status: 'rejected',
      });
      return;
    }

    const token = await signSession(freshUser.id, freshUser.role as UserProfile['role']);
    res.cookie('se_session', token, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/',
    });

    const settings = await getSettingsRow();
    res.json({
      token,
      user: sanitizeUser(freshUser, freshUser.role === 'admin'),
      settings,
    });
  })
);

// Register (ONLY client or courier — never admin; >5 attempts in 10 min -> 15-min lockout)
app.post(
  '/api/auth/register',
  wrap(async (req, res) => {
    await cleanupExpiredRejectedRegistrations();
    const ip = getRequestIp(req);
    const attemptKey = `register:${ip}`;

    const activeLock = await getActiveAuthLockout(attemptKey);
    if (activeLock) {
      res.status(429).json({
        error: `Muitas tentativas de cadastro. Aguarde ${activeLock.remainingMinutes} minuto(s) para tentar novamente.`,
        locked: true,
        remaining_minutes: activeLock.remainingMinutes,
      });
      return;
    }

    const role = req.body?.role === 'courier' ? 'courier' : 'client';
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const fullName = String(req.body?.full_name || '').trim();
    const phone = String(req.body?.phone || '').trim();
    const address = String(req.body?.address || '').trim();
    const neighborhood = String(req.body?.neighborhood || '').trim();
    const city = String(req.body?.city || 'Curitiba').trim();
    const cpf = String(req.body?.cpf || '').trim();
    const cnpj = String(req.body?.cnpj || '').trim();
    const rg = String(req.body?.rg || '').trim();
    const paymentMethod = String(req.body?.payment_method || 'dinheiro').trim();
    const plate = String(req.body?.plate || '').trim().toUpperCase();
    const vehicleModel = String(req.body?.vehicle_model || '').trim();

    const whoLabel = `${fullName ? `${fullName} · ` : ''}${email || 'Cadastro'} (IP: ${ip})`;
    const rateCheck = await recordAuthAttemptAndCheckBlock({
      attemptKey,
      attemptType: 'register',
      identifier: email || ip,
      ipAddress: ip,
      whoLabel,
    });
    if (rateCheck.blocked) {
      res.status(429).json({
        error: `Muitas tentativas de cadastro em 10 minutos. Bloqueado por ${rateCheck.remainingMinutes} minutos.`,
        locked: true,
        remaining_minutes: rateCheck.remainingMinutes,
      });
      return;
    }

    if (!email || !password || password.length < 6 || !fullName || !phone) {
      res.status(400).json({
        error: 'Preencha nome completo, e-mail, telefone e senha (mínimo 6 caracteres).',
      });
      return;
    }

    const matchingEmailRows = await db
      .select()
      .from(users)
      .where(eq(sql`LOWER(${users.email})`, email));

    // If any soft-deleted account still holds this email, archive its email cleanly so it never blocks new signups
    const staleDeleted = matchingEmailRows.filter((r) => r.is_deleted === 1);
    for (const delRow of staleDeleted) {
      const archivedEmail = `${delRow.email}#deleted#${delRow.id}#${Date.now()}`;
      await db
        .update(users)
        .set({ email: archivedEmail })
        .where(eq(users.id, delRow.id));
    }

    const activeRows = matchingEmailRows.filter((r) => r.is_deleted === 0);
    const allowDualForThisEmail = isDualAccountEmail(email);

    if (allowDualForThisEmail) {
      const existingSameRole = activeRows.find((r) => r.role === role);
      if (existingSameRole) {
        if (existingSameRole.approval_status === 'rejected') {
          const rejectedAtMs = existingSameRole.rejected_at
            ? new Date(existingSameRole.rejected_at).getTime()
            : Date.now();
          const remainingMin = Math.max(1, Math.ceil((rejectedAtMs + 30 * 60 * 1000 - Date.now()) / 60000));
          res.status(409).json({
            error: `Este cadastro foi recusado recentemente. Aguarde ${remainingMin} minuto(s) para tentar novamente.`,
          });
          return;
        }
        if (existingSameRole.approval_status === 'pending') {
          broadcastSse('profile_updated', { user: sanitizeUser(existingSameRole, true) }, (c) => c.role === 'admin');
          res.status(409).json({
            error: `Seu cadastro como ${role === 'client' ? 'Cliente' : 'Motoboy'} (${existingSameRole.registration_number}) já foi enviado e está aguardando aprovação da Central.`,
            approval_status: 'pending',
            registration_number: existingSameRole.registration_number,
          });
          return;
        }
        res.status(409).json({
          error: `Já existe uma conta ativa como ${role === 'client' ? 'Cliente' : 'Motoboy'} para este e-mail. Use a aba Entrar para acessar.`,
        });
        return;
      }
      if (activeRows.filter((r) => r.role !== 'admin').length >= 2) {
        res.status(409).json({
          error: 'Limite de 2 contas adicionais (1 Cliente e 1 Motoboy) atingido para este e-mail.',
        });
        return;
      }
    } else {
      const existing = activeRows[0];
      if (existing) {
        if (existing.approval_status === 'rejected') {
          const rejectedAtMs = existing.rejected_at ? new Date(existing.rejected_at).getTime() : Date.now();
          const remainingMin = Math.max(1, Math.ceil((rejectedAtMs + 30 * 60 * 1000 - Date.now()) / 60000));
          res.status(409).json({
            error: `Este e-mail foi recusado recentemente. Aguarde ${remainingMin} minuto(s) para tentar novo cadastro.`,
          });
          return;
        }
        if (existing.approval_status === 'pending') {
          broadcastSse('profile_updated', { user: sanitizeUser(existing, true) }, (c) => c.role === 'admin');
          res.status(409).json({
            error: `Seu cadastro (${existing.registration_number}) já foi enviado e está aguardando aprovação da Central.`,
            approval_status: 'pending',
            registration_number: existing.registration_number,
          });
          return;
        }
        res.status(409).json({
          error: 'Já existe um cadastro ativo com este e-mail. Use a aba Entrar para acessar.',
        });
        return;
      }
    }

    const allowedClientRegMethods = ['dinheiro', 'pix'];
    const safePaymentMethod = allowedClientRegMethods.includes(paymentMethod) ? paymentMethod : 'dinheiro';
    const firstZones = await db.select({ id: zones.id }).from(zones).orderBy(asc(zones.id)).limit(1);
    const nowIso = new Date().toISOString();

    let resolvedLat: number | null = null;
    let resolvedLng: number | null = null;
    let resolvedNeighborhood = neighborhood;
    if (address || neighborhood) {
      const geo = await resolveAddressCoordinates({ address, neighborhood, city });
      // Never write geocoded registration/office address coordinates into a courier's live GPS lat/lng
      if (role !== 'courier' && geo.resolved && geo.lat != null && geo.lng != null) {
        resolvedLat = geo.lat;
        resolvedLng = geo.lng;
      }
      if (!resolvedNeighborhood && geo.neighborhood) {
        resolvedNeighborhood = geo.neighborhood;
      }
    }

    let regNumber = await generateNextRegistrationNumber(role);
    let created: typeof users.$inferSelect | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const [inserted] = await db
          .insert(users)
          .values({
            registration_number: regNumber,
            email,
            password_hash: hashPassword(password),
            role,
            approval_status: 'pending',
            full_name: fullName,
            phone,
            address,
            neighborhood: resolvedNeighborhood,
            city,
            cpf,
            cnpj,
            rg,
            payment_method: safePaymentMethod,
            assigned_zone_id: null,
            assigned_pix_slot: 1,
            plate: role === 'courier' ? plate : '',
            vehicle_model: role === 'courier' ? vehicleModel : '',
            is_online: 0,
            lat: resolvedLat,
            lng: resolvedLng,
            created_at: nowIso,
          })
          .returning();
        created = inserted;
        break;
      } catch (err: any) {
        if (err?.code === '23505' && attempt < 2) {
          regNumber = await generateNextRegistrationNumber(role);
          continue;
        }
        throw err;
      }
    }

    if (!created) {
      res.status(500).json({ error: 'Não foi possível concluir o cadastro. Tente novamente.' });
      return;
    }

    broadcastSse('profile_updated', { user: sanitizeUser(created, true) }, (c) => c.role === 'admin');

    res.status(201).json({
      message: 'Cadastro enviado! Aguarde a aprovação da Central para acessar.',
      registration_number: regNumber,
    });
  })
);

function hashResetCode(email: string, code: string): string {
  const secret = process.env.SESSION_SECRET || 'super-express-reset-hmac';
  return crypto.createHmac('sha256', secret).update(`${email.toLowerCase()}:${code}`).digest('hex');
}

// Forgot password: send 6-digit verification code via SMTP
app.post(
  '/api/auth/forgot-password',
  wrap(async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const ip = getRequestIp(req);
    const attemptKey = `forgot:${ip}`;

    const activeLock = await getActiveAuthLockout(attemptKey);
    if (activeLock) {
      res.status(429).json({
        error: `Muitas solicitações. Tente novamente em ${activeLock.remainingMinutes} minuto(s).`,
      });
      return;
    }

    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Informe um e-mail válido.' });
      return;
    }

    const check = await recordAuthAttemptAndCheckBlock({
      attemptKey,
      attemptType: 'login',
      identifier: email,
      ipAddress: ip,
      whoLabel: `Recuperação de senha: ${email} (IP: ${ip})`,
    });
    if (check.blocked) {
      res.status(429).json({
        error: `Muitas solicitações em 10 minutos. Aguarde ${check.remainingMinutes} minuto(s).`,
      });
      return;
    }

    const smtpHost = process.env.SMTP_HOST?.trim();
    const smtpUser = process.env.SMTP_USER?.trim();
    const smtpPass = process.env.SMTP_PASS?.trim();
    if (!smtpHost || !smtpUser || !smtpPass) {
      res.status(503).json({
        error: 'O envio de e-mail (SMTP) ainda não foi configurado no servidor. Contate a Central.',
      });
      return;
    }

    const userRows = await db
      .select({ id: users.id, email: users.email, full_name: users.full_name })
      .from(users)
      .where(and(eq(sql`LOWER(${users.email})`, email), eq(users.is_deleted, 0)))
      .limit(1);
    const user = userRows[0];

    if (!user) {
      res.json({
        ok: true,
        message: 'Se este e-mail estiver cadastrado, enviaremos o código de recuperação em instantes.',
      });
      return;
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hashResetCode(user.email, code);
    const expiresAtMs = Date.now() + 15 * 60 * 1000;
    const nowIso = new Date().toISOString();

    await db
      .update(passwordResets)
      .set({ used: 1 })
      .where(and(eq(passwordResets.user_id, user.id), eq(passwordResets.used, 0)));
    await db.insert(passwordResets).values({
      user_id: user.id,
      email: user.email.toLowerCase(),
      code_hash: codeHash,
      expires_at_ms: expiresAtMs,
      attempts: 0,
      used: 0,
      created_at: nowIso,
    });

    try {
      const port = Number(process.env.SMTP_PORT || 587);
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port,
        secure: port === 465,
        auth: { user: smtpUser, pass: smtpPass },
      });
      await transporter.sendMail({
        from: process.env.SMTP_FROM || smtpUser,
        to: user.email,
        subject: 'Super Express — Código de recuperação de senha',
        text: `Olá, ${user.full_name}.\n\nSeu código para criar uma nova senha no Super Express é: ${code}\n\nEste código é válido por 15 minutos.`,
      });
    } catch (err) {
      console.error('Failed to send reset email:', err);
      res.status(500).json({ error: 'Falha ao enviar o e-mail de recuperação. Tente novamente.' });
      return;
    }

    res.json({
      ok: true,
      message: 'Se este e-mail estiver cadastrado, enviaremos o código de recuperação em instantes.',
    });
  })
);

app.post(
  '/api/auth/reset-password',
  wrap(async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const code = String(req.body?.code || '').trim();
    const newPassword = String(req.body?.new_password || '');

    if (!email || !/^\d{6}$/.test(code) || newPassword.length < 6) {
      res.status(400).json({
        error: 'Informe e-mail, código de 6 dígitos e nova senha (mínimo 6 caracteres).',
      });
      return;
    }

    const rows = await db
      .select()
      .from(passwordResets)
      .where(and(eq(passwordResets.email, email), eq(passwordResets.used, 0)))
      .orderBy(desc(passwordResets.id))
      .limit(1);
    const row = rows[0];

    if (!row || Date.now() > Number(row.expires_at_ms)) {
      res.status(400).json({ error: 'Código inválido ou expirado. Solicite um novo código.' });
      return;
    }

    const nextAttempts = Number(row.attempts || 0) + 1;
    await db
      .update(passwordResets)
      .set({ attempts: nextAttempts })
      .where(eq(passwordResets.id, row.id));
    if (nextAttempts > 5) {
      await db.update(passwordResets).set({ used: 1 }).where(eq(passwordResets.id, row.id));
      res.status(429).json({ error: 'Muitas tentativas incorretas. Solicite um novo código.' });
      return;
    }

    const expectedHash = hashResetCode(email, code);
    const aBuf = Buffer.from(expectedHash, 'hex');
    const bBuf = Buffer.from(String(row.code_hash || ''), 'hex');
    if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) {
      res.status(400).json({ error: 'Código incorreto. Verifique seu e-mail e tente novamente.' });
      return;
    }

    const nextPasswordHash = hashPassword(newPassword);
    if (isDualAccountEmail(email)) {
      await db
        .update(users)
        .set({ password_hash: nextPasswordHash })
        .where(and(eq(sql`LOWER(${users.email})`, email), eq(users.is_deleted, 0)));
    } else {
      await db
        .update(users)
        .set({ password_hash: nextPasswordHash })
        .where(eq(users.id, row.user_id));
    }
    await db.update(passwordResets).set({ used: 1 }).where(eq(passwordResets.id, row.id));
    await clearAuthAttempts(`login:${email}`);
    await db.delete(authLockouts).where(eq(authLockouts.lock_key, `login:${email}`));

    res.json({ ok: true, message: 'Senha atualizada com sucesso! Faça login com sua nova senha.' });
  })
);

app.post(
  '/api/auth/logout',
  wrap(async (req, res) => {
    await revokeSessionToken(extractToken(req));
    res.clearCookie('se_session', { path: '/' });
    res.json({ ok: true });
  })
);

app.get(
  '/api/auth/me',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const settings = await getSettingsRow();
    res.json({ user: req.user, settings });
  })
);

// Real-time SSE stream
app.get('/api/events', requireAuth, (req: AuthedRequest, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  req.socket?.setNoDelay?.(true);
  res.flushHeaders?.();

  const id = sseSeq++;
  const client: SseClient = {
    id,
    userId: req.user!.id,
    role: req.user!.role,
    res,
  };
  sseClients.set(id, client);
  res.write(`event: connected\ndata: ${JSON.stringify({ userId: req.user!.id, _bootId: SERVER_BOOT_ID })}\n\n`);

  if (req.user!.role === 'admin' && courierLiveLocations.size > 0) {
    try {
      for (const [courierId, live] of courierLiveLocations.entries()) {
        const locIso = new Date(live.updatedAtMs).toISOString();
        const payload = {
          _bootId: SERVER_BOOT_ID,
          userId: courierId,
          lat: live.lat,
          lng: live.lng,
          heading: live.heading,
          speed: live.speed,
          location_updated_at: locIso,
          updated_at: locIso,
          ...(live.battery_level !== null
            ? {
                battery_level: live.battery_level,
                battery_updated_at: live.battery_updated_at,
              }
            : {}),
        };
        res.write(`event: courier_location\ndata: ${JSON.stringify(payload)}\n\n`);
      }
    } catch {
      // ignore initial sse sync error
    }
  } else if (req.user!.role === 'client' && courierLiveLocations.size > 0) {
    getClientActiveCourierPayloads(req.user!.id)
      .then((payloads) => {
        if (!sseClients.has(id)) return;
        for (const payload of payloads) {
          res.write(`event: courier_location\ndata: ${JSON.stringify(payload)}\n\n`);
        }
      })
      .catch(() => {});
  }

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      sseClients.delete(id);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(id);
  });
});

async function getAdminPushTargetIds(): Promise<number[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.role, 'admin'),
        eq(users.approval_status, 'approved'),
        eq(users.is_deleted, 0),
        eq(users.is_blocked, 0)
      )
    );
  return rows.map((r) => r.id);
}

async function getEligibleCourierPushTargetIds(
  order?: Order,
  preloadedOnlineCouriers?: UserProfile[]
): Promise<number[]> {
  const rows = preloadedOnlineCouriers ?? (await getOnlineApprovedCouriers());
  if (!order) return rows.map((r) => r.id);

  // If exclusively assigned (manual by Central), target that courier directly
  if (order.courier_id) {
    const match = rows.find(
      (r) =>
        r.id === order.courier_id &&
        !order.rejected_by_couriers?.includes(r.id) &&
        !order.excluded_courier_ids?.includes(r.id)
    );
    return match ? [match.id] : [];
  }

  // Open/scheduled waiting order: rank eligible couriers within max range by proximity & direction
  const { ranked } = await rankEligibleCouriersForOrder(order, rows);
  if (ranked.length === 0) return [];

  // For opened progressive-wave orders, restrict to couriers already unlocked in notified_couriers
  const meta = await getOrderDispatch(order.id);
  const notifiedList =
    meta.notified_couriers.length > 0 ? meta.notified_couriers : order.notified_couriers || [];
  if (order.assignment_type === 'open' || notifiedList.length > 0) {
    const notifiedSet = new Set(notifiedList.map((n) => Number(n.courier_id)));
    return ranked.filter((r) => notifiedSet.has(r.id)).map((r) => r.id);
  }

  // Unopened scheduled reminders target eligible couriers within range
  return ranked.map((r) => r.id);
}

function formatOrderValorBrl(value: number): string {
  const num = Number.isFinite(Number(value)) ? Number(value) : 0;
  return `R$ ${num.toFixed(2).replace('.', ',')}`;
}

function buildRidePushPayload(
  order: Order,
  opts: {
    prefix?: string;
    soundMode: 'loud' | 'repeat' | 'soft';
    targetRole: 'courier' | 'admin' | 'staff';
    eventType: string;
    title?: string;
  }
) {
  const destino = order.delivery_neighborhood || 'Curitiba';
  const coleta = order.pickup_neighborhood || 'Curitiba';
  const valor = formatOrderValorBrl(order.total_amount);
  const fullBadge = order.is_full === 1 ? '[FULL] ' : '';
  const prefixText = opts.prefix ? `${opts.prefix} ` : '';
  const isFull = order.is_full === 1;
  const isScheduled = order.is_scheduled === 1;
  const isSiren = isFull || isScheduled;
  const distKm =
    order.pickup_lat != null &&
    order.pickup_lng != null &&
    order.delivery_lat != null &&
    order.delivery_lng != null
      ? haversineKm(order.pickup_lat, order.pickup_lng, order.delivery_lat, order.delivery_lng)
      : null;
  const distText = distKm != null && Number.isFinite(distKm) ? ` · Dist.: ~${distKm.toFixed(1)} km` : '';
  const timerHint = opts.targetRole === 'courier' && order.status === 'waiting' ? ' · Aceite: 30s' : '';
  const defaultTitle = isFull
    ? '🚨 SIRENE FULL — Super Express!'
    : isScheduled
    ? '🚨 SIRENE AGENDADA — Super Express!'
    : '🔔 Nova Corrida — Super Express';
  return {
    title: opts.title || defaultTitle,
    body: `${fullBadge}${prefixText}Destino: ${destino}${distText} · Valor: ${valor}${timerHint} · Coleta: ${coleta} (${order.order_code})`,
    orderId: order.id,
    urgent: true,
    persistent: true,
    soundMode: opts.soundMode,
    targetRole: opts.targetRole,
    eventType: opts.eventType,
    isFull,
    isScheduled,
    isSiren,
    url: `/?orderId=${order.id}`,
    tag: `order-${order.id}`,
  };
}

type WhatsAppStageKey =
  | 'created'
  | 'accepted'
  | 'arrived'
  | 'collected'
  | 'in_transit'
  | 'delivered'
  | 'cancelled';

interface WhatsAppConfigState {
  enabled: boolean;
  webhook_url: string;
  webhook_token: string;
  notify_stages: Record<WhatsAppStageKey, boolean>;
}

const DEFAULT_WHATSAPP_CONFIG: WhatsAppConfigState = {
  enabled: true,
  webhook_url: '',
  webhook_token: '',
  notify_stages: {
    created: true,
    accepted: true,
    arrived: true,
    collected: true,
    in_transit: true,
    delivered: true,
    cancelled: true,
  },
};

async function getWhatsAppConfig(): Promise<WhatsAppConfigState> {
  try {
    const raw = await getAppSecret(WHATSAPP_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_WHATSAPP_CONFIG, notify_stages: { ...DEFAULT_WHATSAPP_CONFIG.notify_stages } };
    const parsed = JSON.parse(raw);
    return {
      enabled: parsed?.enabled !== false,
      webhook_url: typeof parsed?.webhook_url === 'string' ? parsed.webhook_url.trim() : '',
      webhook_token: typeof parsed?.webhook_token === 'string' ? parsed.webhook_token.trim() : '',
      notify_stages: {
        created: parsed?.notify_stages?.created !== false,
        accepted: parsed?.notify_stages?.accepted !== false,
        arrived: parsed?.notify_stages?.arrived !== false,
        collected: parsed?.notify_stages?.collected !== false,
        in_transit: parsed?.notify_stages?.in_transit !== false,
        delivered: parsed?.notify_stages?.delivered !== false,
        cancelled: parsed?.notify_stages?.cancelled !== false,
      },
    };
  } catch {
    return { ...DEFAULT_WHATSAPP_CONFIG, notify_stages: { ...DEFAULT_WHATSAPP_CONFIG.notify_stages } };
  }
}

async function saveWhatsAppConfig(next: WhatsAppConfigState): Promise<WhatsAppConfigState> {
  await setAppSecret(WHATSAPP_CONFIG_KEY, JSON.stringify(next));
  return next;
}

async function getWhatsAppOutbox(): Promise<any[]> {
  try {
    const raw = await getAppSecret(WHATSAPP_OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function appendWhatsAppOutboxItem(item: any): Promise<void> {
  try {
    const cur = await getWhatsAppOutbox();
    const updated = [item, ...cur].slice(0, 40);
    await setAppSecret(WHATSAPP_OUTBOX_KEY, JSON.stringify(updated));
  } catch {
    // ignore storage warning
  }
}

async function ensureTrackingTokenForOrder(orderId: number): Promise<string | null> {
  if (!Number.isInteger(orderId) || orderId <= 0) return null;
  const meta = await getOrderDispatch(orderId);
  let token = meta.tracking_token;
  if (!token) {
    token = crypto.randomBytes(12).toString('hex');
    await saveOrderDispatch(orderId, { tracking_token: token });
  }
  await setAppSecret(`${TRACK_TOKEN_KEY_PREFIX}${token}`, String(orderId));
  return token;
}

function normalizeBrPhoneForWhatsApp(raw: string | null | undefined): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 10) return '';
  return digits.startsWith('55') ? digits : `55${digits}`;
}

async function autoNotifyClientWhatsApp(order: Order, stage: WhatsAppStageKey): Promise<void> {
  try {
    const cfg = await getWhatsAppConfig();
    if (!cfg.enabled || !cfg.notify_stages[stage]) return;

    let phoneRaw = '';
    if (order.client_id) {
      const cRows = await db
        .select({ phone: users.phone })
        .from(users)
        .where(eq(users.id, order.client_id))
        .limit(1);
      phoneRaw = cRows[0]?.phone || '';
    }
    const phoneDigits = normalizeBrPhoneForWhatsApp(phoneRaw);
    const token = await ensureTrackingTokenForOrder(order.id).catch(() => null);
    const baseUrl = String(process.env.APP_URL || '').replace(/\/+$/, '');
    const trackingUrl = token
      ? `${baseUrl ? baseUrl : ''}/?track=${token}`
      : '';
    const st = await getSettingsRow();
    const company = st?.company_name || 'Super Express';
    const courierLabel = order.courier_name || 'nosso motoboy';
    const destino = order.delivery_neighborhood || order.delivery_address || 'destino';
    const coleta = order.pickup_neighborhood || order.pickup_address || 'coleta';
    const valorFmt = formatOrderValorBrl(order.total_amount);

    const stageMessages: Record<WhatsAppStageKey, string> = {
      created: `Olá ${order.client_name}! Sua corrida *${order.order_code}* foi registrada (${coleta} → ${destino}, ${valorFmt}) e estamos buscando o motoboy mais próximo.${trackingUrl ? `\n\n📍 Acompanhe ao vivo: ${trackingUrl}` : ''}\n— ${company}`,
      accepted: `Olá ${order.client_name}! O motoboy *${courierLabel}* aceitou a corrida *${order.order_code}* e está a caminho da coleta em ${coleta}.${trackingUrl ? `\n\n📍 Rastreio ao vivo: ${trackingUrl}` : ''}\n— ${company}`,
      arrived: `Olá ${order.client_name}! O motoboy *${courierLabel}* chegou ao local da corrida *${order.order_code}*.${trackingUrl ? `\n\n📍 Acompanhe: ${trackingUrl}` : ''}\n— ${company}`,
      collected: `Olá ${order.client_name}! Pedido da corrida *${order.order_code}* coletado por *${courierLabel}*.${trackingUrl ? `\n\n📍 Rastreio ao vivo: ${trackingUrl}` : ''}\n— ${company}`,
      in_transit: `Olá ${order.client_name}! Sua entrega *${order.order_code}* saiu em rota para ${destino} com *${courierLabel}*.${trackingUrl ? `\n\n📍 Acompanhe no mapa: ${trackingUrl}` : ''}\n— ${company}`,
      delivered: `Olá ${order.client_name}! Corrida *${order.order_code}* entregue com sucesso em ${destino}!${order.receiver_name ? `\n👤 Recebido por: *${order.receiver_name}*` : ''}\nValor: ${valorFmt}.\nObrigado pela preferência!\n— ${company}`,
      cancelled: `Olá ${order.client_name}! Informamos que a corrida *${order.order_code}* foi cancelada.${order.cancel_reason ? ` Motivo: ${order.cancel_reason}.` : ''}\nQualquer dúvida fale com a Central.\n— ${company}`,
    };

    const message = stageMessages[stage];
    const waUrl = phoneDigits
      ? `https://wa.me/${phoneDigits}?text=${encodeURIComponent(message)}`
      : `https://wa.me/?text=${encodeURIComponent(message)}`;

    let sentViaWebhook = false;
    let webhookError: string | undefined;
    if (cfg.webhook_url && /^https?:\/\//i.test(cfg.webhook_url)) {
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (cfg.webhook_token) {
          headers['Authorization'] = `Bearer ${cfg.webhook_token}`;
          headers['apikey'] = cfg.webhook_token;
        }
        const resp = await fetch(cfg.webhook_url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            event: 'whatsapp_status_update',
            stage,
            order_id: order.id,
            order_code: order.order_code,
            status: order.status,
            client_name: order.client_name,
            phone: phoneDigits,
            number: phoneDigits,
            message,
            text: message,
            tracking_url: trackingUrl,
            wa_url: waUrl,
            company_name: company,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (resp.ok) {
          sentViaWebhook = true;
        } else {
          webhookError = `HTTP ${resp.status}`;
        }
      } catch (err: any) {
        webhookError = err?.message || 'Erro de conexão com webhook';
      }
    }

    const outboxItem = {
      id: `${order.id}_${stage}_${Date.now()}`,
      order_id: order.id,
      order_code: order.order_code,
      stage,
      client_name: order.client_name,
      phone: phoneDigits || phoneRaw || '',
      message,
      tracking_url: trackingUrl,
      wa_url: waUrl,
      sent_via_webhook: sentViaWebhook,
      ...(webhookError ? { webhook_error: webhookError } : {}),
      created_at: new Date().toISOString(),
    };
    await appendWhatsAppOutboxItem(outboxItem);
    broadcastSse('whatsapp_client_update', { item: outboxItem }, (c) => c.role === 'admin');
  } catch (err) {
    console.warn('[WhatsApp Auto] Warning:', (err as any)?.message || err);
  }
}

function toBrtDateKey(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

async function buildDailyReportForDate(targetDateKey: string) {
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(targetDateKey)
    ? targetDateKey
    : toBrtDateKey(new Date());

  const allOrderRows = await db.select().from(orders).where(eq(orders.is_deleted, 0));
  const nowMs = Date.now();

  let createdCount = 0;
  let deliveredCount = 0;
  let inProgressCount = 0;
  let waitingCount = 0;
  let cancelledCount = 0;
  let overdueCount = 0;

  let grossRevenue = 0;
  let cancelFees = 0;
  let centralCommission = 0;
  let courierPayouts = 0;
  let tipsTotal = 0;
  let cashCollectedByCouriers = 0;
  let pixTotal = 0;
  let cashTotal = 0;
  let aVistaTotal = 0;
  let blocoTotal = 0;

  const courierMap = new Map<
    string,
    {
      courier_id: number | null;
      courier_name: string;
      deliveries: number;
      gross_amount: number;
      commission_amount: number;
      tips_amount: number;
      cash_collected: number;
    }
  >();
  const clientMap = new Map<
    string,
    {
      client_id: number | null;
      client_name: string;
      rides_count: number;
      total_amount: number;
    }
  >();

  for (const o of allOrderRows) {
    const createdKey = toBrtDateKey(o.created_at);
    const deliveredKey = o.delivered_at ? toBrtDateKey(o.delivered_at) : createdKey;
    const cancelledKey = o.cancelled_at ? toBrtDateKey(o.cancelled_at) : createdKey;

    if (createdKey === dateKey) {
      createdCount++;
      if (o.status === 'waiting') {
        waitingCount++;
        const waitMs = nowMs - new Date(o.created_at).getTime();
        if ((o.is_scheduled !== 1 || o.schedule_opened === 1) && waitMs >= 15 * 60 * 1000) {
          overdueCount++;
        }
      } else if (['accepted', 'collected', 'in_transit'].includes(o.status)) {
        inProgressCount++;
        const lastStepIso = o.started_at || o.collected_at || o.accepted_at || o.created_at;
        if (nowMs - new Date(lastStepIso).getTime() >= 15 * 60 * 1000) {
          overdueCount++;
        }
      }
    }

    if (o.status === 'cancelled' && cancelledKey === dateKey) {
      cancelledCount++;
      cancelFees += Number(o.cancel_fee || 0);
    }

    if (o.status === 'delivered' && deliveredKey === dateKey) {
      deliveredCount++;
      const total = Number(o.total_amount || 0);
      const tip = Number(o.tip_amount || 0);
      const cAmt = Number(o.courier_amount || 0);
      const aAmt = Number(o.admin_amount || Math.max(0, total - cAmt));
      grossRevenue += total;
      courierPayouts += cAmt;
      centralCommission += aAmt;
      tipsTotal += tip;

      if (o.payment_method === 'dinheiro') {
        cashTotal += total;
        cashCollectedByCouriers += total;
      } else if (o.payment_method === 'pix') {
        pixTotal += total;
      } else if (o.payment_method === 'a_vista') {
        aVistaTotal += total;
      } else {
        blocoTotal += total;
      }

      const cKey = o.courier_id ? `id:${o.courier_id}` : `name:${o.courier_name || 'Sem motoboy'}`;
      const existingCourier = courierMap.get(cKey) || {
        courier_id: o.courier_id ?? null,
        courier_name: o.courier_name || 'Sem motoboy',
        deliveries: 0,
        gross_amount: 0,
        commission_amount: 0,
        tips_amount: 0,
        cash_collected: 0,
      };
      existingCourier.deliveries += 1;
      existingCourier.gross_amount += total;
      existingCourier.commission_amount += cAmt;
      existingCourier.tips_amount += tip;
      if (o.payment_method === 'dinheiro') {
        existingCourier.cash_collected += total;
      }
      courierMap.set(cKey, existingCourier);

      const clKey = o.client_id ? `id:${o.client_id}` : `name:${o.client_name}`;
      const existingClient = clientMap.get(clKey) || {
        client_id: o.client_id ?? null,
        client_name: o.client_name || 'Cliente',
        rides_count: 0,
        total_amount: 0,
      };
      existingClient.rides_count += 1;
      existingClient.total_amount += total;
      clientMap.set(clKey, existingClient);
    }
  }

  const report = {
    date: dateKey,
    generated_at: new Date().toISOString(),
    counts: {
      created: createdCount,
      delivered: deliveredCount,
      in_progress: inProgressCount,
      waiting: waitingCount,
      cancelled: cancelledCount,
      overdue: overdueCount,
    },
    financials: {
      gross_revenue: Number(grossRevenue.toFixed(2)),
      cancel_fees: Number(cancelFees.toFixed(2)),
      central_commission: Number(centralCommission.toFixed(2)),
      courier_payouts: Number(courierPayouts.toFixed(2)),
      tips_total: Number(tipsTotal.toFixed(2)),
      cash_collected_by_couriers: Number(cashCollectedByCouriers.toFixed(2)),
      pix_total: Number(pixTotal.toFixed(2)),
      cash_total: Number(cashTotal.toFixed(2)),
      a_vista_total: Number(aVistaTotal.toFixed(2)),
      bloco_total: Number(blocoTotal.toFixed(2)),
    },
    couriers: Array.from(courierMap.values())
      .map((c) => ({
        ...c,
        gross_amount: Number(c.gross_amount.toFixed(2)),
        commission_amount: Number(c.commission_amount.toFixed(2)),
        tips_amount: Number(c.tips_amount.toFixed(2)),
        cash_collected: Number(c.cash_collected.toFixed(2)),
        net_settlement: Number((c.commission_amount + c.tips_amount - c.cash_collected).toFixed(2)),
      }))
      .sort((a, b) => b.deliveries - a.deliveries),
    clients: Array.from(clientMap.values())
      .map((c) => ({
        ...c,
        total_amount: Number(c.total_amount.toFixed(2)),
      }))
      .sort((a, b) => b.total_amount - a.total_amount),
  };

  await setAppSecret(`${DAILY_REPORT_KEY_PREFIX}${dateKey}`, JSON.stringify(report)).catch(() => {});
  return report;
}

// Web Push VAPID Public Key & Subscription Management
app.get(
  '/api/push/vapid-public-key',
  requireAuth,
  wrap(async (_req, res) => {
    res.json({ publicKey: await getPublicVapidKey() });
  })
);

app.post(
  '/api/push/subscribe',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const sub = req.body?.subscription || req.body;
    const endpoint = String(sub?.endpoint || '').trim();
    const p256dh = String(sub?.keys?.p256dh || '').trim();
    const auth = String(sub?.keys?.auth || '').trim();

    if (!endpoint || !endpoint.startsWith('https://') || !p256dh || !auth) {
      res.status(400).json({ error: 'Inscrição Push inválida.' });
      return;
    }

    await savePushSubscription({
      userId: req.user!.id,
      endpoint,
      p256dh,
      auth,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 240),
    });
    res.json({ ok: true });
  })
);

app.post(
  '/api/push/unsubscribe',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const endpoint = req.body?.endpoint ? String(req.body.endpoint).trim() : undefined;
    await deletePushSubscription(req.user!.id, endpoint);
    res.json({ ok: true });
  })
);

app.post(
  '/api/push/native/register',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const token = String(req.body?.token || '').trim();
    const rawPlatform = String(req.body?.platform || '').trim().toLowerCase();
    const platform: 'android' | 'ios' = rawPlatform === 'ios' ? 'ios' : 'android';
    if (!token || token.length < 16 || token.length > 4096) {
      res.status(400).json({ error: 'Token FCM/APNs nativo inválido.' });
      return;
    }

    await saveNativePushToken({
      userId: req.user!.id,
      token,
      platform,
      deviceManufacturer: String(req.body?.manufacturer || ''),
      deviceModel: String(req.body?.model || ''),
      appVersion: String(req.body?.appVersion || ''),
    });
    res.json({ ok: true, platform });
  })
);

app.post(
  '/api/push/native/unregister',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const token = req.body?.token ? String(req.body.token).trim() : undefined;
    await deleteNativePushToken(req.user!.id, token);
    res.json({ ok: true });
  })
);

app.get(
  '/api/push/status',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const endpoint = req.query?.endpoint ? String(req.query.endpoint).trim() : undefined;
    const nativeToken = req.query?.nativeToken ? String(req.query.nativeToken).trim() : undefined;
    const [status, nativeStatus, fcmDiag] = await Promise.all([
      getUserPushSubscriptionStatus(req.user!.id, endpoint),
      getUserNativePushStatus(req.user!.id, nativeToken),
      getFcmDiagnostics(),
    ]);
    res.json({
      vapidConfigured: true,
      fcmConfigured: fcmDiag.fcmConfigured,
      fcmProjectId: fcmDiag.fcmProjectId,
      androidProjectId: fcmDiag.androidProjectId,
      fcmProjectMismatch: fcmDiag.fcmProjectMismatch,
      activeSubscriptions: status.count + nativeStatus.count,
      webSubscriptions: status.count,
      nativePushTokens: nativeStatus.count,
      currentDeviceRegistered: status.endpointMatched || nativeStatus.tokenMatched,
      nativeDeviceRegistered: nativeStatus.tokenMatched,
      nativeTokensCount: nativeStatus.count,
      nativeRegistered: nativeStatus.tokenMatched,
      fcmLastError: nativeStatus.fcmLastError || fcmDiag.fcmLastError,
    });
  })
);

app.get(
  '/api/push/diagnostics',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const endpoint = req.query?.endpoint ? String(req.query.endpoint).trim() : undefined;
    const nativeToken = req.query?.nativeToken ? String(req.query.nativeToken).trim() : undefined;
    const [vapidKey, status, nativeStatus, fcmDiag] = await Promise.all([
      getPublicVapidKey(),
      getUserPushSubscriptionStatus(req.user!.id, endpoint),
      getUserNativePushStatus(req.user!.id, nativeToken),
      getFcmDiagnostics(),
    ]);
    res.json({
      vapidConfigured: Boolean(vapidKey),
      fcmConfigured: fcmDiag.fcmConfigured,
      fcmProjectId: fcmDiag.fcmProjectId,
      androidProjectId: fcmDiag.androidProjectId,
      fcmProjectMismatch: fcmDiag.fcmProjectMismatch,
      activeSubscriptions: status.count + nativeStatus.count,
      webSubscriptions: status.count,
      nativePushTokens: nativeStatus.count,
      currentDeviceRegistered: status.endpointMatched || nativeStatus.tokenMatched,
      nativeDeviceRegistered: nativeStatus.tokenMatched,
      endpoints: status.endpoints,
      nativeDevices: nativeStatus.devices,
      nativeTokensCount: nativeStatus.count,
      fcmLastError: nativeStatus.fcmLastError || fcmDiag.fcmLastError,
    });
  })
);

app.post(
  '/api/push/test',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const rawDelay = Number(req.body?.delay_seconds ?? 0);
    const delaySeconds = Number.isFinite(rawDelay) ? Math.max(0, Math.min(30, Math.round(rawDelay))) : 0;

    const [status, nativeStatus] = await Promise.all([
      getUserPushSubscriptionStatus(userId),
      getUserNativePushStatus(userId),
    ]);
    if (status.count + nativeStatus.count === 0) {
      res.status(400).json({
        error:
          'Este dispositivo ainda não está inscrito para notificações em segundo plano. Toque em "Permitir notificações" primeiro.',
      });
      return;
    }

    const nativeOnly = req.body?.nativeOnly === true;
    const callerRole = req.user!.role;
    const isClientCaller = callerRole === 'client';
    const payload = {
      title: isClientCaller
        ? '🔔 Super Express — Teste de Aviso Suave'
        : '🔔 Nova Corrida — Super Express',
      body: isClientCaller
        ? 'Aviso suave ativo para confirmação de motoboy e mensagens do chat, mesmo com a tela bloqueada.'
        : 'Destino: Centro · Valor: R$ 25,00 (Teste com tela desligada e som ativo)',
      urgent: true,
      persistent: !isClientCaller,
      soundMode: (isClientCaller ? 'soft' : 'loud') as 'loud' | 'repeat' | 'soft',
      targetRole: callerRole as 'client' | 'courier' | 'admin',
      eventType: 'push_test',
      tag: `push-test-${userId}-${Date.now()}`,
      url: '/',
      nativeOnly,
    };

    if (delaySeconds > 0) {
      setTimeout(() => {
        sendPushToUsers([userId], {
          ...payload,
          tag: `push-test-${userId}-${Date.now()}`,
        }).catch((err) => {
          console.warn('[PushDual] Delayed test push failed:', err);
        });
      }, delaySeconds * 1000);

      res.json({
        ok: true,
        scheduled: true,
        delaySeconds,
        activeSubscriptions: status.count + nativeStatus.count,
      });
      return;
    }

    const delivery = await sendPushToUsers([userId], {
      ...payload,
      tag: `push-test-${userId}-${Date.now()}`,
    });
    res.json({
      ok: delivery.sent + delivery.nativeSent > 0,
      scheduled: false,
      delaySeconds: 0,
      activeSubscriptions: status.count + nativeStatus.count,
      delivery,
    });
  })
);

// OpenStreetMap + Official Curitiba Street/Number Geocode Proxy
app.get(
  '/api/geocode',
  requireAuth,
  wrap(async (req, res) => {
    const q = String(req.query.q || '').slice(0, 180);
    const cep = String(req.query.cep || '').slice(0, 20);
    const neighborhood = String(req.query.neighborhood || '').slice(0, 100);
    const city = String(req.query.city || '').slice(0, 100);
    const results = await searchOpenStreetMapAddresses(q, { cep, neighborhood, city });
    res.json({ results });
  })
);

// Live route distance calculator (OSRM driving distance with Haversine fallback)
app.get(
  '/api/route-distance',
  requireAuth,
  wrap(async (req, res) => {
    const pLat = Number(req.query.pickup_lat);
    const pLng = Number(req.query.pickup_lng);
    const dLat = Number(req.query.delivery_lat);
    const dLng = Number(req.query.delivery_lng);
    if (
      !Number.isFinite(pLat) ||
      !Number.isFinite(pLng) ||
      !Number.isFinite(dLat) ||
      !Number.isFinite(dLng)
    ) {
      res.status(400).json({ error: 'Coordenadas inválidas.' });
      return;
    }
    const route = await computeDirectRouteDistanceKm(pLat, pLng, dLat, dLng);
    const straightKm = Number(haversineKm(pLat, pLng, dLat, dLng).toFixed(2));
    res.json({ distanceKm: route.distanceKm, straightKm, source: route.source });
  })
);

// Distinct official neighborhoods from pricing tables (Curitiba first, then RMC)
app.get(
  '/api/neighborhoods',
  requireAuth,
  wrap(async (_req, res) => {
    const rows = await db
      .select({
        neighborhood: zoneRates.neighborhood,
        city: zoneRates.city,
      })
      .from(zoneRates);
    const seen = new Set<string>();
    const list: Array<{ neighborhood: string; city: string }> = [];
    for (const r of rows) {
      const n = String(r.neighborhood || '').trim();
      const c = String(r.city || '').trim();
      if (!n || !c) continue;
      const key = `${n.toLowerCase()}|${c.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        list.push({ neighborhood: n, city: c });
      }
    }
    list.sort((a, b) => {
      const aCwb = a.city.toLowerCase() === 'curitiba' ? 0 : 1;
      const bCwb = b.city.toLowerCase() === 'curitiba' ? 0 : 1;
      if (aCwb !== bCwb) return aCwb - bCwb;
      return a.neighborhood.localeCompare(b.neighborhood, 'pt-BR');
    });
    res.json({ neighborhoods: list });
  })
);

// Save manual neighborhood correction for a street + number (persisted in Cloud SQL)
app.post(
  '/api/geocode/override',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const b = req.body || {};
    const street = String(b.street || '').trim().slice(0, 180);
    const number = b.number !== undefined ? String(b.number || '').trim().slice(0, 20) : undefined;
    const neighborhood = String(b.neighborhood || '').trim().slice(0, 80);
    const city = String(b.city || 'Curitiba').trim().slice(0, 60) || 'Curitiba';
    const cep = String(b.cep || '').trim().slice(0, 16);
    const lat = b.lat != null && Number.isFinite(Number(b.lat)) ? Number(b.lat) : null;
    const lng = b.lng != null && Number.isFinite(Number(b.lng)) ? Number(b.lng) : null;

    if (street.length < 3 || neighborhood.length < 2) {
      res.status(400).json({ error: 'Informe o endereço e o bairro correto.' });
      return;
    }

    const saved = await saveStreetNeighborhoodOverride({
      street,
      number,
      neighborhood,
      city,
      cep,
      lat,
      lng,
      userId: req.user!.id,
    });
    res.json({ override: saved });
  })
);

// Price quote
app.post(
  '/api/orders/quote',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const b = req.body || {};
    let targetClient: typeof users.$inferSelect | null = null;
    if (req.user!.role === 'admin') {
      if (b.client_id) {
        const cRows = await db
          .select()
          .from(users)
          .where(and(eq(users.id, Number(b.client_id)), eq(users.role, 'client'), eq(users.is_deleted, 0)))
          .limit(1);
        targetClient = cRows[0] ?? null;
      } else if (b.client_reg_number) {
        const reg = String(b.client_reg_number).trim().toUpperCase();
        if (reg) {
          const cRows = await db
            .select()
            .from(users)
            .where(
              and(
                eq(sql`UPPER(${users.registration_number})`, reg),
                eq(users.role, 'client'),
                eq(users.is_deleted, 0)
              )
            )
            .limit(1);
          targetClient = cRows[0] ?? null;
        }
      }
    } else if (req.user!.role === 'client') {
      const cRows = await db
        .select()
        .from(users)
        .where(and(eq(users.id, req.user!.id), eq(users.is_deleted, 0)))
        .limit(1);
      targetClient = cRows[0] ?? null;
    }

    // ALWAYS enforce the exact assigned_zone_id of the client from PostgreSQL.
    // Never let a fallback/stale zone_id override a registered client's assigned price table.
    const adminSelectedZoneId =
      req.user!.role === 'admin' && b.zone_id && !Number.isNaN(Number(b.zone_id))
        ? Number(b.zone_id)
        : null;
    const zoneId = targetClient
      ? (targetClient.assigned_zone_id ?? adminSelectedZoneId ?? null)
      : adminSelectedZoneId ??
        (req.user!.role === 'client' ? req.user!.assigned_zone_id ?? null : null);
    const pickupZoneId =
      targetClient && targetClient.assigned_zone_id
        ? zoneId
        : !targetClient && b.pickup_zone_id
        ? Number(b.pickup_zone_id)
        : zoneId;
    const deliveryZoneId =
      targetClient && targetClient.assigned_zone_id
        ? zoneId
        : !targetClient && b.delivery_zone_id
        ? Number(b.delivery_zone_id)
        : zoneId;

    const refUser = targetClient || req.user!;
    const pricing = await computeOrderPricing({
      zoneId,
      pickupZoneId,
      deliveryZoneId,
      pickupAddress: String(b.pickup_address || (targetClient ? targetClient.address : '') || ''),
      pickupNeighborhood: String(
        b.pickup_neighborhood || (targetClient ? targetClient.neighborhood : '') || ''
      ),
      pickupCity: String(b.pickup_city || (targetClient ? targetClient.city : '') || 'Curitiba'),
      pickupCep: String(b.pickup_cep || ''),
      pickupLat: b.pickup_lat != null ? Number(b.pickup_lat) : targetClient ? targetClient.lat : null,
      pickupLng: b.pickup_lng != null ? Number(b.pickup_lng) : targetClient ? targetClient.lng : null,
      deliveryAddress: String(b.delivery_address || ''),
      deliveryNeighborhood: String(b.delivery_neighborhood || ''),
      deliveryCity: String(b.delivery_city || 'Curitiba'),
      deliveryCep: String(b.delivery_cep || ''),
      deliveryLat: b.delivery_lat != null ? Number(b.delivery_lat) : null,
      deliveryLng: b.delivery_lng != null ? Number(b.delivery_lng) : null,
      clientAddress: targetClient ? targetClient.address || '' : refUser.address || '',
      clientNeighborhood: targetClient ? targetClient.neighborhood || '' : refUser.neighborhood || '',
      clientCity: targetClient ? targetClient.city || 'Curitiba' : refUser.city || 'Curitiba',
      clientLat:
        b.client_lat != null ? Number(b.client_lat) : targetClient ? targetClient.lat : null,
      clientLng:
        b.client_lng != null ? Number(b.client_lng) : targetClient ? targetClient.lng : null,
      hasReturn: Boolean(b.has_return),
      isFull: Boolean(b.is_full),
    });
    res.json(pricing);
  })
);

// Orders List (strictly scoped per role, excluding soft-deleted orders)
app.get(
  '/api/orders',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const u = req.user!;
    if (u.role === 'admin') {
      const rows = await db
        .select()
        .from(orders)
        .where(eq(orders.is_deleted, 0))
        .orderBy(desc(orders.id));
      res.json({ orders: await hydrateOrders(rows, { id: u.id, role: u.role }) });
      return;
    }

    if (u.role === 'client') {
      const rows = await db
        .select()
        .from(orders)
        .where(and(eq(orders.client_id, u.id), eq(orders.is_deleted, 0)))
        .orderBy(desc(orders.id));
      res.json({ orders: await hydrateOrders(rows, { id: u.id, role: u.role }) });
      return;
    }

    const [hasFullLock, hasAnyActive, rows] = await Promise.all([
      courierHasActiveFullOrder(u.id),
      courierHasAnyActiveOrder(u.id),
      db
        .select()
        .from(orders)
        .where(
          and(eq(orders.is_deleted, 0), or(eq(orders.courier_id, u.id), eq(orders.status, 'waiting')))
        )
        .orderBy(desc(orders.id)),
    ]);

    const hydrated = await hydrateOrders(rows, { id: u.id, role: u.role });
    const waitingOpenIds = hydrated
      .filter((o) => o.status === 'waiting' && !o.courier_id)
      .map((o) => Number(o.id));
    const dispatchMapForFilter = await getOrdersDispatchMap(waitingOpenIds);
    let courierRates: Array<{ zone_id: number; neighborhood: string; city: string }> = [];
    const clientZoneIdMap = new Map<number, number | null>();
    if (u.restrict_to_assigned_zone === 1 && u.assigned_zone_id) {
      const allCachedRates = await getAllZoneRatesCached();
      courierRates = allCachedRates
        .filter((r) => r.zone_id === u.assigned_zone_id)
        .map((r) => ({
          zone_id: r.zone_id,
          neighborhood: r.neighborhood,
          city: r.city,
        }));
      const cIds = Array.from(
        new Set(hydrated.filter((o) => o.client_id).map((o) => Number(o.client_id)))
      );
      if (cIds.length > 0) {
        const czRows = await db
          .select({ id: users.id, assigned_zone_id: users.assigned_zone_id })
          .from(users)
          .where(inArray(users.id, cIds));
        for (const r of czRows) {
          clientZoneIdMap.set(r.id, r.assigned_zone_id ?? null);
        }
      }
    }

    const filtered = hydrated.filter((o) => {
      if (o.courier_id === u.id) {
        if (o.is_scheduled === 1 && o.schedule_opened !== 1 && o.status === 'waiting') {
          return false;
        }
        return true;
      }
      if (o.status === 'waiting' && !o.courier_id) {
        if (o.is_scheduled === 1 && o.schedule_opened !== 1) return false;
        if (u.is_online !== 1) return false;
        if (hasFullLock) return false;
        if (o.is_full === 1 && hasAnyActive) return false;
        if (o.rejected_by_couriers.includes(u.id)) return false;
        if (o.excluded_courier_ids?.includes(u.id)) return false;
        const dispatchNotified = dispatchMapForFilter.get(Number(o.id))?.notified_couriers ?? [];
        const wasNotified = dispatchNotified.some((n) => Number(n.courier_id) === u.id);
        if (dispatchNotified.length > 0 || o.assignment_type === 'open') {
          // Progressive wave gating: only couriers already added to the active wave see/accept this ride
          if (!wasNotified) return false;
        } else if (!doesCourierMatchOrderZone(u, o, courierRates, clientZoneIdMap)) {
          return false;
        }
        return true;
      }
      return false;
    });

    res.json({ orders: filtered });
  })
);

// List Trash Orders (CENTRAL ONLY, auto-purges expired >30d first)
app.get(
  '/api/orders/trash',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    await purgeExpiredTrashOrders(true);
    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.is_deleted, 1))
      .orderBy(desc(orders.deleted_at), desc(orders.id));
    res.json({
      orders: await hydrateOrders(rows, { id: req.user!.id, role: 'admin' }),
      retention_days: ORDER_TRASH_RETENTION_DAYS,
    });
  })
);

// Client creates order (immediate or scheduled)
app.post(
  '/api/orders',
  requireAuth,
  requireRole('client'),
  wrap(async (req: AuthedRequest, res) => {
    const client = req.user!;
    await enforce15DayOverdueBlocks(client.id);
    const freshRows = await db
      .select({ is_blocked: users.is_blocked, block_reason: users.block_reason })
      .from(users)
      .where(eq(users.id, client.id))
      .limit(1);
    const freshClient = freshRows[0];
    if (freshClient?.is_blocked === 1) {
      res.status(403).json({
        error: freshClient.block_reason || AUTO_OVERDUE_BLOCK_REASON,
        blocked: true,
      });
      return;
    }

    const b = req.body || {};

    if (!b.pickup_address || !b.delivery_address) {
      res.status(400).json({ error: 'Selecione os endereços de coleta e entrega.' });
      return;
    }

    const isScheduled = Boolean(b.is_scheduled);
    let scheduledForIso: string | null = null;
    if (isScheduled || b.scheduled_for) {
      const parsed = b.scheduled_for ? new Date(String(b.scheduled_for)) : null;
      if (!parsed || Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        res.status(400).json({ error: 'Não é permitido agendar corrida em horário anterior ao momento atual.' });
        return;
      }
      if (isScheduled) {
        scheduledForIso = parsed.toISOString();
      }
    }

    // Operating hours check applies ONLY to immediate rides (scheduled rides are always allowed)
    if (!isScheduled) {
      const hoursStatus = getBusinessHoursStatus();
      if (!hoursStatus.isOpen) {
        res.status(403).json({
          error: hoursStatus.closedMessage,
          code: 'OUTSIDE_BUSINESS_HOURS',
          business_hours: hoursStatus,
        });
        return;
      }
    }

    const targetTimeMs = scheduledForIso ? new Date(scheduledForIso).getTime() : Date.now();
    if (b.confirm_duplicate !== true) {
      const dup = await findDuplicateOrderForClient({
        clientId: client.id,
        clientName: client.full_name,
        targetTimeMs,
      });
      if (dup) {
        res.status(409).json({
          error: `Já existe a corrida ${dup.order_code} para este cliente neste mesmo dia e horário. Deseja criar mesmo assim?`,
          code: 'DUPLICATE_ORDER_WARNING',
          existing_order_code: dup.order_code,
        });
        return;
      }
    }

    const hasReturn = Boolean(b.has_return);
    const isFull = Boolean(b.is_full);
    const paymentMethod = client.payment_method || 'dinheiro';

    const pickupAddressStr = String(b.pickup_address || client.address || '').trim();
    const pickupNeighborhoodStr = String(b.pickup_neighborhood || client.neighborhood || '').trim();
    const pickupCityStr = String(b.pickup_city || client.city || 'Curitiba').trim() || 'Curitiba';
    const deliveryAddressStr = String(b.delivery_address || '').trim();
    const deliveryNeighborhoodStr = String(b.delivery_neighborhood || '').trim();
    const deliveryCityStr = String(b.delivery_city || 'Curitiba').trim() || 'Curitiba';

    let pickupLat =
      b.pickup_lat != null && Number.isFinite(Number(b.pickup_lat))
        ? Number(b.pickup_lat)
        : client.lat;
    let pickupLng =
      b.pickup_lng != null && Number.isFinite(Number(b.pickup_lng))
        ? Number(b.pickup_lng)
        : client.lng;
    const pickupNeedsResolve = isApproximateOrFakeCoord(
      pickupLat,
      pickupLng,
      pickupNeighborhoodStr,
      pickupAddressStr.length >= 3
    );
    if (pickupNeedsResolve) {
      const geoA = await resolveAddressCoordinates({
        address: pickupAddressStr,
        neighborhood: pickupNeighborhoodStr,
        city: pickupCityStr,
        cep: String(b.pickup_cep || ''),
      });
      if (geoA.resolved && geoA.lat != null && geoA.lng != null) {
        pickupLat = geoA.lat;
        pickupLng = geoA.lng;
      } else {
        // NEVER store fake Centro/Batel or rough neighborhood centroid as if it were the exact street pin
        pickupLat = null;
        pickupLng = null;
      }
    }

    let deliveryLat =
      b.delivery_lat != null && Number.isFinite(Number(b.delivery_lat))
        ? Number(b.delivery_lat)
        : null;
    let deliveryLng =
      b.delivery_lng != null && Number.isFinite(Number(b.delivery_lng))
        ? Number(b.delivery_lng)
        : null;
    const deliveryNeedsResolve = isApproximateOrFakeCoord(
      deliveryLat,
      deliveryLng,
      deliveryNeighborhoodStr,
      deliveryAddressStr.length >= 3
    );
    if (deliveryNeedsResolve) {
      const geoB = await resolveAddressCoordinates({
        address: deliveryAddressStr,
        neighborhood: deliveryNeighborhoodStr,
        city: deliveryCityStr,
        cep: String(b.delivery_cep || ''),
      });
      if (geoB.resolved && geoB.lat != null && geoB.lng != null) {
        deliveryLat = geoB.lat;
        deliveryLng = geoB.lng;
      } else {
        deliveryLat = null;
        deliveryLng = null;
      }
    }

    // Always read the client's exact assigned_zone_id fresh from PostgreSQL (never allow body override)
    const freshClientZoneRows = await db
      .select({ assigned_zone_id: users.assigned_zone_id })
      .from(users)
      .where(eq(users.id, client.id))
      .limit(1);
    const exactClientZoneId = freshClientZoneRows[0]?.assigned_zone_id ?? null;

    const pricing = await computeOrderPricing({
      zoneId: exactClientZoneId,
      pickupZoneId: exactClientZoneId,
      deliveryZoneId: exactClientZoneId,
      pickupAddress: pickupAddressStr,
      pickupNeighborhood: pickupNeighborhoodStr,
      pickupCity: pickupCityStr,
      pickupCep: String(b.pickup_cep || ''),
      pickupLat,
      pickupLng,
      deliveryAddress: deliveryAddressStr,
      deliveryNeighborhood: deliveryNeighborhoodStr,
      deliveryCity: deliveryCityStr,
      deliveryCep: String(b.delivery_cep || ''),
      deliveryLat,
      deliveryLng,
      clientAddress: client.address,
      clientNeighborhood: client.neighborhood,
      clientCity: client.city,
      clientLat: client.lat,
      clientLng: client.lng,
      hasReturn,
      isFull,
    });

    const nowIso = new Date().toISOString();
    const orderCode = await generateNextOrderCode();
    let zoneName = pricing.zoneName || '';
    if (!zoneName && exactClientZoneId) {
      const zRows = await db
        .select({ name: zones.name })
        .from(zones)
        .where(eq(zones.id, exactClientZoneId))
        .limit(1);
      zoneName = zRows[0]?.name || '';
    }

    const [inserted] = await db
      .insert(orders)
      .values({
        order_code: orderCode,
        client_id: client.id,
        client_name: client.full_name,
        client_reg_number: client.registration_number,
        zone_name: zoneName,
        is_manual: 0,
        pickup_address: pickupAddressStr,
        pickup_neighborhood: pickupNeighborhoodStr,
        pickup_city: pickupCityStr,
        pickup_cep: String(b.pickup_cep || ''),
        pickup_lat: pickupLat ?? null,
        pickup_lng: pickupLng ?? null,
        delivery_address: deliveryAddressStr,
        delivery_neighborhood: deliveryNeighborhoodStr,
        delivery_city: deliveryCityStr,
        delivery_cep: String(b.delivery_cep || ''),
        delivery_lat: deliveryLat ?? null,
        delivery_lng: deliveryLng ?? null,
        has_return: hasReturn ? 1 : 0,
        is_full: isFull ? 1 : 0,
        full_extra_percent: pricing.fullPercent,
        notes: String(b.notes || ''),
        courier_instructions: '',
        created_by_name: client.full_name,
        base_amount: pricing.baseAmount,
        return_amount: pricing.returnAmount,
        full_amount: pricing.fullAmount,
        total_amount: pricing.totalAmount,
        courier_amount: pricing.courierAmount,
        admin_amount: pricing.adminAmount,
        payment_method: paymentMethod,
        status: 'waiting',
        is_scheduled: isScheduled ? 1 : 0,
        scheduled_for: scheduledForIso,
        schedule_opened: isScheduled ? 0 : 1,
        last_alert_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .returning();

    const clientExtraStops = sanitizeExtraStops(b.extra_stops);
    const clientCourierPrefs = await getClientCourierPrefs(client.id);
    if (
      (clientExtraStops.length > 0 || clientCourierPrefs.blocked_courier_ids.length > 0) &&
      inserted?.id
    ) {
      await saveOrderDispatch(Number(inserted.id), {
        ...(clientExtraStops.length > 0 ? { extra_stops: clientExtraStops } : {}),
        ...(clientCourierPrefs.blocked_courier_ids.length > 0
          ? { excluded_courier_ids: clientCourierPrefs.blocked_courier_ids }
          : {}),
      }).catch(() => {});
    }

    let created = await hydrateOrder(inserted);
    if (!isScheduled) {
      created = await offerOrderToLowestAccumulatedCourier(created);
    }

    await recordOrderHistory({
      orderId: created.id,
      orderCode: created.order_code,
      eventType: isScheduled ? 'scheduled' : 'created',
      actorId: client.id,
      actorName: client.full_name,
      actorRole: 'client',
      details: isScheduled
        ? `Corrida agendada para ${new Date(scheduledForIso!).toLocaleString('pt-BR')} · ${created.pickup_neighborhood} → ${created.delivery_neighborhood} (R$ ${created.total_amount.toFixed(2)})`
        : `Corrida criada: ${created.pickup_neighborhood} → ${created.delivery_neighborhood} (R$ ${created.total_amount.toFixed(2)})${hasReturn ? ' · Com retorno' : ''}${isFull ? ' · FULL' : ''}`,
      createdAt: nowIso,
    });

    const [adminTargets, rawCourierTargets] = await Promise.all([
      getAdminPushTargetIds(),
      getEligibleCourierPushTargetIds(created),
    ]);
    const courierTargets = Array.from(
      new Set(
        created.courier_id ? [...rawCourierTargets, created.courier_id] : rawCourierTargets
      )
    );

    // Emit realtime SSE/WS alert immediately so sound triggers the instant the client places the order
    if (isScheduled) {
      broadcastSse(
        'order_scheduled',
        { order: created },
        (c) => c.role === 'admin' || (c.role === 'courier' && courierTargets.includes(c.userId))
      );
      broadcastSse('order_updated', { order: created }, (c) => c.userId === client.id);
    } else {
      broadcastSse(
        'order_created',
        { order: created },
        (c) => c.role === 'admin' || (c.role === 'courier' && courierTargets.includes(c.userId))
      );
      broadcastSse('order_updated', { order: created }, (c) => c.userId === client.id);
    }

    if (!isScheduled && courierTargets.length > 0) {
      const trackedClientOrderCouriers = await appendNotifiedCouriers(
        created.id,
        courierTargets
      ).catch(() => []);
      if (trackedClientOrderCouriers.length > 0) {
        created = { ...created, notified_couriers: trackedClientOrderCouriers };
      }
    }

    if (isScheduled) {
      const schedLabel = scheduledForIso ? new Date(scheduledForIso).toLocaleString('pt-BR') : '';
      await Promise.allSettled([
        adminTargets.length > 0
          ? sendPushToUsers(
              adminTargets,
              buildRidePushPayload(created, {
                title: '🚨 SIRENE CORRIDA AGENDADA — Super Express!',
                prefix: `Agendada (${schedLabel}) ·`,
                soundMode: 'loud',
                targetRole: 'admin',
                eventType: 'order_scheduled',
              })
            )
          : Promise.resolve(),
        courierTargets.length > 0
          ? sendPushToUsers(
              courierTargets,
              buildRidePushPayload(created, {
                title: '🚨 SIRENE CORRIDA AGENDADA — Super Express!',
                prefix: `Agendada (${schedLabel}) ·`,
                soundMode: 'loud',
                targetRole: 'courier',
                eventType: 'order_scheduled',
              })
            )
          : Promise.resolve(),
      ]);
    } else {
      await Promise.allSettled([
        adminTargets.length > 0
          ? sendPushToUsers(
              adminTargets,
              buildRidePushPayload(created, {
                soundMode: 'loud',
                targetRole: 'admin',
                eventType: 'order_created',
              })
            )
          : Promise.resolve(),
        courierTargets.length > 0
          ? sendPushToUsers(
              courierTargets,
              buildRidePushPayload(created, {
                soundMode: 'loud',
                targetRole: 'courier',
                eventType: 'order_created',
              })
            )
          : Promise.resolve(),
      ]);
    }

    if (!isScheduled) {
      autoNotifyClientWhatsApp(created, 'created').catch(() => {});
      if (courierTargets.length > 0) {
        notifyCouriersWhatsAppForOrder({
          order: created,
          targetCourierIds: courierTargets,
          reason: 'nova_corrida',
        }).catch(() => {});
      }
    }

    res.status(201).json({ order: created });
  })
);

// Central creates manual order (individual courier split or 75%/25% default; immediate, scheduled, or silent control record)
app.post(
  '/api/orders/manual',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const b = req.body || {};
    const totalAmount = Number(b.total_amount);

    if (!b.pickup_address || !b.delivery_address || Number.isNaN(totalAmount) || totalAmount <= 0) {
      res.status(400).json({ error: 'Preencha coleta, entrega e um valor válido da corrida.' });
      return;
    }

    const recordOnly = Boolean(b.record_only);
    const isScheduled = recordOnly ? false : Boolean(b.is_scheduled);
    let scheduledForIso: string | null = null;
    if (!recordOnly && (isScheduled || b.scheduled_for)) {
      const parsed = b.scheduled_for ? new Date(String(b.scheduled_for)) : null;
      if (!parsed || Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        res.status(400).json({ error: 'Não é permitido agendar corrida em horário anterior ao momento atual.' });
        return;
      }
      if (isScheduled) {
        scheduledForIso = parsed.toISOString();
      }
    }

    const hasCourierInput =
      b.courier_id !== undefined && b.courier_id !== null && String(b.courier_id).trim() !== '';
    let selectedCourier: any = null;
    if (hasCourierInput) {
      const parsedCourierId = Number(b.courier_id);
      if (!Number.isInteger(parsedCourierId) || parsedCourierId <= 0) {
        res.status(400).json({ error: 'Motoboy responsável inválido.' });
        return;
      }
      const courierRows = await db
        .select()
        .from(users)
        .where(
          and(
            eq(users.id, parsedCourierId),
            eq(users.role, 'courier'),
            eq(users.approval_status, 'approved'),
            eq(users.is_deleted, 0)
          )
        )
        .limit(1);
      selectedCourier = courierRows[0] ?? null;
      if (!selectedCourier) {
        res.status(400).json({ error: 'Motoboy responsável não encontrado ou não aprovado.' });
        return;
      }
      if (!recordOnly) {
        if (selectedCourier.is_blocked === 1) {
          res.status(400).json({ error: 'Este motoboy está bloqueado e não pode receber corridas.' });
          return;
        }
        if (!isScheduled) {
          if (selectedCourier.is_online !== 1) {
            res.status(400).json({
              error:
                'O motoboy selecionado está offline. Para enviar agora ele precisa estar Online, ou use "Salvar e guardar no sistema".',
            });
            return;
          }
          if (await courierHasActiveFullOrder(selectedCourier.id)) {
            res.status(400).json({ error: 'Este motoboy está em uma corrida FULL exclusiva.' });
            return;
          }
        }
      }
    }

    let linkedClient: any = null;
    if (b.client_reg_number) {
      const reg = String(b.client_reg_number).trim().toUpperCase();
      const rows = await db
        .select()
        .from(users)
        .where(
          and(
            eq(sql`UPPER(${users.registration_number})`, reg),
            eq(users.role, 'client'),
            eq(users.is_deleted, 0)
          )
        )
        .limit(1);
      linkedClient = rows[0] ?? null;
    } else if (b.client_id !== undefined && b.client_id !== null && String(b.client_id).trim() !== '') {
      const parsedClientId = Number(b.client_id);
      if (Number.isInteger(parsedClientId) && parsedClientId > 0) {
        const rows = await db
          .select()
          .from(users)
          .where(and(eq(users.id, parsedClientId), eq(users.role, 'client'), eq(users.is_deleted, 0)))
          .limit(1);
        linkedClient = rows[0] ?? null;
      }
    }

    const clientName = linkedClient?.full_name || String(b.client_name || '').trim();
    if (!clientName) {
      res.status(400).json({ error: 'Informe o nome ou número de cadastro do cliente.' });
      return;
    }

    const targetTimeMs = scheduledForIso ? new Date(scheduledForIso).getTime() : Date.now();
    if (b.confirm_duplicate !== true) {
      const dup = await findDuplicateOrderForClient({
        clientId: linkedClient?.id ?? null,
        clientName,
        targetTimeMs,
      });
      if (dup) {
        res.status(409).json({
          error: `Já existe a corrida ${dup.order_code} para este cliente neste mesmo dia e horário. Deseja criar mesmo assim?`,
          code: 'DUPLICATE_ORDER_WARNING',
          existing_order_code: dup.order_code,
        });
        return;
      }
    }

    let courierPercent = 75;
    let adminPercent = 25;
    let courierAmount = Number((totalAmount * 0.75).toFixed(2));
    let adminAmount = Number((totalAmount - courierAmount).toFixed(2));

    if (selectedCourier) {
      const split = normalizeCourierSplit(
        selectedCourier.courier_percent,
        selectedCourier.admin_percent
      );
      const computed = computeSplitAmounts(totalAmount, split.courierPercent);
      courierPercent = computed.courierPercent;
      adminPercent = computed.adminPercent;
      courierAmount = computed.courierAmount;
      adminAmount = computed.adminAmount;
    } else if (recordOnly) {
      courierPercent = 0;
      adminPercent = 100;
      courierAmount = 0;
      adminAmount = Number(totalAmount.toFixed(2));
    }

    const nowIso = new Date().toISOString();
    const orderCode = await generateNextOrderCode();
    const isFull = Boolean(b.is_full);
    const hasReturn = Boolean(b.has_return);
    const allPaymentMethods = [
      'a_vista',
      'dinheiro',
      'pix',
      'bloco_semanal',
      'bloco_quinzenal',
      'bloco_mensal',
    ];
    const requestedPayment = String(b.payment_method || '').trim();
    const paymentMethod = allPaymentMethods.includes(requestedPayment)
      ? requestedPayment
      : linkedClient?.payment_method || 'dinheiro';
    const courierInstructions = String(b.courier_instructions || '').trim();
    const rawExcluded = Array.isArray(b.excluded_courier_ids) ? b.excluded_courier_ids : [];
    const linkedClientPrefs = linkedClient?.id
      ? await getClientCourierPrefs(linkedClient.id)
      : { preferred_courier_id: null, blocked_courier_ids: [] };
    const excludedCourierIds: number[] = Array.from(
      new Set(
        [...rawExcluded, ...linkedClientPrefs.blocked_courier_ids]
          .map((id: any) => Number(id))
          .filter((id: number) => Number.isInteger(id) && id > 0 && id !== selectedCourier?.id)
      )
    );

    const safeCoord = (val: any): number | null => {
      if (val === undefined || val === null || val === '') return null;
      const n = Number(val);
      return Number.isFinite(n) ? n : null;
    };

    const manualPickupAddr = String(b.pickup_address || linkedClient?.address || '').trim();
    const manualPickupNeighborhood = String(b.pickup_neighborhood || linkedClient?.neighborhood || '').trim();
    const manualPickupCity = String(b.pickup_city || linkedClient?.city || 'Curitiba').trim() || 'Curitiba';
    const manualPickupCep = String(b.pickup_cep || '').trim();
    let resolvedPickupLat = safeCoord(b.pickup_lat) ?? linkedClient?.lat ?? null;
    let resolvedPickupLng = safeCoord(b.pickup_lng) ?? linkedClient?.lng ?? null;
    const manualPickupNeedsResolve = isApproximateOrFakeCoord(
      resolvedPickupLat,
      resolvedPickupLng,
      manualPickupNeighborhood,
      manualPickupAddr.length >= 3
    );
    if (manualPickupNeedsResolve) {
      const geoManualA = await resolveAddressCoordinates({
        address: manualPickupAddr,
        neighborhood: manualPickupNeighborhood,
        city: manualPickupCity,
        cep: manualPickupCep,
      });
      if (geoManualA.resolved && geoManualA.lat != null && geoManualA.lng != null) {
        resolvedPickupLat = geoManualA.lat;
        resolvedPickupLng = geoManualA.lng;
      } else {
        resolvedPickupLat = null;
        resolvedPickupLng = null;
      }
    }

    const manualDeliveryAddr = String(b.delivery_address || '').trim();
    const manualDeliveryNeighborhood = String(b.delivery_neighborhood || '').trim();
    const manualDeliveryCity = String(b.delivery_city || 'Curitiba').trim() || 'Curitiba';
    const manualDeliveryCep = String(b.delivery_cep || '').trim();
    let resolvedDeliveryLat = safeCoord(b.delivery_lat);
    let resolvedDeliveryLng = safeCoord(b.delivery_lng);
    const manualDeliveryNeedsResolve = isApproximateOrFakeCoord(
      resolvedDeliveryLat,
      resolvedDeliveryLng,
      manualDeliveryNeighborhood,
      manualDeliveryAddr.length >= 3
    );
    if (manualDeliveryNeedsResolve) {
      const geoManualB = await resolveAddressCoordinates({
        address: manualDeliveryAddr,
        neighborhood: manualDeliveryNeighborhood,
        city: manualDeliveryCity,
        cep: manualDeliveryCep,
      });
      if (geoManualB.resolved && geoManualB.lat != null && geoManualB.lng != null) {
        resolvedDeliveryLat = geoManualB.lat;
        resolvedDeliveryLng = geoManualB.lng;
      } else {
        resolvedDeliveryLat = null;
        resolvedDeliveryLng = null;
      }
    }

    // NEVER substitute fake Centro (-25.4372, -49.27) or fake Batel (-25.4422, -49.2845)
    const finalPickupLat = resolvedPickupLat;
    const finalPickupLng = resolvedPickupLng;
    const finalDeliveryLat = resolvedDeliveryLat;
    const finalDeliveryLng = resolvedDeliveryLng;

    // Enforce the linked client's assigned price table (or selected avulso/fallback zone table)
    // whenever Central didn't override the value manually, and always persist the table's zone_name onto the order.
    const requestedManualZoneId =
      b.zone_id && !Number.isNaN(Number(b.zone_id)) ? Number(b.zone_id) : null;
    const manualZoneId: number | null = linkedClient
      ? (linkedClient.assigned_zone_id ?? requestedManualZoneId ?? null)
      : requestedManualZoneId;
    let manualZoneName = '';
    if (manualZoneId) {
      const zRows = await db
        .select({ name: zones.name })
        .from(zones)
        .where(eq(zones.id, manualZoneId))
        .limit(1);
      manualZoneName = zRows[0]?.name || '';
    }

    let finalBaseAmount = totalAmount;
    let finalReturnAmount = 0;
    let finalFullAmount = 0;
    let finalFullPercent = 0;
    let finalTotalAmount = totalAmount;

    if (manualZoneId && b.use_client_table === true) {
      const clientTablePricing = await computeOrderPricing({
        zoneId: manualZoneId,
        pickupZoneId: manualZoneId,
        deliveryZoneId: manualZoneId,
        pickupAddress: manualPickupAddr,
        pickupNeighborhood: manualPickupNeighborhood,
        pickupCity: manualPickupCity,
        pickupCep: manualPickupCep,
        pickupLat: finalPickupLat,
        pickupLng: finalPickupLng,
        deliveryAddress: manualDeliveryAddr,
        deliveryNeighborhood: manualDeliveryNeighborhood,
        deliveryCity: manualDeliveryCity,
        deliveryCep: manualDeliveryCep,
        deliveryLat: finalDeliveryLat,
        deliveryLng: finalDeliveryLng,
        clientAddress: linkedClient?.address || '',
        clientNeighborhood: linkedClient?.neighborhood || '',
        clientCity: linkedClient?.city || 'Curitiba',
        clientLat: linkedClient?.lat ?? null,
        clientLng: linkedClient?.lng ?? null,
        hasReturn,
        isFull,
      });
      if (clientTablePricing.zoneName) manualZoneName = clientTablePricing.zoneName;
      finalBaseAmount = clientTablePricing.baseAmount;
      finalReturnAmount = clientTablePricing.returnAmount;
      finalFullAmount = clientTablePricing.fullAmount;
      finalFullPercent = clientTablePricing.fullPercent;
      finalTotalAmount = clientTablePricing.totalAmount;

      if (selectedCourier) {
        const split = normalizeCourierSplit(
          selectedCourier.courier_percent,
          selectedCourier.admin_percent
        );
        const computed = computeSplitAmounts(finalTotalAmount, split.courierPercent);
        courierPercent = computed.courierPercent;
        adminPercent = computed.adminPercent;
        courierAmount = computed.courierAmount;
        adminAmount = computed.adminAmount;
      } else if (recordOnly) {
        courierPercent = 0;
        adminPercent = 100;
        courierAmount = 0;
        adminAmount = Number(finalTotalAmount.toFixed(2));
      } else {
        courierAmount = Number((finalTotalAmount * 0.75).toFixed(2));
        adminAmount = Number((finalTotalAmount - courierAmount).toFixed(2));
      }
    }

    const buildInsertValues = (code: string) => ({
      order_code: code,
      client_id: linkedClient?.id ?? null,
      client_name: clientName,
      client_reg_number:
        linkedClient?.registration_number ?? String(b.client_reg_number || '').trim().toUpperCase(),
      zone_name: manualZoneName,
      is_manual: 1,
      courier_id: selectedCourier?.id ?? null,
      courier_name: selectedCourier?.full_name ?? null,
      assignment_type: selectedCourier ? 'manual' : null,
      assigned_at: selectedCourier ? nowIso : null,
      accepted_at: recordOnly && selectedCourier ? nowIso : null,
      delivered_at: recordOnly ? nowIso : null,
      pickup_address: String(b.pickup_address),
      pickup_neighborhood: manualPickupNeighborhood,
      pickup_city: manualPickupCity,
      pickup_cep: manualPickupCep,
      pickup_lat: finalPickupLat,
      pickup_lng: finalPickupLng,
      delivery_address: String(b.delivery_address),
      delivery_neighborhood: manualDeliveryNeighborhood,
      delivery_city: manualDeliveryCity,
      delivery_cep: manualDeliveryCep,
      delivery_lat: finalDeliveryLat,
      delivery_lng: finalDeliveryLng,
      has_return: hasReturn ? 1 : 0,
      is_full: isFull ? 1 : 0,
      full_extra_percent: finalFullPercent,
      notes: String(b.notes || ''),
      courier_instructions: courierInstructions,
      created_by_name: req.user!.full_name,
      base_amount: finalBaseAmount,
      return_amount: finalReturnAmount,
      full_amount: finalFullAmount,
      total_amount: finalTotalAmount,
      courier_percent: courierPercent,
      admin_percent: adminPercent,
      courier_amount: courierAmount,
      admin_amount: adminAmount,
      payment_method: paymentMethod,
      status: recordOnly ? 'delivered' : 'waiting',
      is_scheduled: isScheduled ? 1 : 0,
      scheduled_for: scheduledForIso,
      schedule_opened: recordOnly ? 1 : isScheduled ? 0 : 1,
      last_alert_at: recordOnly ? null : nowIso,
      created_at: nowIso,
      updated_at: nowIso,
    });

    let inserted: any;
    try {
      [inserted] = await db.insert(orders).values(buildInsertValues(orderCode)).returning();
    } catch (insertErr: any) {
      const pgCode = String(insertErr?.code || insertErr?.cause?.code || '');
      if (pgCode === '23505') {
        await syncPostgresSequences().catch(() => {});
        const retryCode = await generateNextOrderCode();
        [inserted] = await db.insert(orders).values(buildInsertValues(retryCode)).returning();
      } else {
        throw insertErr;
      }
    }

    const manualExtraStops = sanitizeExtraStops(b.extra_stops);
    if ((excludedCourierIds.length > 0 || manualExtraStops.length > 0) && inserted?.id) {
      await saveOrderDispatch(Number(inserted.id), {
        ...(excludedCourierIds.length > 0 ? { excluded_courier_ids: excludedCourierIds } : {}),
        ...(manualExtraStops.length > 0 ? { extra_stops: manualExtraStops } : {}),
      }).catch((dispatchErr) => {
        console.error('[ManualOrder] Failed to save excluded_courier_ids:', dispatchErr);
      });
    }

    if (selectedCourier?.id) {
      invalidateCourierActiveOrdersCache(selectedCourier.id);
    }
    let created = await hydrateOrder(inserted);

    if (recordOnly) {
      await recordOrderHistory({
        orderId: created.id,
        orderCode: created.order_code,
        eventType: 'delivered',
        actorId: req.user!.id,
        actorName: req.user!.full_name,
        actorRole: 'admin',
        details: `Registro manual guardado no sistema (controle fora do app) · ${clientName}${
          selectedCourier
            ? ` · Motoboy: ${selectedCourier.full_name} (${courierPercent}% = R$ ${courierAmount.toFixed(2)})`
            : ''
        } · ${created.pickup_neighborhood || created.pickup_address} → ${
          created.delivery_neighborhood || created.delivery_address
        } (R$ ${totalAmount.toFixed(2)})`,
        createdAt: nowIso,
      });

      broadcastSse('orders_refresh', {});
      res.status(201).json({ order: created });
      return;
    }

    if (!isScheduled && !selectedCourier) {
      try {
        created = await offerOrderToLowestAccumulatedCourier(created);
      } catch (offerErr) {
        console.error('[ManualOrder] Auto-offer fallback (order stays waiting):', offerErr);
      }
    }

    try {
      await recordOrderHistory({
        orderId: created.id,
        orderCode: created.order_code,
        eventType: isScheduled ? 'scheduled' : 'created',
        actorId: req.user!.id,
        actorName: req.user!.full_name,
        actorRole: 'admin',
        details: isScheduled
          ? `Corrida manual agendada para ${new Date(scheduledForIso!).toLocaleString('pt-BR')} · ${clientName}${
              selectedCourier ? ` · Motoboy: ${selectedCourier.full_name}` : ''
            } (R$ ${totalAmount.toFixed(2)})`
          : `Corrida manual criada pela Central · ${clientName}${
              selectedCourier ? ` · Designada para ${selectedCourier.full_name}` : ''
            }: ${created.pickup_neighborhood} → ${created.delivery_neighborhood} (R$ ${totalAmount.toFixed(2)})`,
        createdAt: nowIso,
      });
    } catch (histErr) {
      console.error('[ManualOrder] History record warning:', histErr);
    }

    const [adminTargets, courierTargets] = await Promise.all([
      getAdminPushTargetIds(),
      selectedCourier ? Promise.resolve([selectedCourier.id]) : getEligibleCourierPushTargetIds(created),
    ]);

    if (!isScheduled) {
      const trackedManualCouriers = await appendNotifiedCouriers(
        created.id,
        created.courier_id ? [...courierTargets, created.courier_id] : courierTargets
      );
      if (trackedManualCouriers.length > 0) {
        created = { ...created, notified_couriers: trackedManualCouriers };
      }
    }

    const otherAdminTargets = adminTargets.filter((id) => id !== req.user!.id);
    const canReceiveManualSse = (c: { role: string; userId: number }) =>
      c.role === 'admin' ||
      (c.role === 'courier' &&
        !excludedCourierIds.includes(c.userId) &&
        courierTargets.includes(c.userId));

    if (isScheduled) {
      broadcastSse('order_scheduled', { order: created }, canReceiveManualSse);
      if (linkedClient?.id) {
        broadcastSse('order_updated', { order: created }, (c) => c.userId === linkedClient.id);
      }
      const schedLabel = scheduledForIso ? new Date(scheduledForIso).toLocaleString('pt-BR') : '';
      await sendPushToUsers(
        [...otherAdminTargets, ...courierTargets],
        buildRidePushPayload(created, {
          title: '🚨 SIRENE CORRIDA AGENDADA — Super Express!',
          prefix: `Agendada (${schedLabel}) ·`,
          soundMode: 'loud',
          targetRole: 'staff',
          eventType: 'order_scheduled',
        })
      ).catch(() => {});
    } else if (selectedCourier) {
      broadcastSse(
        'order_assigned',
        { order: created, targetCourierId: selectedCourier.id },
        canReceiveManualSse
      );
      if (linkedClient?.id) {
        broadcastSse('order_updated', { order: created }, (c) => c.userId === linkedClient.id);
      }
      await sendPushToUsers(
        [selectedCourier.id],
        buildRidePushPayload(created, {
          prefix: 'Corrida atribuída para você!',
          soundMode: 'loud',
          targetRole: 'courier',
          eventType: 'order_assigned',
        })
      ).catch(() => {});
      if (otherAdminTargets.length > 0) {
        await sendPushToUsers(
          otherAdminTargets,
          buildRidePushPayload(created, {
            soundMode: 'loud',
            targetRole: 'staff',
            eventType: 'order_created',
          })
        ).catch(() => {});
      }
    } else {
      broadcastSse('order_created', { order: created }, canReceiveManualSse);
      if (linkedClient?.id) {
        broadcastSse('order_updated', { order: created }, (c) => c.userId === linkedClient.id);
      }
      await sendPushToUsers(
        [...otherAdminTargets, ...courierTargets],
        buildRidePushPayload(created, {
          soundMode: 'loud',
          targetRole: 'staff',
          eventType: 'order_created',
        })
      ).catch(() => {});
    }
    if (!isScheduled && !recordOnly) {
      autoNotifyClientWhatsApp(created, 'created').catch(() => {});
      const initialWhatsappTargets = selectedCourier
        ? [selectedCourier.id]
        : courierTargets;
      if (initialWhatsappTargets.length > 0) {
        notifyCouriersWhatsAppForOrder({
          order: created,
          targetCourierIds: initialWhatsappTargets,
          reason: selectedCourier ? 'manual_designada' : 'nova_corrida_manual',
        }).catch(() => {});
      }
    }
    res.status(201).json({ order: created });
  })
);

// Central edits order value (only before Pago) and/or Informações para o motoboy
app.put(
  '/api/orders/:id',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }

    const b = req.body || {};
    const isLockedPaid = order.is_paid === 1 || order.pix_payment_status === 'paid';
    const nowIso = new Date().toISOString();

    const oldTotal = Number(Number(order.total_amount || 0).toFixed(2));
    const oldCourierAmount = Number(Number(order.courier_amount || 0).toFixed(2));
    const oldAdminAmount = Number(Number(order.admin_amount || 0).toFixed(2));

    let nextTotal = oldTotal;
    let nextBase = Number(order.base_amount || 0);
    let nextCourierAmount = oldCourierAmount;
    let nextAdminAmount = oldAdminAmount;
    let nextCourierPct = Number(order.courier_percent ?? 75);
    let nextAdminPct = Number(order.admin_percent ?? 25);

    const hasTotalInput = b.total_amount !== undefined && b.total_amount !== null && b.total_amount !== '';
    const parsedTotalInput = hasTotalInput ? Number(String(b.total_amount).replace(',', '.')) : NaN;
    const amountChanged = hasTotalInput && !Number.isNaN(parsedTotalInput) && Math.abs(parsedTotalInput - oldTotal) > 0.005;

    const hasCustomCourierInput =
      b.courier_amount !== undefined && b.courier_amount !== null && b.courier_amount !== '';
    const parsedCourierInput = hasCustomCourierInput
      ? Number(String(b.courier_amount).replace(',', '.'))
      : NaN;

    if (hasTotalInput && (Number.isNaN(parsedTotalInput) || parsedTotalInput < 0)) {
      res.status(400).json({ error: 'Informe um valor total válido (maior ou igual a zero).' });
      return;
    }

    if (amountChanged) {
      nextTotal = Number(parsedTotalInput.toFixed(2));
      nextBase = Math.max(
        0,
        Number((nextTotal - Number(order.return_amount || 0) - Number(order.full_amount || 0)).toFixed(2))
      );
      const split = order.courier_id
        ? await getCourierSplit(order.courier_id)
        : normalizeCourierSplit(order.courier_percent ?? 75, order.admin_percent ?? 25);
      const calc = computeSplitAmounts(nextTotal, split.courierPercent);
      nextCourierAmount = calc.courierAmount;
      nextAdminAmount = calc.adminAmount;
      nextCourierPct = calc.courierPercent;
      nextAdminPct = calc.adminPercent;
    }

    if (hasCustomCourierInput) {
      if (Number.isNaN(parsedCourierInput) || parsedCourierInput < 0 || parsedCourierInput > nextTotal) {
        res.status(400).json({
          error: 'O valor do motoboy deve estar entre R$ 0,00 e o valor total da corrida.',
        });
        return;
      }
      nextCourierAmount = Number(parsedCourierInput.toFixed(2));
      nextAdminAmount = Number((nextTotal - nextCourierAmount).toFixed(2));
      if (nextTotal > 0) {
        nextCourierPct = Number(((nextCourierAmount / nextTotal) * 100).toFixed(2));
        nextAdminPct = Number((100 - nextCourierPct).toFixed(2));
      }
    }

    const courierAmountChanged = Math.abs(nextCourierAmount - oldCourierAmount) > 0.005;
    const anyValueChanged = amountChanged || courierAmountChanged;
    const priceEditReason =
      typeof b.price_edit_reason === 'string' ? b.price_edit_reason.trim().slice(0, 200) : '';

    const nextInstructions =
      b.courier_instructions !== undefined
        ? String(b.courier_instructions || '').trim()
        : String(order.courier_instructions || '');
    const instructionsChanged =
      b.courier_instructions !== undefined && nextInstructions !== String(order.courier_instructions || '');

    const hasReceiverField = Object.prototype.hasOwnProperty.call(b, 'receiver_name');
    const nextReceiverName = hasReceiverField
      ? String(b.receiver_name || '').trim().slice(0, 120) || null
      : order.receiver_name ?? null;
    const receiverChanged =
      hasReceiverField && nextReceiverName !== (order.receiver_name ?? null);

    const hasCourierNameField =
      !order.courier_id && Object.prototype.hasOwnProperty.call(b, 'courier_name');
    const rawCourierName = hasCourierNameField
      ? String(b.courier_name || '').trim().slice(0, 100)
      : '';
    const nextCourierName = hasCourierNameField
      ? rawCourierName || 'Central (WhatsApp / Externo)'
      : order.courier_name ?? null;
    const courierNameChanged =
      hasCourierNameField && nextCourierName !== (order.courier_name ?? null);

    const hasPhotoField = Object.prototype.hasOwnProperty.call(b, 'delivery_photo_data');
    let nextDeliveryPhoto: string | null = order.delivery_photo_data ?? null;
    if (hasPhotoField) {
      if (b.delivery_photo_data === null || b.delivery_photo_data === '') {
        nextDeliveryPhoto = null;
      } else {
        const rawPhoto = String(b.delivery_photo_data).trim();
        if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(rawPhoto)) {
          res.status(400).json({ error: 'Formato de imagem inválido para a foto da entrega.' });
          return;
        }
        if (rawPhoto.length > 4 * 1024 * 1024) {
          res.status(400).json({ error: 'A foto da entrega excede o limite de tamanho permitido.' });
          return;
        }
        nextDeliveryPhoto = rawPhoto;
      }
    }
    const photoChanged =
      hasPhotoField && nextDeliveryPhoto !== (order.delivery_photo_data ?? null);

    const [updatedRow] = await db
      .update(orders)
      .set({
        courier_instructions: nextInstructions,
        base_amount: nextBase,
        total_amount: nextTotal,
        courier_amount: nextCourierAmount,
        admin_amount: nextAdminAmount,
        courier_percent: nextCourierPct,
        admin_percent: nextAdminPct,
        courier_name: nextCourierName,
        receiver_name: nextReceiverName,
        delivery_photo_data: nextDeliveryPhoto,
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    if (anyValueChanged || instructionsChanged || receiverChanged || photoChanged || courierNameChanged) {
      const parts: string[] = [];
      if (anyValueChanged) {
        parts.push(
          `Valor editado manualmente${isLockedPaid ? ' (corrida paga)' : ''}: Total R$ ${oldTotal.toFixed(2)} → R$ ${nextTotal.toFixed(2)} | Motoboy R$ ${oldCourierAmount.toFixed(2)} → R$ ${nextCourierAmount.toFixed(2)} (${nextCourierPct}%) | Central R$ ${oldAdminAmount.toFixed(2)} → R$ ${nextAdminAmount.toFixed(2)}`
        );
        if (priceEditReason) parts.push(`Motivo: ${priceEditReason}`);
      }
      if (courierNameChanged) {
        parts.push(`Motoboy designado: "${nextCourierName || 'Central (WhatsApp / Externo)'}"`);
      }
      if (instructionsChanged) parts.push(`Info motoboy: "${nextInstructions || '(vazio)'}"`);
      if (receiverChanged) {
        parts.push(`Recebido por: "${nextReceiverName || '(vazio)'}"`);
      }
      if (photoChanged) {
        parts.push(nextDeliveryPhoto ? 'Foto da entrega anexada' : 'Foto da entrega removida');
      }
      await recordOrderHistory({
        orderId,
        orderCode: order.order_code,
        eventType: 'updated',
        actorId: req.user!.id,
        actorName: req.user!.full_name,
        actorRole: 'admin',
        details: `${parts.join(' · ')} por ${req.user!.full_name}`,
        createdAt: nowIso,
      });
    }

    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ order: updated });
  })
);

// Central manually adjusts map pins (pickup & delivery coordinates) on any ride
app.put(
  '/api/orders/:id/coordinates',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }

    const b = req.body || {};
    const pickupLat = b.pickup_lat != null ? Number(b.pickup_lat) : order.pickup_lat;
    const pickupLng = b.pickup_lng != null ? Number(b.pickup_lng) : order.pickup_lng;
    const deliveryLat = b.delivery_lat != null ? Number(b.delivery_lat) : order.delivery_lat;
    const deliveryLng = b.delivery_lng != null ? Number(b.delivery_lng) : order.delivery_lng;

    if (
      (pickupLat != null && !Number.isFinite(pickupLat)) ||
      (pickupLng != null && !Number.isFinite(pickupLng)) ||
      (deliveryLat != null && !Number.isFinite(deliveryLat)) ||
      (deliveryLng != null && !Number.isFinite(deliveryLng))
    ) {
      res.status(400).json({ error: 'Coordenadas inválidas.' });
      return;
    }

    const nextPickupNeighborhood =
      b.pickup_neighborhood !== undefined
        ? String(b.pickup_neighborhood || '').trim()
        : order.pickup_neighborhood;
    const nextPickupCity =
      b.pickup_city !== undefined
        ? String(b.pickup_city || '').trim() || 'Curitiba'
        : order.pickup_city;
    const nextDeliveryNeighborhood =
      b.delivery_neighborhood !== undefined
        ? String(b.delivery_neighborhood || '').trim()
        : order.delivery_neighborhood;
    const nextDeliveryCity =
      b.delivery_city !== undefined
        ? String(b.delivery_city || '').trim() || 'Curitiba'
        : order.delivery_city;

    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(orders)
      .set({
        pickup_lat: pickupLat ?? order.pickup_lat,
        pickup_lng: pickupLng ?? order.pickup_lng,
        pickup_neighborhood: nextPickupNeighborhood,
        pickup_city: nextPickupCity,
        delivery_lat: deliveryLat ?? order.delivery_lat,
        delivery_lng: deliveryLng ?? order.delivery_lng,
        delivery_neighborhood: nextDeliveryNeighborhood,
        delivery_city: nextDeliveryCity,
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    if (b.save_pickup_override && order.pickup_address && pickupLat != null && pickupLng != null) {
      await saveStreetNeighborhoodOverride({
        street: order.pickup_address,
        neighborhood: nextPickupNeighborhood || 'Centro',
        city: nextPickupCity || 'Curitiba',
        cep: order.pickup_cep || '',
        lat: pickupLat,
        lng: pickupLng,
        userId: req.user!.id,
      }).catch(() => {});
    }

    if (b.save_delivery_override && order.delivery_address && deliveryLat != null && deliveryLng != null) {
      await saveStreetNeighborhoodOverride({
        street: order.delivery_address,
        neighborhood: nextDeliveryNeighborhood || 'Centro',
        city: nextDeliveryCity || 'Curitiba',
        cep: order.delivery_cep || '',
        lat: deliveryLat,
        lng: deliveryLng,
        userId: req.user!.id,
      }).catch(() => {});
    }

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'updated',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `Alfinete no mapa ajustado manualmente pela Central (${nextPickupNeighborhood || order.pickup_address} → ${nextDeliveryNeighborhood || order.delivery_address})`,
      createdAt: nowIso,
    }).catch(() => {});

    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ order: updated });
  })
);

// Ensure accurate geocoded coordinates BEFORE opening Waze / Google Maps (auto-fixes missing/generic Centro pins)
app.post(
  '/api/orders/:id/ensure-pin',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }

    const isAllowed =
      req.user!.role === 'admin' ||
      req.user!.role === 'courier' ||
      (req.user!.role === 'client' && order.client_id === req.user!.id);
    if (!isAllowed) {
      res.status(403).json({ error: 'Sem permissão.' });
      return;
    }

    const forceReverify = Boolean(req.body?.force);
    let nextPickupLat = order.pickup_lat;
    let nextPickupLng = order.pickup_lng;
    let nextDeliveryLat = order.delivery_lat;
    let nextDeliveryLng = order.delivery_lng;
    let changed = false;

    const pickupHasStreet = String(order.pickup_address || '').trim().length >= 3;
    const pickupWasApproxOrFake = isApproximateOrFakeCoord(
      nextPickupLat,
      nextPickupLng,
      order.pickup_neighborhood,
      pickupHasStreet
    );
    const needPickupFix = forceReverify || pickupWasApproxOrFake;

    if (needPickupFix && (order.pickup_address || order.pickup_neighborhood)) {
      const geoA = await resolveAddressCoordinates({
        address: order.pickup_address,
        neighborhood: order.pickup_neighborhood,
        city: order.pickup_city,
        cep: order.pickup_cep,
      });
      if (geoA.resolved && geoA.lat != null && geoA.lng != null) {
        if (nextPickupLat !== geoA.lat || nextPickupLng !== geoA.lng) {
          nextPickupLat = geoA.lat;
          nextPickupLng = geoA.lng;
          changed = true;
        }
      } else if (pickupWasApproxOrFake && (nextPickupLat != null || nextPickupLng != null)) {
        // Clear legacy fake/centroid pin so GPS navigates using the real full address text
        nextPickupLat = null;
        nextPickupLng = null;
        changed = true;
      }
    }

    const deliveryHasStreet = String(order.delivery_address || '').trim().length >= 3;
    const deliveryWasApproxOrFake = isApproximateOrFakeCoord(
      nextDeliveryLat,
      nextDeliveryLng,
      order.delivery_neighborhood,
      deliveryHasStreet
    );
    const needDeliveryFix = forceReverify || deliveryWasApproxOrFake;

    if (needDeliveryFix && (order.delivery_address || order.delivery_neighborhood)) {
      const geoB = await resolveAddressCoordinates({
        address: order.delivery_address,
        neighborhood: order.delivery_neighborhood,
        city: order.delivery_city,
        cep: order.delivery_cep,
      });
      if (geoB.resolved && geoB.lat != null && geoB.lng != null) {
        if (nextDeliveryLat !== geoB.lat || nextDeliveryLng !== geoB.lng) {
          nextDeliveryLat = geoB.lat;
          nextDeliveryLng = geoB.lng;
          changed = true;
        }
      } else if (deliveryWasApproxOrFake && (nextDeliveryLat != null || nextDeliveryLng != null)) {
        nextDeliveryLat = null;
        nextDeliveryLng = null;
        changed = true;
      }
    }

    const pickupVerified = !isApproximateOrFakeCoord(
      nextPickupLat,
      nextPickupLng,
      order.pickup_neighborhood,
      pickupHasStreet
    );
    const deliveryVerified = !isApproximateOrFakeCoord(
      nextDeliveryLat,
      nextDeliveryLng,
      order.delivery_neighborhood,
      deliveryHasStreet
    );

    if (changed) {
      const [updatedRow] = await db
        .update(orders)
        .set({
          pickup_lat: nextPickupLat,
          pickup_lng: nextPickupLng,
          delivery_lat: nextDeliveryLat,
          delivery_lng: nextDeliveryLng,
          updated_at: new Date().toISOString(),
        })
        .where(eq(orders.id, orderId))
        .returning();
      const updated = await hydrateOrder(updatedRow);
      broadcastSse('order_updated', { order: updated });
      res.json({ order: updated, fixed: true, changed: true, pickupVerified, deliveryVerified });
      return;
    }

    const hydrated = await hydrateOrder(order);
    res.json({ order: hydrated, fixed: false, changed: false, pickupVerified, deliveryVerified });
  })
);

// Central marks order as Paid -> locks value + auto-unblocks client if balance cleared
app.post(
  '/api/orders/:id/mark-paid',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(orders)
      .set({ is_paid: 1, paid_at: nowIso, updated_at: nowIso })
      .where(eq(orders.id, orderId))
      .returning();

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'paid',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `Marcada como Paga por ${req.user!.full_name} (Valor travado: R$ ${Number(
        order.total_amount || 0
      ).toFixed(2)})`,
      createdAt: nowIso,
    });

    await maybeAutoUnblockClient(order.client_id);

    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ order: updated });
  })
);

// Toggle "Com Retorno"
app.post(
  '/api/orders/:id/toggle-return',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }

    if (order.is_paid === 1 || order.pix_payment_status === 'paid') {
      res.status(400).json({ error: 'Corrida já está Paga — o valor está travado e não pode ser alterado.' });
      return;
    }

    if (req.user!.role === 'client') {
      res.status(403).json({ error: 'Apenas a Central ou o motoboy da corrida podem marcar retorno.' });
      return;
    }

    if (req.user!.role === 'courier') {
      if (order.courier_id !== req.user!.id) {
        res.status(403).json({ error: 'Esta corrida não está atribuída a você.' });
        return;
      }
      if (!['accepted', 'collected', 'in_transit'].includes(order.status)) {
        res.status(400).json({ error: 'O botão Com Retorno só está disponível do início até finalizar a corrida.' });
        return;
      }
    }

    const settings = await getSettingsRow();
    const fixedReturnFee = Number(settings.fixed_return_fee ?? 7.0);
    const nextHasReturn = order.has_return === 1 ? 0 : 1;

    const base =
      Number(order.base_amount || 0) > 0
        ? Number(order.base_amount)
        : Math.max(
            0,
            Number(order.total_amount || 0) - Number(order.return_amount || 0) - Number(order.full_amount || 0)
          );

    const returnAmount = nextHasReturn === 1 ? Number(fixedReturnFee.toFixed(2)) : 0;
    const subtotal = base + returnAmount;
    const fullPct =
      order.is_full === 1 ? Number(order.full_extra_percent || settings.full_extra_percent || 30) : 0;
    const fullAmount = order.is_full === 1 ? Number(((subtotal * fullPct) / 100).toFixed(2)) : 0;
    const totalAmount = Number((subtotal + fullAmount).toFixed(2));
    const split = await getCourierSplit(order.courier_id);
    const { courierAmount, adminAmount, courierPercent, adminPercent } = computeSplitAmounts(
      totalAmount,
      split.courierPercent
    );
    const nowIso = new Date().toISOString();

    const [updatedRow] = await db
      .update(orders)
      .set({
        has_return: nextHasReturn,
        base_amount: base,
        return_amount: returnAmount,
        full_amount: fullAmount,
        total_amount: totalAmount,
        courier_amount: courierAmount,
        admin_amount: adminAmount,
        courier_percent: courierPercent,
        admin_percent: adminPercent,
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: nextHasReturn === 1 ? 'return_marked' : 'return_unmarked',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: req.user!.role,
      details:
        nextHasReturn === 1
          ? `Marcada com retorno (+R$ ${fixedReturnFee.toFixed(2)}) por ${req.user!.full_name}. Novo total: R$ ${totalAmount.toFixed(2)}`
          : `Retorno removido por ${req.user!.full_name}. Novo total: R$ ${totalAmount.toFixed(2)}`,
      createdAt: nowIso,
    });

    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    res.json({ order: updated });
  })
);

// Cancel order (with min neighborhood or R$16 fee if already accepted)
app.post(
  '/api/orders/:id/cancel',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }

    if (req.user!.role === 'client' && order.client_id !== req.user!.id) {
      res.status(403).json({ error: 'Você só pode cancelar suas próprias corridas.' });
      return;
    }
    if (req.user!.role === 'courier') {
      res.status(403).json({ error: 'Motoboy não cancela corridas; use Recusar ou contate a Central.' });
      return;
    }
    if (order.status === 'delivered' || order.status === 'cancelled') {
      res.status(400).json({ error: 'Esta corrida já foi finalizada ou cancelada.' });
      return;
    }
    if (req.user!.role === 'client' && order.status === 'in_transit') {
      res.status(400).json({
        error: 'Cancelamento bloqueado: o motoboy já saiu em rota de entrega.',
      });
      return;
    }

    let cancelFee = 0;
    if (order.status === 'accepted' || order.status === 'collected' || order.status === 'in_transit') {
      const settings = await getSettingsRow();
      let clientZoneId: number | null = null;
      if (order.client_id) {
        const cRows = await db
          .select({ assigned_zone_id: users.assigned_zone_id })
          .from(users)
          .where(eq(users.id, order.client_id))
          .limit(1);
        clientZoneId = cRows[0]?.assigned_zone_id ?? null;
      }
      const cancelEndpoint = await resolveRateForEndpoint({
        zoneId: clientZoneId,
        address: order.pickup_address || order.delivery_address || '',
        neighborhood: order.pickup_neighborhood || order.delivery_neighborhood || '',
        city: order.pickup_city || order.delivery_city || 'Curitiba',
        cep: order.pickup_cep || order.delivery_cep || '',
      });
      cancelFee = cancelEndpoint.rate
        ? Number(cancelEndpoint.rate.outbound_price)
        : Number(settings.default_cancel_fee || 16);
    }

    const cancelReason =
      order.status === 'waiting'
        ? ''
        : String(req.body?.reason || req.body?.cancel_reason || '').trim().slice(0, 300);
    if (
      req.user!.role === 'client' &&
      (order.status === 'accepted' || order.status === 'collected') &&
      !cancelReason
    ) {
      res.status(400).json({ error: 'Informe o motivo do cancelamento.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(orders)
      .set({
        status: 'cancelled',
        cancel_fee: cancelFee,
        cancel_reason: cancelReason || null,
        cancelled_at: nowIso,
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    const reasonSuffix = cancelReason ? ` — Motivo: ${cancelReason}` : '';
    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'cancelled',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: req.user!.role,
      details:
        cancelFee > 0
          ? `Corrida cancelada por ${req.user!.full_name} com taxa de R$ ${cancelFee.toFixed(2)}${reasonSuffix}`
          : `Corrida cancelada por ${req.user!.full_name}${reasonSuffix}`,
      createdAt: nowIso,
    });

    invalidateCourierActiveOrdersCache(updatedRow.courier_id ?? order.courier_id);
    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });

    // Immediately silence any ringing native Android alert on notified/assigned couriers
    const stopTargetIds = Array.from(
      new Set([
        ...(updated.courier_id ? [updated.courier_id] : []),
        ...(updated.notified_couriers || []).map((n) => n.courier_id),
      ])
    ).filter((id) => Number.isInteger(id) && id > 0);
    if (stopTargetIds.length > 0) {
      sendPushToUsers(stopTargetIds, {
        title: `Corrida ${updated.order_code} cancelada`,
        body: 'Alerta encerrado pela Central.',
        orderId: updated.id,
        urgent: false,
        soundMode: 'soft',
        persistent: false,
        targetRole: 'courier',
        eventType: 'order_alert_stop',
        nativeOnly: true,
      }).catch(() => {});
    }

    autoNotifyClientWhatsApp(updated, 'cancelled').catch(() => {});

    res.json({ order: updated });
  })
);

// Courier marks a waiting order as viewed (for visual confirmation in Central)
app.post(
  '/api/orders/:id/view',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const courier = req.user!;
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }

    const dispatchMeta = await getOrderDispatch(orderId);
    const viewed = [...dispatchMeta.viewed_by_couriers];

    if (!viewed.some((v) => Number(v.courier_id) === courier.id)) {
      const nowIso = new Date().toISOString();
      viewed.push({
        courier_id: courier.id,
        courier_name: courier.full_name,
        viewed_at: nowIso,
      });
      await saveOrderDispatch(orderId, { viewed_by_couriers: viewed });
      const hydrated = await hydrateOrder(order);
      broadcastSse('order_updated', { order: hydrated }, (c) => c.role === 'admin');
    }

    sendPushToUsers([courier.id], {
      title: `Corrida ${order.order_code} visualizada`,
      body: 'Alerta sonoro silenciado após visualização.',
      orderId,
      urgent: false,
      soundMode: 'soft',
      persistent: false,
      targetRole: 'courier',
      eventType: 'order_alert_stop',
      nativeOnly: true,
    }).catch(() => {});

    res.json({ ok: true });
  })
);

// Soft-delete order
app.delete(
  '/api/orders/:id',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }
    const preDispatch = await getOrderDispatch(orderId);
    const nowIso = new Date().toISOString();
    await db
      .update(orders)
      .set({ is_deleted: 1, deleted_at: nowIso, updated_at: nowIso })
      .where(eq(orders.id, orderId));

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'deleted',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `Movida para a Lixeira pela Central · ${order.client_name}: ${order.pickup_neighborhood || order.pickup_address} → ${order.delivery_neighborhood || order.delivery_address} (R$ ${Number(order.total_amount || 0).toFixed(2)})`,
      createdAt: nowIso,
    });

    invalidateCourierActiveOrdersCache(order.courier_id);
    broadcastSse('order_deleted', { orderId });

    const stopTargetIds = Array.from(
      new Set([
        ...(order.courier_id ? [order.courier_id] : []),
        ...(preDispatch.notified_couriers || []).map((n) => n.courier_id),
      ])
    ).filter((id) => Number.isInteger(id) && id > 0);
    if (stopTargetIds.length > 0) {
      sendPushToUsers(stopTargetIds, {
        title: `Corrida ${order.order_code} excluída`,
        body: 'Alerta encerrado pela Central.',
        orderId,
        urgent: false,
        soundMode: 'soft',
        persistent: false,
        targetRole: 'courier',
        eventType: 'order_alert_stop',
        nativeOnly: true,
      }).catch(() => {});
    }

    res.json({ ok: true });
  })
);

// Restore order from Trash (CENTRAL ONLY)
app.post(
  '/api/orders/:id/restore',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 1)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada na Lixeira.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const [restoredRow] = await db
      .update(orders)
      .set({ is_deleted: 0, deleted_at: null, updated_at: nowIso })
      .where(eq(orders.id, orderId))
      .returning();

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'restored',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `Restaurada da Lixeira pela Central · ${order.client_name}: ${order.pickup_neighborhood || order.pickup_address} → ${order.delivery_neighborhood || order.delivery_address} (R$ ${Number(order.total_amount || 0).toFixed(2)})`,
      createdAt: nowIso,
    });

    invalidateCourierActiveOrdersCache(restoredRow.courier_id);
    const restored = await hydrateOrder(restoredRow, { id: req.user!.id, role: 'admin' });
    broadcastSse('order_updated', { order: restored });
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ order: restored });
  })
);

// Permanently delete order from Trash (CENTRAL ONLY)
app.delete(
  '/api/orders/:id/permanent',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select({ id: orders.id, order_code: orders.order_code })
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 1)))
      .limit(1);
    if (rows.length === 0) {
      res.status(404).json({ error: 'Corrida não encontrada na Lixeira.' });
      return;
    }
    await permanentlyDeleteOrdersByIds([orderId]);
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ ok: true });
  })
);

// Courier accepts order
app.post(
  '/api/orders/:id/accept',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const courier = req.user!;
    if (courier.is_online !== 1) {
      res.status(400).json({ error: 'Fique Online antes de aceitar corridas.' });
      return;
    }

    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order || order.status !== 'waiting') {
      res.status(409).json({ error: 'Esta corrida não está mais disponível.' });
      return;
    }
    if (order.is_scheduled === 1 && order.schedule_opened !== 1) {
      res.status(409).json({ error: 'Esta corrida agendada ainda não abriu para aceite.' });
      return;
    }

    if (await courierHasActiveFullOrder(courier.id)) {
      res.status(400).json({
        error: 'Você está em uma corrida FULL exclusiva. Finalize-a antes de aceitar outra.',
      });
      return;
    }

    if (order.is_full === 1 && (await courierHasAnyActiveOrder(courier.id))) {
      res.status(400).json({
        error: 'Finalize suas corridas atuais antes de aceitar uma corrida FULL.',
      });
      return;
    }

    if (order.courier_id && order.courier_id !== courier.id) {
      res.status(409).json({ error: 'Esta corrida está designada para outro motoboy.' });
      return;
    }

    const acceptDispatchMeta = await getOrderDispatch(orderId);
    if (acceptDispatchMeta.excluded_courier_ids.includes(courier.id)) {
      res.status(403).json({ error: 'Esta corrida não está disponível para o seu perfil.' });
      return;
    }
    if (
      !order.courier_id &&
      acceptDispatchMeta.notified_couriers.length > 0 &&
      !acceptDispatchMeta.notified_couriers.some((n) => Number(n.courier_id) === courier.id)
    ) {
      res.status(409).json({ error: 'Esta corrida está na janela de chamada do motoboy mais próximo.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const assignType =
      order.assignment_type && order.assignment_type !== 'open'
        ? order.assignment_type
        : 'self';
    const split = await getCourierSplit(courier.id);
    const { courierAmount, adminAmount, courierPercent, adminPercent } = computeSplitAmounts(
      Number(order.total_amount || 0),
      split.courierPercent
    );

    const updatedRows = await db
      .update(orders)
      .set({
        status: 'accepted',
        courier_id: courier.id,
        courier_name: courier.full_name,
        assignment_type: assignType,
        courier_percent: courierPercent,
        admin_percent: adminPercent,
        courier_amount: courierAmount,
        admin_amount: adminAmount,
        accepted_at: nowIso,
        updated_at: nowIso,
      })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'waiting')))
      .returning();

    if (updatedRows.length === 0) {
      res.status(409).json({ error: 'Outro motoboy aceitou esta corrida.' });
      return;
    }

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'accepted',
      actorId: courier.id,
      actorName: courier.full_name,
      actorRole: 'courier',
      details: `Corrida aceita por ${courier.full_name}${courier.plate ? ` (Placa ${courier.plate})` : ''}`,
      createdAt: nowIso,
    });

    invalidateCourierActiveOrdersCache(courier.id);
    const updated = await hydrateOrder(updatedRows[0]);
    broadcastSse('order_updated', { order: updated });

    const stopAcceptTargetIds = Array.from(
      new Set([
        courier.id,
        ...(order.courier_id ? [order.courier_id] : []),
        ...(acceptDispatchMeta.notified_couriers || []).map((n) => n.courier_id),
      ])
    ).filter((id) => Number.isInteger(id) && id > 0);
    if (stopAcceptTargetIds.length > 0) {
      sendPushToUsers(stopAcceptTargetIds, {
        title: `Corrida ${updated.order_code} aceita`,
        body: `Alerta encerrado — corrida aceita por ${courier.full_name}.`,
        orderId: updated.id,
        urgent: false,
        soundMode: 'soft',
        persistent: false,
        targetRole: 'courier',
        eventType: 'order_alert_stop',
        nativeOnly: true,
      }).catch(() => {});
    }

    if (order.client_id) {
      await sendPushToUsers([order.client_id], {
        title: `Motoboy aceitou a corrida ${order.order_code}!`,
        body: `${courier.full_name} aceitou seu pedido e está indo para a coleta.`,
        orderId: updated.id,
        urgent: true,
        soundMode: 'soft',
        targetRole: 'client',
        eventType: 'order_accepted',
        tag: `order-${updated.id}-accepted`,
      }).catch(() => {});
    }
    autoNotifyClientWhatsApp(updated, 'accepted').catch(() => {});
    res.json({ order: updated });
  })
);

// Central manually accepts a waiting order (e.g., to dispatch via WhatsApp to an external courier without the app)
app.post(
  '/api/orders/:id/admin-accept',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }
    if (order.status !== 'waiting') {
      res.status(409).json({ error: 'Esta corrida não está mais aguardando aceite.' });
      return;
    }

    const preDispatch = await getOrderDispatch(orderId);
    const nowIso = new Date().toISOString();
    const customLabel = String(req.body?.courier_name || '').trim().slice(0, 100);
    const acceptedLabel = customLabel || 'Central (WhatsApp / Externo)';

    const updatedRows = await db
      .update(orders)
      .set({
        status: 'accepted',
        courier_id: null,
        courier_name: acceptedLabel,
        assignment_type: 'manual',
        assigned_at: nowIso,
        accepted_at: nowIso,
        schedule_opened: 1,
        updated_at: nowIso,
      })
      .where(and(eq(orders.id, orderId), eq(orders.status, 'waiting')))
      .returning();

    if (updatedRows.length === 0) {
      res.status(409).json({ error: 'Esta corrida já foi aceita por outro motoboy.' });
      return;
    }

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'accepted',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `Corrida aceita pela Central (${req.user!.full_name}) para envio externo / WhatsApp`,
      createdAt: nowIso,
    });

    const updated = await hydrateOrder(updatedRows[0]);
    broadcastSse('order_updated', { order: updated });

    const stopTargetIds = Array.from(
      new Set([
        ...(order.courier_id ? [order.courier_id] : []),
        ...(preDispatch.notified_couriers || []).map((n) => n.courier_id),
      ])
    ).filter((id) => Number.isInteger(id) && id > 0);
    if (stopTargetIds.length > 0) {
      sendPushToUsers(stopTargetIds, {
        title: `Corrida ${updated.order_code} aceita pela Central`,
        body: 'Alerta encerrado — corrida assumida pela Central.',
        orderId: updated.id,
        urgent: false,
        soundMode: 'soft',
        persistent: false,
        targetRole: 'courier',
        eventType: 'order_alert_stop',
        nativeOnly: true,
      }).catch(() => {});
    }

    if (order.client_id) {
      sendPushToUsers([order.client_id], {
        title: `Corrida ${updated.order_code} aceita!`,
        body: 'A Central aceitou seu pedido e já está providenciando a coleta.',
        orderId: updated.id,
        urgent: true,
        soundMode: 'soft',
        targetRole: 'client',
        eventType: 'order_accepted',
        tag: `order-${updated.id}-accepted`,
      }).catch(() => {});
    }

    autoNotifyClientWhatsApp(updated, 'accepted').catch(() => {});

    res.json({ order: updated });
  })
);

// Courier declines order (with optional refusal reason)
app.post(
  '/api/orders/:id/reject',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }

    const reasonText = String(req.body?.reason || '').trim().slice(0, 200);
    const hydrated = await hydrateOrder(order);
    if (!hydrated.rejected_by_couriers.includes(req.user!.id)) {
      hydrated.rejected_by_couriers.push(req.user!.id);
    }
    const existingReasons = Array.isArray(hydrated.rejection_reasons)
      ? [...hydrated.rejection_reasons]
      : [];
    const nowIso = new Date().toISOString();
    if (reasonText) {
      existingReasons.push({
        courier_id: req.user!.id,
        courier_name: req.user!.full_name,
        reason: reasonText,
        created_at: nowIso,
      });
    }

    const wasAssignedToMe = order.courier_id === req.user!.id && order.status === 'waiting';
    const defaultAmounts = computeSplitAmounts(Number(order.total_amount || 0), 75);

    const updateSet: Record<string, any> = {
      rejected_by_couriers: JSON.stringify(hydrated.rejected_by_couriers),
      rejection_reasons: JSON.stringify(existingReasons),
      updated_at: nowIso,
    };
    if (wasAssignedToMe) {
      updateSet.courier_id = null;
      updateSet.courier_name = null;
      updateSet.assignment_type = null;
      updateSet.assigned_at = null;
      updateSet.courier_percent = defaultAmounts.courierPercent;
      updateSet.admin_percent = defaultAmounts.adminPercent;
      updateSet.courier_amount = defaultAmounts.courierAmount;
      updateSet.admin_amount = defaultAmounts.adminAmount;
    }

    const [updatedRow] = await db
      .update(orders)
      .set(updateSet)
      .where(eq(orders.id, orderId))
      .returning();

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'rejected',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'courier',
      details: reasonText
        ? `Motoboy ${req.user!.full_name} recusou a corrida — Motivo: ${reasonText}`
        : `Motoboy ${req.user!.full_name} recusou a corrida`,
      createdAt: nowIso,
    });

    let updated = await hydrateOrder(updatedRow);

    if (
      order.status === 'waiting' &&
      (wasAssignedToMe || order.assignment_type === 'auto' || order.assignment_type === 'open' || !order.courier_id)
    ) {
      if (wasAssignedToMe || order.assignment_type === 'auto' || !order.assignment_type) {
        const [reopenedRow] = await db
          .update(orders)
          .set({
            status: 'waiting',
            courier_id: null,
            courier_name: null,
            assignment_type: 'open',
            assigned_at: null,
            courier_percent: defaultAmounts.courierPercent,
            admin_percent: defaultAmounts.adminPercent,
            courier_amount: defaultAmounts.courierAmount,
            admin_amount: defaultAmounts.adminAmount,
            last_alert_at: nowIso,
            updated_at: nowIso,
          })
          .where(and(eq(orders.id, orderId), eq(orders.status, 'waiting')))
          .returning();

        if (reopenedRow) {
          updated = await hydrateOrder(reopenedRow);
        }
      }

      if (updated.status === 'waiting' && !updated.courier_id) {
        const existingActiveWaveIds = await getEligibleCourierPushTargetIds(updated);
        let newlyAddedCourierIds: number[] = [];

        // If nobody remains in the current wave (e.g. C1 just rejected), escalate immediately to the next closest courier
        if (existingActiveWaveIds.length === 0) {
          const { updatedOrder: escalatedOrder, addedCourier } = await addNextClosestCourierToWave(updated);
          updated = escalatedOrder;
          if (addedCourier) {
            newlyAddedCourierIds = [addedCourier.id];
            await db
              .update(orders)
              .set({ last_alert_at: nowIso, updated_at: nowIso })
              .where(eq(orders.id, orderId));
            broadcastSse(
              'order_created',
              { order: updated },
              (c) => c.role === 'courier' && newlyAddedCourierIds.includes(c.userId)
            );
            await sendPushToUsers(
              newlyAddedCourierIds,
              buildRidePushPayload(updated, {
                prefix: 'Corrida disponível!',
                soundMode: 'loud',
                targetRole: 'courier',
                eventType: 'order_created',
              })
            ).catch(() => {});
            notifyCouriersWhatsAppForOrder({
              order: updated,
              targetCourierIds: newlyAddedCourierIds,
              reason: 'recusa_proximo_fila',
            }).catch(() => {});
          }
        }

        broadcastSse(
          'order_updated',
          { order: updated },
          (c) => c.role !== 'courier' || !newlyAddedCourierIds.includes(c.userId)
        );
      } else {
        broadcastSse('order_updated', { order: updated });
      }
    } else {
      broadcastSse('order_updated', { order: updated });
    }

    sendPushToUsers([req.user!.id], {
      title: `Corrida ${updated.order_code} recusada`,
      body: 'Alerta encerrado neste dispositivo.',
      orderId: updated.id,
      urgent: false,
      soundMode: 'soft',
      persistent: false,
      targetRole: 'courier',
      eventType: 'order_alert_stop',
      nativeOnly: true,
    }).catch(() => {});

    res.json({ ok: true, order: updated });
  })
);

// Courier marks arrival at pickup or delivery ("Cheguei — Aguardando retirada/entrega")
app.post(
  '/api/orders/:id/arrive',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order || order.courier_id !== req.user!.id) {
      res.status(403).json({ error: 'Corrida não atribuída a você.' });
      return;
    }
    if (!['accepted', 'collected', 'in_transit'].includes(order.status)) {
      res.status(400).json({ error: 'Não é possível confirmar chegada neste status.' });
      return;
    }

    const isDeliveryArrival = order.status === 'in_transit';
    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(orders)
      .set({ arrived_at: order.arrived_at || nowIso, updated_at: nowIso })
      .where(eq(orders.id, orderId))
      .returning();

    if (!order.arrived_at) {
      await recordOrderHistory({
        orderId,
        orderCode: order.order_code,
        eventType: 'arrived',
        actorId: req.user!.id,
        actorName: req.user!.full_name,
        actorRole: 'courier',
        details: isDeliveryArrival
          ? `Motoboy ${req.user!.full_name} chegou no destino (${order.delivery_neighborhood || order.delivery_address}) — Aguardando entrega`
          : `Motoboy ${req.user!.full_name} chegou ao local de coleta (${order.pickup_neighborhood || order.pickup_address}) — Aguardando retirada`,
        createdAt: nowIso,
      });
    }

    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    autoNotifyClientWhatsApp(updated, 'arrived').catch(() => {});
    res.json({ order: updated });
  })
);

// Courier marks collected ("Coletado")
app.post(
  '/api/orders/:id/collect',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order || order.courier_id !== req.user!.id) {
      res.status(403).json({ error: 'Corrida não atribuída a você.' });
      return;
    }
    if (!['accepted', 'collected'].includes(order.status)) {
      res.status(400).json({ error: 'Não é possível marcar coleta neste status.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(orders)
      .set({ status: 'collected', collected_at: nowIso, updated_at: nowIso })
      .where(eq(orders.id, orderId))
      .returning();

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'collected',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'courier',
      details: `Pedido coletado por ${req.user!.full_name}`,
      createdAt: nowIso,
    });

    invalidateCourierActiveOrdersCache(req.user!.id);
    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    autoNotifyClientWhatsApp(updated, 'collected').catch(() => {});
    res.json({ order: updated });
  })
);

// Courier starts delivery route ("Em rota de entrega")
app.post(
  '/api/orders/:id/start',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order || order.courier_id !== req.user!.id) {
      res.status(403).json({ error: 'Corrida não atribuída a você.' });
      return;
    }
    if (!['accepted', 'collected', 'in_transit'].includes(order.status)) {
      res.status(400).json({ error: 'Não é possível iniciar rota neste status.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(orders)
      .set({
        status: 'in_transit',
        arrived_at: order.status === 'in_transit' ? order.arrived_at : null,
        collected_at: order.collected_at || nowIso,
        started_at: nowIso,
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'in_transit',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'courier',
      details: `${req.user!.full_name} em rota de entrega para ${order.delivery_neighborhood || order.delivery_address}`,
      createdAt: nowIso,
    });

    invalidateCourierActiveOrdersCache(req.user!.id);
    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    autoNotifyClientWhatsApp(updated, 'in_transit').catch(() => {});
    res.json({ order: updated });
  })
);

// Courier delivers order (requires receiver_name + delivery_photo_data)
app.post(
  '/api/orders/:id/deliver',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order || order.courier_id !== req.user!.id) {
      res.status(403).json({ error: 'Corrida não atribuída a você.' });
      return;
    }
    if (!['accepted', 'collected', 'in_transit'].includes(order.status)) {
      res.status(400).json({ error: 'Apenas corridas em andamento podem ser finalizadas.' });
      return;
    }
    const receiverName = String(req.body?.receiver_name || '').trim();
    const photoData = String(req.body?.delivery_photo_data || '').trim();

    const rawSignature = String(req.body?.delivery_signature_data || '').trim();
    const signatureData =
      rawSignature &&
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(rawSignature) &&
      rawSignature.length <= 450_000
        ? rawSignature
        : null;

    if (!receiverName || !photoData) {
      res.status(400).json({ error: 'Informe o nome de quem recebeu e envie a foto da entrega.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const split = await getCourierSplit(req.user!.id);
    const { courierAmount, adminAmount, courierPercent, adminPercent } = computeSplitAmounts(
      Number(order.total_amount || 0),
      split.courierPercent
    );

    const [updatedRow] = await db
      .update(orders)
      .set({
        status: 'delivered',
        receiver_name: receiverName,
        delivery_photo_data: photoData,
        courier_percent: courierPercent,
        admin_percent: adminPercent,
        courier_amount: courierAmount,
        admin_amount: adminAmount,
        delivered_at: nowIso,
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    if (signatureData) {
      await saveOrderDispatch(orderId, { delivery_signature_data: signatureData }).catch(() => {});
    }

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'delivered',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'courier',
      details: `Finalizada por ${req.user!.full_name} · Recebido por: ${receiverName}${signatureData ? ' (com assinatura digital)' : ''} (Total: R$ ${Number(order.total_amount || 0).toFixed(2)} · Motoboy ${courierPercent}%: R$ ${courierAmount.toFixed(2)} / Central ${adminPercent}%: R$ ${adminAmount.toFixed(2)})`,
      createdAt: nowIso,
    });

    invalidateCourierActiveOrdersCache(req.user!.id);
    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    autoNotifyClientWhatsApp(updated, 'delivered').catch(() => {});
    res.json({ order: updated });
  })
);

// Central manually marks any open order as delivered (Dar baixa manual / WhatsApp)
app.post(
  '/api/orders/:id/admin-deliver',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }
    if (order.status === 'delivered') {
      res.status(400).json({ error: 'Esta corrida já está marcada como Entregue.' });
      return;
    }
    if (order.status === 'cancelled') {
      res.status(400).json({ error: 'Não é possível dar baixa em uma corrida cancelada.' });
      return;
    }

    const b = req.body || {};
    const hasCourierField = Object.prototype.hasOwnProperty.call(b, 'courier_id');
    const rawCourierId = b.courier_id;
    let nextCourierId: number | null = order.courier_id ?? null;
    let nextCourierName: string | null = order.courier_name ?? null;
    let nextAssignmentType: string | null = order.assignment_type ?? null;
    let nextCourierPercent = Number(order.courier_percent ?? 75);
    let nextAdminPercent = Number(order.admin_percent ?? 25);
    let nextCourierAmount = Number(order.courier_amount ?? 0);
    let nextAdminAmount = Number(order.admin_amount ?? 0);

    if (hasCourierField) {
      if (rawCourierId === null || rawCourierId === '' || rawCourierId === 0) {
        nextCourierId = null;
        nextCourierName = null;
      } else {
        const parsedCourierId = Number(rawCourierId);
        if (!Number.isInteger(parsedCourierId) || parsedCourierId <= 0) {
          res.status(400).json({ error: 'Motoboy informado é inválido.' });
          return;
        }
        const cRows = await db
          .select()
          .from(users)
          .where(
            and(
              eq(users.id, parsedCourierId),
              eq(users.role, 'courier'),
              eq(users.is_deleted, 0)
            )
          )
          .limit(1);
        const selectedCourier = cRows[0];
        if (!selectedCourier) {
          res.status(404).json({ error: 'Motoboy não encontrado.' });
          return;
        }
        nextCourierId = selectedCourier.id;
        nextCourierName = selectedCourier.full_name;
        nextAssignmentType = order.assignment_type || 'manual';
        const split = await getCourierSplit(selectedCourier.id);
        const calc = computeSplitAmounts(Number(order.total_amount || 0), split.courierPercent);
        nextCourierPercent = calc.courierPercent;
        nextAdminPercent = calc.adminPercent;
        nextCourierAmount = calc.courierAmount;
        nextAdminAmount = calc.adminAmount;
      }
    } else if (nextCourierId) {
      const split = await getCourierSplit(nextCourierId);
      const calc = computeSplitAmounts(Number(order.total_amount || 0), split.courierPercent);
      nextCourierPercent = calc.courierPercent;
      nextAdminPercent = calc.adminPercent;
      nextCourierAmount = calc.courierAmount;
      nextAdminAmount = calc.adminAmount;
    }

    const nowIso = new Date().toISOString();
    const receiverName =
      String(b.receiver_name || '').trim().slice(0, 120) ||
      order.receiver_name ||
      'Baixa manual pela Central (WhatsApp)';
    const note = String(b.note || '').trim().slice(0, 200);

    let nextDeliveryPhoto: string | null = order.delivery_photo_data ?? null;
    if (Object.prototype.hasOwnProperty.call(b, 'delivery_photo_data')) {
      if (b.delivery_photo_data === null || b.delivery_photo_data === '') {
        nextDeliveryPhoto = null;
      } else {
        const rawPhoto = String(b.delivery_photo_data).trim();
        if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(rawPhoto)) {
          res.status(400).json({ error: 'Formato de imagem inválido para a foto da entrega.' });
          return;
        }
        if (rawPhoto.length > 4 * 1024 * 1024) {
          res.status(400).json({ error: 'A foto da entrega excede o limite de tamanho permitido.' });
          return;
        }
        nextDeliveryPhoto = rawPhoto;
      }
    }

    const [updatedRow] = await db
      .update(orders)
      .set({
        status: 'delivered',
        courier_id: nextCourierId,
        courier_name: nextCourierName,
        assignment_type: nextAssignmentType,
        courier_percent: nextCourierPercent,
        admin_percent: nextAdminPercent,
        courier_amount: nextCourierAmount,
        admin_amount: nextAdminAmount,
        receiver_name: receiverName,
        delivery_photo_data: nextDeliveryPhoto,
        accepted_at: order.accepted_at || (nextCourierId ? nowIso : null),
        collected_at: order.collected_at || nowIso,
        started_at: order.started_at || nowIso,
        delivered_at: nowIso,
        schedule_opened: 1,
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    const preDispatch = await getOrderDispatch(orderId);
    const noteSuffix = note ? ` · Obs.: ${note}` : '';
    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'delivered',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `✅ Entregue${noteSuffix}`,
      createdAt: nowIso,
    });

    invalidateCourierActiveOrdersCache(order.courier_id);
    invalidateCourierActiveOrdersCache(nextCourierId);
    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');

    const stopTargetIds = Array.from(
      new Set([
        ...(order.courier_id ? [order.courier_id] : []),
        ...(nextCourierId ? [nextCourierId] : []),
        ...(preDispatch.notified_couriers || []).map((n) => n.courier_id),
      ])
    ).filter((id) => Number.isInteger(id) && id > 0);
    if (stopTargetIds.length > 0) {
      sendPushToUsers(stopTargetIds, {
        title: `Corrida ${updated.order_code} finalizada`,
        body: 'Baixa manual realizada pela Central.',
        orderId: updated.id,
        urgent: false,
        soundMode: 'soft',
        persistent: false,
        targetRole: 'courier',
        eventType: 'order_alert_stop',
        nativeOnly: true,
      }).catch(() => {});
    }

    autoNotifyClientWhatsApp(updated, 'delivered').catch(() => {});

    res.json({ order: updated });
  })
);

// Toggle extra stop completed status (assigned courier or admin)
app.post(
  '/api/orders/:id/stops/:stopId/toggle',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const stopId = String(req.params.stopId || '').trim();
    if (!Number.isInteger(orderId) || orderId <= 0 || !stopId) {
      res.status(400).json({ error: 'Parada inválida.' });
      return;
    }
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }
    const isAdmin = req.user!.role === 'admin';
    const isAssignedCourier = req.user!.role === 'courier' && order.courier_id === req.user!.id;
    if (!isAdmin && !isAssignedCourier) {
      res.status(403).json({ error: 'Sem permissão para atualizar esta parada.' });
      return;
    }
    const meta = await getOrderDispatch(orderId);
    const idx = meta.extra_stops.findIndex((s) => s.id === stopId);
    if (idx === -1) {
      res.status(404).json({ error: 'Parada não encontrada nesta corrida.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const updatedStops = meta.extra_stops.map((s, i) =>
      i === idx ? { ...s, completed_at: s.completed_at ? null : nowIso } : s
    );
    await saveOrderDispatch(orderId, { extra_stops: updatedStops });
    const updated = await hydrateOrder(order);
    broadcastSse('order_updated', { order: updated });
    res.json({ order: updated });
  })
);

// Generate or retrieve public live tracking token for an order (admin or owning client)
app.post(
  '/api/orders/:id/tracking-link',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      res.status(400).json({ error: 'Corrida inválida.' });
      return;
    }
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }
    const isAdmin = req.user!.role === 'admin';
    const isOwnerClient = req.user!.role === 'client' && order.client_id === req.user!.id;
    if (!isAdmin && !isOwnerClient) {
      res.status(403).json({ error: 'Sem permissão para gerar link desta corrida.' });
      return;
    }
    const meta = await getOrderDispatch(orderId);
    let token = meta.tracking_token;
    if (!token) {
      token = crypto.randomBytes(12).toString('hex');
      await saveOrderDispatch(orderId, { tracking_token: token });
    }
    await setAppSecret(`${TRACK_TOKEN_KEY_PREFIX}${token}`, String(orderId));
    res.json({ token, order_code: order.order_code });
  })
);

// Public live tracking endpoint (no auth required, token-protected, minimal non-PII fields)
app.get(
  '/api/public/track/:token',
  wrap(async (req, res) => {
    const token = String(req.params.token || '').trim().toLowerCase();
    if (!/^[a-f0-9]{16,48}$/.test(token)) {
      res.status(404).json({ error: 'Link de rastreamento inválido.' });
      return;
    }
    const rawOrderId = await getAppSecret(`${TRACK_TOKEN_KEY_PREFIX}${token}`);
    const orderId = Number(rawOrderId);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      res.status(404).json({ error: 'Corrida não encontrada ou link expirado.' });
      return;
    }
    const [orderRows, st] = await Promise.all([
      db
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
        .limit(1),
      getSettingsRow(),
    ]);
    const order = orderRows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }
    const meta = await getOrderDispatch(orderId);
    if (meta.tracking_token !== token) {
      res.status(404).json({ error: 'Link de rastreamento inválido.' });
      return;
    }
    let courierInfo: {
      first_name: string;
      plate: string;
      vehicle_model: string;
      lat: number | null;
      lng: number | null;
    } | null = null;
    if (order.courier_id) {
      const cRows = await db
        .select({
          full_name: users.full_name,
          plate: users.plate,
          vehicle_model: users.vehicle_model,
          lat: users.lat,
          lng: users.lng,
        })
        .from(users)
        .where(eq(users.id, order.courier_id))
        .limit(1);
      if (cRows[0]) {
        const isActiveStatus = ['accepted', 'collected', 'in_transit'].includes(order.status);
        courierInfo = {
          first_name: (cRows[0].full_name || 'Motoboy').split(' ')[0],
          plate: cRows[0].plate || '',
          vehicle_model: cRows[0].vehicle_model || '',
          lat: isActiveStatus ? cRows[0].lat : null,
          lng: isActiveStatus ? cRows[0].lng : null,
        };
      }
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      company_name: st?.company_name || 'Super Express',
      company_phone: st?.company_phone || '',
      order_code: order.order_code,
      status: order.status,
      has_return: order.has_return === 1,
      is_full: order.is_full === 1,
      pickup_neighborhood: order.pickup_neighborhood || '',
      pickup_city: order.pickup_city || 'Curitiba',
      pickup_lat: order.pickup_lat,
      pickup_lng: order.pickup_lng,
      delivery_neighborhood: order.delivery_neighborhood || '',
      delivery_city: order.delivery_city || 'Curitiba',
      delivery_lat: order.delivery_lat,
      delivery_lng: order.delivery_lng,
      extra_stops: (meta.extra_stops || []).map((s) => ({
        id: s.id,
        type: s.type,
        neighborhood: s.neighborhood || '',
        city: s.city || 'Curitiba',
        completed_at: s.completed_at || null,
      })),
      courier: courierInfo,
      receiver_name: order.status === 'delivered' ? order.receiver_name : null,
      created_at: order.created_at,
      accepted_at: order.accepted_at,
      arrived_at: order.arrived_at,
      collected_at: order.collected_at,
      started_at: order.started_at,
      delivered_at: order.delivered_at,
      cancelled_at: order.cancelled_at,
    });
  })
);

// Public live tracking SSE stream for real-time courier location & status updates
app.get(
  '/api/public/track/:token/events',
  wrap(async (req, res) => {
    const token = String(req.params.token || '').trim().toLowerCase();
    if (!/^[a-f0-9]{16,48}$/.test(token)) {
      res.status(404).json({ error: 'Link de rastreamento inválido.' });
      return;
    }
    const rawOrderId = await getAppSecret(`${TRACK_TOKEN_KEY_PREFIX}${token}`);
    const orderId = Number(rawOrderId);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      res.status(404).json({ error: 'Corrida não encontrada ou link expirado.' });
      return;
    }
    const [orderRows, meta] = await Promise.all([
      db
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
        .limit(1),
      getOrderDispatch(orderId),
    ]);
    if (!orderRows[0] || meta.tracking_token !== token) {
      res.status(404).json({ error: 'Link de rastreamento inválido.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    req.socket?.setNoDelay?.(true);
    res.flushHeaders?.();

    const id = publicTrackSseSeq++;
    publicTrackSseClients.set(id, { id, orderId, res });
    res.write(`event: connected\ndata: ${JSON.stringify({ orderId })}\n\n`);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        publicTrackSseClients.delete(id);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      publicTrackSseClients.delete(id);
    });
  })
);

// Courier Payouts / Settlement (Admin only, stored safely in app_secrets)
async function loadCourierPayouts(): Promise<any[]> {
  try {
    const raw = await getAppSecret(COURIER_PAYOUTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

app.get(
  '/api/courier-payouts',
  requireAuth,
  requireRole('admin'),
  wrap(async (_req, res) => {
    const payouts = await loadCourierPayouts();
    res.json({ payouts });
  })
);

app.post(
  '/api/courier-payouts',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const b = req.body || {};
    const courierId = Number(b.courier_id);
    if (!Number.isInteger(courierId) || courierId <= 0) {
      res.status(400).json({ error: 'Motoboy inválido.' });
      return;
    }
    const cRows = await db
      .select({
        id: users.id,
        full_name: users.full_name,
        registration_number: users.registration_number,
      })
      .from(users)
      .where(and(eq(users.id, courierId), eq(users.role, 'courier')))
      .limit(1);
    const courier = cRows[0];
    if (!courier) {
      res.status(404).json({ error: 'Motoboy não encontrado.' });
      return;
    }
    const gross = Number(b.gross_amount || 0);
    const commission = Number(b.commission_amount || 0);
    const tips = Number(b.tips_amount || 0);
    const deductions = Math.max(0, Number(b.deductions_amount || 0));
    const ridesCount = Math.max(0, Math.round(Number(b.rides_count || 0)));
    const net = Number(Math.max(0, commission + tips - deductions).toFixed(2));
    const entry = {
      id: `pay_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      courier_id: courier.id,
      courier_name: courier.full_name,
      courier_reg_number: courier.registration_number,
      period_start: String(b.period_start || '').slice(0, 20),
      period_end: String(b.period_end || '').slice(0, 20),
      rides_count: ridesCount,
      gross_amount: Number(gross.toFixed(2)),
      commission_amount: Number(commission.toFixed(2)),
      tips_amount: Number(tips.toFixed(2)),
      deductions_amount: Number(deductions.toFixed(2)),
      net_amount: net,
      method: String(b.method || 'pix').slice(0, 30),
      note: String(b.note || '').trim().slice(0, 300),
      paid_at: new Date().toISOString(),
      recorded_by_name: req.user!.full_name,
    };
    const existing = await loadCourierPayouts();
    const updated = [entry, ...existing].slice(0, 500);
    await setAppSecret(COURIER_PAYOUTS_KEY, JSON.stringify(updated));
    res.status(201).json({ payout: entry, payouts: updated });
  })
);

app.delete(
  '/api/courier-payouts/:id',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const id = String(req.params.id || '').trim();
    const existing = await loadCourierPayouts();
    const filtered = existing.filter((p: any) => p.id !== id);
    await setAppSecret(COURIER_PAYOUTS_KEY, JSON.stringify(filtered));
    res.json({ ok: true, payouts: filtered });
  })
);

// Client rates courier after delivery (1 to 5 stars + optional comment + optional 100% courier tip)
app.post(
  '/api/orders/:id/rate',
  requireAuth,
  requireRole('client'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rating = Number(req.body?.rating);
    const comment = String(req.body?.comment || '').trim().slice(0, 500);
    const rawTip = req.body?.tip_amount;
    const parsedTip = rawTip !== undefined && rawTip !== null && rawTip !== '' ? Number(rawTip) : 0;

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      res.status(400).json({ error: 'Escolha uma nota de 1 a 5 estrelas.' });
      return;
    }
    if (!Number.isFinite(parsedTip) || parsedTip < 0 || parsedTip > 500) {
      res.status(400).json({ error: 'Informe uma gorjeta válida entre R$ 0,00 e R$ 500,00.' });
      return;
    }
    const tipAmount = Number(parsedTip.toFixed(2));

    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order || order.client_id !== req.user!.id) {
      res.status(404).json({ error: 'Corrida não encontrada para avaliação.' });
      return;
    }
    if (order.status !== 'delivered') {
      res.status(400).json({ error: 'A avaliação fica disponível apenas após a entrega.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(orders)
      .set({
        courier_rating: rating,
        courier_rating_comment: comment,
        tip_amount: tipAmount,
        rated_at: nowIso,
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    const tipText = tipAmount > 0 ? ` · Gorjeta (100% motoboy): R$ ${tipAmount.toFixed(2)}` : '';
    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'rated',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'client',
      details: comment
        ? `Avaliação ${rating}⭐ para ${order.courier_name || 'Motoboy'}: "${comment}"${tipText}`
        : `Avaliação ${rating}⭐ para ${order.courier_name || 'Motoboy'}${tipText}`,
      createdAt: nowIso,
    });

    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    if (order.courier_id) {
      await sendPushToUsers([order.courier_id], {
        title:
          tipAmount > 0
            ? `Avaliação ${rating}⭐ + Gorjeta R$ ${tipAmount.toFixed(2)}!`
            : `Nova avaliação: ${rating}⭐`,
        body: comment
          ? `${order.order_code}: "${comment}"${tipAmount > 0 ? ` · Gorjeta de R$ ${tipAmount.toFixed(2)} (100% sua)` : ''}`
          : `Cliente avaliou a corrida ${order.order_code} com ${rating} estrela(s)${tipAmount > 0 ? ` e deixou gorjeta de R$ ${tipAmount.toFixed(2)}!` : '.'}`,
        orderId: updated.id,
        urgent: true,
        soundMode: 'soft',
        targetRole: 'courier',
        eventType: 'order_rated',
        tag: `order-${updated.id}-rated`,
      }).catch(() => {});
    }
    res.json({ order: updated });
  })
);

// Admin reactivates waiting alert for all couriers
app.post(
  '/api/orders/:id/reactivate',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const orderId = Number(req.params.id);
    const rows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = rows[0];
    if (!order || order.status !== 'waiting') {
      res.status(400).json({ error: 'Apenas corridas aguardando motoboy podem ter o aviso reativado.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(orders)
      .set({ rejected_by_couriers: '[]', last_alert_at: nowIso, updated_at: nowIso })
      .where(eq(orders.id, orderId))
      .returning();

    let updated = await hydrateOrder(updatedRow);
    await saveOrderDispatch(orderId, {
      notified_couriers: [],
      wave_last_expanded_at: nowIso,
    });
    if (!updated.courier_id) {
      const { updatedOrder: restartedOrder } = await addNextClosestCourierToWave(updated);
      updated = restartedOrder;
    }

    const [adminTargets, courierTargets] = await Promise.all([
      getAdminPushTargetIds(),
      getEligibleCourierPushTargetIds(updated),
    ]);
    broadcastSse(
      'order_alert_repeat',
      { order: updated, reactivated: true },
      (c) => c.role === 'admin' || (c.role === 'courier' && courierTargets.includes(c.userId))
    );
    await sendPushToUsers(
      [...adminTargets, ...courierTargets],
      {
        ...buildRidePushPayload(updated, {
          prefix: 'Chamada reativada!',
          soundMode: 'loud',
          targetRole: 'staff',
          eventType: 'order_alert_repeat',
        }),
        reactivated: true,
      }
    ).catch(() => {});
    if (courierTargets.length > 0) {
      notifyCouriersWhatsAppForOrder({
        order: updated,
        targetCourierIds: courierTargets,
        forceResend: true,
        reason: 'chamada_reativada',
      }).catch(() => {});
    }
    res.json({ order: updated });
  })
);

// Admin manually assigns courier
app.post(
  '/api/orders/:id/assign',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const courierId = Number(req.body?.courier_id);
    const orderRows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.is_deleted, 0)))
      .limit(1);
    const order = orderRows[0];
    if (!order || order.status !== 'waiting') {
      res.status(400).json({ error: 'Corrida não está aguardando motoboy.' });
      return;
    }

    const courierRows = await db
      .select()
      .from(users)
      .where(
        and(
          eq(users.id, courierId),
          eq(users.role, 'courier'),
          eq(users.approval_status, 'approved'),
          eq(users.is_deleted, 0),
          eq(users.is_blocked, 0)
        )
      )
      .limit(1);
    const courier = courierRows[0];
    if (!courier || courier.is_online !== 1) {
      res.status(400).json({ error: 'Motoboy precisa estar aprovado e Online para ser designado.' });
      return;
    }

    if (await courierHasActiveFullOrder(courier.id)) {
      res.status(400).json({ error: 'Este motoboy está em uma corrida FULL exclusiva.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const hydratedOrder = await hydrateOrder(order);
    const nextRejected = hydratedOrder.rejected_by_couriers.filter((id) => id !== courier.id);
    const split = normalizeCourierSplit(courier.courier_percent, courier.admin_percent);
    const { courierAmount, adminAmount, courierPercent, adminPercent } = computeSplitAmounts(
      Number(order.total_amount || 0),
      split.courierPercent
    );

    const prevExcluded = hydratedOrder.excluded_courier_ids || [];
    const nextExcluded = prevExcluded.filter((id) => id !== courier.id);
    const [updatedRow] = await db
      .update(orders)
      .set({
        status: 'waiting',
        courier_id: courier.id,
        courier_name: courier.full_name,
        assignment_type: 'manual',
        assigned_at: nowIso,
        rejected_by_couriers: JSON.stringify(nextRejected),
        courier_percent: courierPercent,
        admin_percent: adminPercent,
        courier_amount: courierAmount,
        admin_amount: adminAmount,
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    if (nextExcluded.length !== prevExcluded.length) {
      await saveOrderDispatch(orderId, { excluded_courier_ids: nextExcluded }).catch(() => {});
    }

    await recordOrderHistory({
      orderId,
      orderCode: order.order_code,
      eventType: 'assigned',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `Central designou para ${courier.full_name}${courier.plate ? ` (${courier.plate})` : ''}`,
      createdAt: nowIso,
    });

    const preAssignDispatch = await getOrderDispatch(orderId);
    await appendNotifiedCouriers(orderId, [courier.id]);
    invalidateCourierActiveOrdersCache(order.courier_id);
    invalidateCourierActiveOrdersCache(courier.id);
    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_assigned', { order: updated, targetCourierId: courier.id });

    const stopOtherIds = Array.from(
      new Set([
        ...(order.courier_id && order.courier_id !== courier.id ? [order.courier_id] : []),
        ...(preAssignDispatch.notified_couriers || [])
          .map((n) => n.courier_id)
          .filter((id) => id !== courier.id),
      ])
    ).filter((id) => Number.isInteger(id) && id > 0);
    if (stopOtherIds.length > 0) {
      sendPushToUsers(stopOtherIds, {
        title: `Corrida ${updated.order_code} designada`,
        body: 'Corrida atribuída a outro motoboy pela Central.',
        orderId: updated.id,
        urgent: false,
        soundMode: 'soft',
        persistent: false,
        targetRole: 'courier',
        eventType: 'order_alert_stop',
        nativeOnly: true,
      }).catch(() => {});
    }

    await sendPushToUsers(
      [courier.id],
      {
        ...buildRidePushPayload(updated, {
          prefix: 'Corrida atribuída para você!',
          soundMode: 'loud',
          targetRole: 'courier',
          eventType: 'order_assigned',
        }),
        reactivated: true,
      }
    ).catch(() => {});
    notifyCouriersWhatsAppForOrder({
      order: updated,
      targetCourierIds: [courier.id],
      forceResend: true,
      reason: 'designada_central',
    }).catch(() => {});
    res.json({ order: updated });
  })
);

// History Log
app.get(
  '/api/history',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const u = req.user!;
    if (u.role === 'admin') {
      const rows = await db
        .select({
          id: orderHistory.id,
          order_id: orderHistory.order_id,
          order_code: orderHistory.order_code,
          event_type: orderHistory.event_type,
          actor_id: orderHistory.actor_id,
          actor_name: orderHistory.actor_name,
          actor_role: orderHistory.actor_role,
          details: orderHistory.details,
          created_at: orderHistory.created_at,
          client_name: orders.client_name,
          client_reg_number: orders.client_reg_number,
          pickup_address: orders.pickup_address,
          pickup_neighborhood: orders.pickup_neighborhood,
          pickup_city: orders.pickup_city,
          delivery_address: orders.delivery_address,
          delivery_neighborhood: orders.delivery_neighborhood,
          delivery_city: orders.delivery_city,
          receiver_name: orders.receiver_name,
          total_amount: orders.total_amount,
          cancel_fee: orders.cancel_fee,
          order_status: orders.status,
          has_delivery_photo: sql<boolean>`(${orders.delivery_photo_data} IS NOT NULL AND ${orders.delivery_photo_data} <> '')`,
        })
        .from(orderHistory)
        .leftJoin(orders, eq(orders.id, orderHistory.order_id))
        .orderBy(desc(orderHistory.id))
        .limit(500);
      res.json({ history: rows });
      return;
    }
    if (u.role === 'client') {
      const rows = await db
        .select({
          id: orderHistory.id,
          order_id: orderHistory.order_id,
          order_code: orderHistory.order_code,
          event_type: orderHistory.event_type,
          actor_id: orderHistory.actor_id,
          actor_name: orderHistory.actor_name,
          actor_role: orderHistory.actor_role,
          details: orderHistory.details,
          created_at: orderHistory.created_at,
        })
        .from(orderHistory)
        .innerJoin(orders, eq(orders.id, orderHistory.order_id))
        .where(eq(orders.client_id, u.id))
        .orderBy(desc(orderHistory.id))
        .limit(200);
      res.json({ history: rows });
      return;
    }
    const rows = await db
      .select({
        id: orderHistory.id,
        order_id: orderHistory.order_id,
        order_code: orderHistory.order_code,
        event_type: orderHistory.event_type,
        actor_id: orderHistory.actor_id,
        actor_name: orderHistory.actor_name,
        actor_role: orderHistory.actor_role,
        details: orderHistory.details,
        created_at: orderHistory.created_at,
      })
      .from(orderHistory)
      .leftJoin(orders, eq(orders.id, orderHistory.order_id))
      .where(or(eq(orders.courier_id, u.id), eq(orderHistory.actor_id, u.id)))
      .orderBy(desc(orderHistory.id))
      .limit(200);
    res.json({ history: rows });
  })
);

// Fetch delivery photo for a history order (CENTRAL ONLY, fallback for archived/deleted orders)
app.get(
  '/api/history/order-photo/:orderId',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const orderId = Number(req.params.orderId);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      res.status(400).json({ error: 'ID de corrida inválido.' });
      return;
    }
    const rows = await db
      .select({ delivery_photo_data: orders.delivery_photo_data })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    if (rows.length === 0 || !rows[0].delivery_photo_data) {
      res.status(404).json({ error: 'Foto da entrega não encontrada.' });
      return;
    }
    res.json({ delivery_photo_data: rows[0].delivery_photo_data });
  })
);

// Delete History Entry (CENTRAL ONLY)
app.delete(
  '/api/history/:id',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const historyId = Number(req.params.id);
    const rows = await db
      .select({ id: orderHistory.id })
      .from(orderHistory)
      .where(eq(orderHistory.id, historyId))
      .limit(1);
    if (rows.length === 0) {
      res.status(404).json({ error: 'Registro não encontrado no histórico.' });
      return;
    }
    await db.delete(orderHistory).where(eq(orderHistory.id, historyId));
    broadcastSse('history_updated', { historyId });
    res.json({ ok: true });
  })
);

// Client submits manual PIX proof
app.post(
  '/api/orders/:id/pix-submit',
  requireAuth,
  requireRole('client'),
  wrap(async (req: AuthedRequest, res) => {
    const orderId = Number(req.params.id);
    const rows = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    const order = rows[0];
    if (!order || order.client_id !== req.user!.id) {
      res.status(403).json({ error: 'Corrida não encontrada para este cliente.' });
      return;
    }
    const needsInvoice = Boolean(req.body?.needs_invoice);
    const requestedPixSlot = Number(req.body?.pix_slot);
    const settings = await getSettingsRow();
    const keyUsed =
      requestedPixSlot === 3 && String(settings.pix_key_3 || '').trim()
        ? String(settings.pix_key_3).trim()
        : needsInvoice
        ? settings.pix_key_1
        : settings.pix_key_2;
    const proofText = String(req.body?.proof_text || '').trim();
    const proofImage = String(req.body?.proof_image || '').trim();

    if (!proofText && !proofImage) {
      res.status(400).json({ error: 'Cole o comprovante ou anexe a foto do pagamento.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(orders)
      .set({
        pix_needs_invoice: needsInvoice ? 1 : 0,
        pix_key_used: keyUsed,
        pix_proof_text: proofText,
        pix_proof_image: proofImage,
        pix_payment_status: 'awaiting_confirmation',
        updated_at: nowIso,
      })
      .where(eq(orders.id, orderId))
      .returning();

    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    res.json({ order: updated });
  })
);

// Admin manually confirms or rejects PIX payment
app.post(
  '/api/orders/:id/pix-confirm',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const orderId = Number(req.params.id);
    const action = req.body?.action === 'confirm' ? 'confirm' : 'reject';
    const rows = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    const order = rows[0];
    if (!order) {
      res.status(404).json({ error: 'Corrida não encontrada.' });
      return;
    }
    const nowIso = new Date().toISOString();
    let updatedRow;
    if (action === 'confirm') {
      const [row] = await db
        .update(orders)
        .set({
          pix_payment_status: 'paid',
          pix_paid_at: nowIso,
          is_paid: 1,
          paid_at: order.paid_at || nowIso,
          updated_at: nowIso,
        })
        .where(eq(orders.id, orderId))
        .returning();
      updatedRow = row;
      await maybeAutoUnblockClient(order.client_id);
    } else {
      const [row] = await db
        .update(orders)
        .set({
          pix_payment_status: 'rejected',
          updated_at: nowIso,
        })
        .where(eq(orders.id, orderId))
        .returning();
      updatedRow = row;
    }

    const updated = await hydrateOrder(updatedRow);
    broadcastSse('order_updated', { order: updated });
    res.json({ order: updated });
  })
);

// Courier Online/Off-line toggle, location & battery telemetry
app.post(
  '/api/courier/status',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const isOnline = req.body?.is_online ? 1 : 0;
    const nowIso = new Date().toISOString();
    const liveEntry = courierLiveLocations.get(req.user!.id);
    const bodyLat = req.body?.lat != null ? Number(req.body.lat) : NaN;
    const bodyLng = req.body?.lng != null ? Number(req.body.lng) : NaN;
    const hasBodyCoords =
      Number.isFinite(bodyLat) &&
      Number.isFinite(bodyLng) &&
      Math.abs(bodyLat) <= 90 &&
      Math.abs(bodyLng) <= 180 &&
      !(bodyLat === 0 && bodyLng === 0);
    const hasTrustedDbCoords = Boolean(req.user!.location_updated_at);
    const lat = hasBodyCoords
      ? bodyLat
      : liveEntry?.lat ?? (hasTrustedDbCoords ? req.user!.lat : null);
    const lng = hasBodyCoords
      ? bodyLng
      : liveEntry?.lng ?? (hasTrustedDbCoords ? req.user!.lng : null);
    const rawBatt = req.body?.battery_level;
    const batteryLevel =
      rawBatt !== undefined && rawBatt !== null && !Number.isNaN(Number(rawBatt))
        ? Math.max(0, Math.min(100, Math.round(Number(rawBatt))))
        : null;

    const patch: Record<string, any> = {
      is_online: isOnline,
      online_status_changed_at: nowIso,
      lat,
      lng,
      ...(hasBodyCoords ? { location_updated_at: nowIso } : {}),
    };
    if (batteryLevel !== null) {
      patch.battery_level = batteryLevel;
      patch.battery_updated_at = nowIso;
    }

    const [updatedRow] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, req.user!.id))
      .returning();

    if (hasBodyCoords) {
      const nowMs = Date.now();
      if (liveEntry) {
        liveEntry.lat = bodyLat;
        liveEntry.lng = bodyLng;
        liveEntry.updatedAtMs = nowMs;
        liveEntry.lastDbWriteAtMs = nowMs;
        liveEntry.lastDbLat = bodyLat;
        liveEntry.lastDbLng = bodyLng;
        liveEntry.dirty = false;
      } else {
        courierLiveLocations.set(req.user!.id, {
          lat: bodyLat,
          lng: bodyLng,
          heading: null,
          speed: null,
          battery_level: batteryLevel,
          battery_updated_at: batteryLevel !== null ? nowIso : null,
          updatedAtMs: nowMs,
          lastBroadcastAtMs: nowMs,
          lastDbWriteAtMs: nowMs,
          lastDbLat: bodyLat,
          lastDbLng: bodyLng,
          dirty: false,
          activeOrderIds: [],
          activeClientIds: new Set(),
          ordersCheckedAtMs: 0,
        });
      }
    }

    const broadcastCourierStatusWithActiveClients = async (updated: UserProfile) => {
      const activeOrders = await db
        .select({ id: orders.id, client_id: orders.client_id })
        .from(orders)
        .where(
          and(
            eq(orders.courier_id, updated.id),
            eq(orders.is_deleted, 0),
            inArray(orders.status, ['accepted', 'collected', 'in_transit'])
          )
        );
      const activeClientIds = new Set(
        activeOrders.map((r) => r.client_id).filter((cid): cid is number => cid != null)
      );

      broadcastSse(
        'courier_status',
        { user: updated },
        (c) => c.role === 'admin' || c.userId === updated.id
      );

      if (activeClientIds.size > 0) {
        const publicCourierSnapshot = {
          id: updated.id,
          full_name: updated.full_name,
          plate: updated.plate,
          vehicle_model: updated.vehicle_model,
          is_online: updated.is_online,
          lat: updated.lat,
          lng: updated.lng,
          location_updated_at: updated.location_updated_at ?? null,
        };
        broadcastSse(
          'courier_status',
          { user: publicCourierSnapshot },
          (c) => c.role === 'client' && activeClientIds.has(c.userId)
        );
      }

      if (updated.lat != null && updated.lng != null) {
        for (const ao of activeOrders) {
          broadcastPublicTrackEvent(ao.id, 'courier_location', {
            lat: updated.lat,
            lng: updated.lng,
          });
        }
      }
    };

    const updated = sanitizeUser(updatedRow);
    await broadcastCourierStatusWithActiveClients(updated);
    res.json({ user: updated });
  })
);

app.post(
  '/api/courier/location',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const lat = Number(req.body?.lat);
    const lng = Number(req.body?.lng);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180 ||
      (lat === 0 && lng === 0)
    ) {
      res.status(400).json({ error: 'Coordenadas inválidas.' });
      return;
    }
    const rawBatt = req.body?.battery_level;
    const batteryLevel =
      rawBatt !== undefined && rawBatt !== null && !Number.isNaN(Number(rawBatt))
        ? Math.max(0, Math.min(100, Math.round(Number(rawBatt))))
        : null;
    const heading =
      req.body?.heading !== undefined && req.body?.heading !== null && Number.isFinite(Number(req.body.heading))
        ? Number(req.body.heading)
        : null;
    const speed =
      req.body?.speed !== undefined && req.body?.speed !== null && Number.isFinite(Number(req.body.speed))
        ? Number(req.body.speed)
        : null;
    const forceDbPersist = Boolean(req.body?.force_persist);
    const fixAtMs =
      req.body?.fix_at_ms !== undefined &&
      req.body?.fix_at_ms !== null &&
      Number.isFinite(Number(req.body.fix_at_ms))
        ? Number(req.body.fix_at_ms)
        : null;
    const fixAgeMs =
      req.body?.fix_age_ms !== undefined &&
      req.body?.fix_age_ms !== null &&
      Number.isFinite(Number(req.body.fix_age_ms))
        ? Number(req.body.fix_age_ms)
        : null;

    const result = await processCourierLocationUpdate({
      courierId: req.user!.id,
      lat,
      lng,
      heading,
      speed,
      batteryLevel,
      fixAtMs,
      fixAgeMs,
      source: 'http',
      forceDbPersist,
    });

    if (!result.ok) {
      res.json({
        ok: false,
        rejected_stale: true,
        user: req.user!,
      });
      return;
    }

    res.json({
      ok: result.ok,
      lat: result.lat,
      lng: result.lng,
      battery_level: result.battery_level,
      location_updated_at: result.location_updated_at || new Date().toISOString(),
      user: result.user || {
        ...req.user!,
        lat: result.lat,
        lng: result.lng,
        location_updated_at: result.location_updated_at || new Date().toISOString(),
        ...(result.battery_level !== null ? { battery_level: result.battery_level } : {}),
      },
    });
  })
);

app.post(
  '/api/courier/telemetry',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const rawBatt = req.body?.battery_level;
    if (rawBatt === undefined || rawBatt === null || Number.isNaN(Number(rawBatt))) {
      res.status(400).json({ error: 'Nível de bateria inválido.' });
      return;
    }
    const batteryLevel = Math.max(0, Math.min(100, Math.round(Number(rawBatt))));
    const nowIso = new Date().toISOString();
    const [updatedRow] = await db
      .update(users)
      .set({ battery_level: batteryLevel, battery_updated_at: nowIso })
      .where(eq(users.id, req.user!.id))
      .returning();
    const updated = sanitizeUser(updatedRow);
    broadcastSse('courier_status', { user: updated }, (c) => c.role === 'admin' || c.userId === updated.id);
    res.json({ user: updated });
  })
);

// Multi-ride route optimization (fastest road time respecting pickup -> delivery -> return precedence)
app.post(
  '/api/courier/optimize-route',
  requireAuth,
  requireRole('courier'),
  wrap(async (req: AuthedRequest, res) => {
    const rawStartLat = Number(req.body?.startLat);
    const rawStartLng = Number(req.body?.startLng);

    const [courierRow] = await db
      .select({ id: users.id, lat: users.lat, lng: users.lng })
      .from(users)
      .where(eq(users.id, req.user!.id))
      .limit(1);

    const startLat = Number.isFinite(rawStartLat)
      ? rawStartLat
      : courierRow?.lat != null && Number.isFinite(courierRow.lat)
      ? courierRow.lat
      : -25.4372;
    const startLng = Number.isFinite(rawStartLng)
      ? rawStartLng
      : courierRow?.lng != null && Number.isFinite(courierRow.lng)
      ? courierRow.lng
      : -49.27;

    const activeRows = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.courier_id, req.user!.id),
          eq(orders.is_deleted, 0),
          inArray(orders.status, ['accepted', 'collected', 'in_transit'])
        )
      )
      .orderBy(asc(orders.id));

    if (activeRows.length === 0) {
      res.json({
        route: { stops: [], totalKm: 0, totalDurationSec: 0, source: 'haversine' },
        pinsUpdated: false,
      });
      return;
    }

    const stopsToOptimize: OptimizableRouteStop[] = [];
    let pinsUpdated = false;

    for (const ord of activeRows) {
      let pLat = ord.pickup_lat;
      let pLng = ord.pickup_lng;
      let dLat = ord.delivery_lat;
      let dLng = ord.delivery_lng;
      let orderChanged = false;

      const pickupHasStreet = String(ord.pickup_address || '').trim().length >= 3;
      const pickupWasBad = isApproximateOrFakeCoord(pLat, pLng, ord.pickup_neighborhood, pickupHasStreet);
      if (pickupWasBad && (ord.pickup_address || ord.pickup_neighborhood)) {
        const geoA = await resolveAddressCoordinates({
          address: ord.pickup_address,
          neighborhood: ord.pickup_neighborhood,
          city: ord.pickup_city,
          cep: ord.pickup_cep,
        });
        if (geoA.resolved && geoA.lat != null && geoA.lng != null) {
          pLat = geoA.lat;
          pLng = geoA.lng;
          orderChanged = true;
        } else if (pLat != null || pLng != null) {
          pLat = null;
          pLng = null;
          orderChanged = true;
        }
      }

      const deliveryHasStreet = String(ord.delivery_address || '').trim().length >= 3;
      const deliveryWasBad = isApproximateOrFakeCoord(dLat, dLng, ord.delivery_neighborhood, deliveryHasStreet);
      if (deliveryWasBad && (ord.delivery_address || ord.delivery_neighborhood)) {
        const geoB = await resolveAddressCoordinates({
          address: ord.delivery_address,
          neighborhood: ord.delivery_neighborhood,
          city: ord.delivery_city,
          cep: ord.delivery_cep,
        });
        if (geoB.resolved && geoB.lat != null && geoB.lng != null) {
          dLat = geoB.lat;
          dLng = geoB.lng;
          orderChanged = true;
        } else if (dLat != null || dLng != null) {
          dLat = null;
          dLng = null;
          orderChanged = true;
        }
      }

      if (orderChanged) {
        pinsUpdated = true;
        await db
          .update(orders)
          .set({
            pickup_lat: pLat,
            pickup_lng: pLng,
            delivery_lat: dLat,
            delivery_lng: dLng,
            updated_at: new Date().toISOString(),
          })
          .where(eq(orders.id, ord.id));
      }

      const pickupVerified = !isApproximateOrFakeCoord(pLat, pLng, ord.pickup_neighborhood, pickupHasStreet);
      const deliveryVerified = !isApproximateOrFakeCoord(dLat, dLng, ord.delivery_neighborhood, deliveryHasStreet);

      // For matrix ordering ONLY (never passed as fake GPS coords because coordsVerified=false uses full address text):
      let routePickupLat = pLat;
      let routePickupLng = pLng;
      if (routePickupLat == null || routePickupLng == null) {
        const estA = await resolveAddressCoordinates({
          address: '',
          neighborhood: ord.pickup_neighborhood,
          city: ord.pickup_city,
          allowNeighborhoodFallback: true,
        });
        routePickupLat = estA.lat ?? startLat;
        routePickupLng = estA.lng ?? startLng;
      }

      let routeDeliveryLat = dLat;
      let routeDeliveryLng = dLng;
      if (routeDeliveryLat == null || routeDeliveryLng == null) {
        const estB = await resolveAddressCoordinates({
          address: '',
          neighborhood: ord.delivery_neighborhood,
          city: ord.delivery_city,
          allowNeighborhoodFallback: true,
        });
        routeDeliveryLat = estB.lat ?? startLat;
        routeDeliveryLng = estB.lng ?? startLng;
      }

      const pickupKey = `${ord.id}-pickup`;
      const deliveryKey = `${ord.id}-delivery`;
      const returnKey = `${ord.id}-return`;

      if (ord.status === 'accepted') {
        stopsToOptimize.push({
          stopKey: pickupKey,
          requiresStopKey: null,
          orderId: ord.id,
          orderCode: ord.order_code,
          type: 'pickup',
          address: ord.pickup_address,
          neighborhood: ord.pickup_neighborhood,
          city: ord.pickup_city,
          lat: routePickupLat,
          lng: routePickupLng,
          coordsVerified: pickupVerified,
          isFull: ord.is_full === 1,
          clientName: ord.client_name,
        });
      }

      stopsToOptimize.push({
        stopKey: deliveryKey,
        requiresStopKey: ord.status === 'accepted' ? pickupKey : null,
        orderId: ord.id,
        orderCode: ord.order_code,
        type: 'delivery',
        address: ord.delivery_address,
        neighborhood: ord.delivery_neighborhood,
        city: ord.delivery_city,
        lat: routeDeliveryLat,
        lng: routeDeliveryLng,
        coordsVerified: deliveryVerified,
        isFull: ord.is_full === 1,
        clientName: ord.client_name,
      });

      if (ord.has_return === 1) {
        stopsToOptimize.push({
          stopKey: returnKey,
          requiresStopKey: deliveryKey,
          orderId: ord.id,
          orderCode: ord.order_code,
          type: 'delivery',
          isReturn: true,
          address: ord.pickup_address,
          neighborhood: ord.pickup_neighborhood,
          city: ord.pickup_city,
          lat: routePickupLat,
          lng: routePickupLng,
          coordsVerified: pickupVerified,
          isFull: ord.is_full === 1,
          clientName: ord.client_name,
        });
      }
    }

    const route = await optimizeMultiStopRoute({
      startLat,
      startLng,
      stops: stopsToOptimize,
    });

    res.json({ route, pinsUpdated });
  })
);

// Zones & Rates (Admin full access; public summary for authenticated couriers)
app.get(
  '/api/zones/names',
  requireAuth,
  wrap(async (_req, res) => {
    const zoneRows = await db
      .select({ id: zones.id, name: zones.name, description: zones.description })
      .from(zones)
      .orderBy(asc(zones.id));
    res.json({ zones: zoneRows });
  })
);

app.get(
  '/api/zones',
  requireAuth,
  requireRole('admin'),
  wrap(async (_req, res) => {
    const [zoneRows, rateRows] = await Promise.all([
      db.select().from(zones).orderBy(asc(zones.id)),
      getAllZoneRatesCached(),
    ]);
    const ratesByZone = new Map<number, typeof rateRows>();
    for (const r of rateRows) {
      let arr = ratesByZone.get(r.zone_id);
      if (!arr) {
        arr = [];
        ratesByZone.set(r.zone_id, arr);
      }
      arr.push(r);
    }
    const hydrated = zoneRows.map((z) => ({
      ...z,
      rates: ratesByZone.get(z.id) || [],
    }));
    res.json({ zones: hydrated });
  })
);

app.post(
  '/api/zones',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Informe o nome da zona.' });
      return;
    }
    const [zone] = await db
      .insert(zones)
      .values({ name, description, created_at: new Date().toISOString() })
      .returning();
    invalidateZoneRatesCache();
    res.status(201).json({ zone: { ...zone, rates: [] } });
  })
);

app.put(
  '/api/zones/:id',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Nome da zona obrigatório.' });
      return;
    }
    await db.update(zones).set({ name, description }).where(eq(zones.id, id));
    invalidateZoneRatesCache();
    res.json({ ok: true });
  })
);

app.delete(
  '/api/zones/:id',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const rows = await db.select().from(zones).where(eq(zones.id, id)).limit(1);
    const zone = rows[0];
    if (!zone) {
      res.status(404).json({ error: 'Zona não encontrada.' });
      return;
    }
    const cntRows = await db
      .select({ c: count() })
      .from(zoneRates)
      .where(eq(zoneRates.zone_id, id));
    const ratesCount = Number(cntRows[0]?.c || 0);
    await db.delete(zones).where(eq(zones.id, id));
    invalidateZoneRatesCache();
    await recordOrderHistory({
      orderId: null,
      orderCode: 'TABELA',
      eventType: 'deleted',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `Zona excluída pela Central: ${zone.name} (${ratesCount} bairro(s)/valor(es) vinculados)`,
    });
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ ok: true });
  })
);

app.delete(
  '/api/zones/:zoneId/rates/:rateId',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const zoneId = Number(req.params.zoneId);
    const rateId = Number(req.params.rateId);
    const zRows = await db
      .select({ id: zones.id, name: zones.name })
      .from(zones)
      .where(eq(zones.id, zoneId))
      .limit(1);
    const rRows = await db
      .select()
      .from(zoneRates)
      .where(and(eq(zoneRates.id, rateId), eq(zoneRates.zone_id, zoneId)))
      .limit(1);
    const zone = zRows[0];
    const rate = rRows[0];

    if (!zone || !rate) {
      res.status(404).json({ error: 'Bairro/valor da tabela não encontrado.' });
      return;
    }

    await db
      .delete(zoneRates)
      .where(and(eq(zoneRates.id, rateId), eq(zoneRates.zone_id, zoneId)));
    invalidateZoneRatesCache();

    await recordOrderHistory({
      orderId: null,
      orderCode: 'TABELA',
      eventType: 'deleted',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `Bairro/Valor excluído da zona "${zone.name}": ${rate.neighborhood} (${rate.city}) — Ida R$ ${Number(rate.outbound_price || 0).toFixed(2)} / Retorno R$ ${Number(rate.return_price || 0).toFixed(2)}`,
    });

    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ ok: true });
  })
);

app.put(
  '/api/zones/:id/rates',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const zoneId = Number(req.params.id);
    const rows = Array.isArray(req.body?.rates) ? req.body.rates : [];
    const zRows = await db
      .select({ id: zones.id, name: zones.name })
      .from(zones)
      .where(eq(zones.id, zoneId))
      .limit(1);
    const zone = zRows[0];
    if (!zone) {
      res.status(404).json({ error: 'Zona não encontrada.' });
      return;
    }

    const prevRates = await db.select().from(zoneRates).where(eq(zoneRates.zone_id, zoneId));
    const nextKeys = new Set(
      rows
        .map((item: any) => `${normalizeStr(item.neighborhood || '')}::${normalizeStr(item.city || 'Curitiba')}`)
        .filter((k: string) => !k.startsWith('::'))
    );
    const removedRates = prevRates.filter(
      (r) => !nextKeys.has(`${normalizeStr(r.neighborhood)}::${normalizeStr(r.city)}`)
    );

    const toInsert = rows
      .map((item: any) => ({
        zone_id: zoneId,
        neighborhood: String(item.neighborhood || '').trim(),
        city: String(item.city || 'Curitiba').trim(),
        outbound_price: Math.max(0, Number(item.outbound_price) || 0),
        return_price: Math.max(0, Number(item.return_price) || 0),
      }))
      .filter((r: any) => r.neighborhood.length > 0);

    await db.transaction(async (tx) => {
      await tx.delete(zoneRates).where(eq(zoneRates.zone_id, zoneId));
      for (let i = 0; i < toInsert.length; i += 200) {
        await tx.insert(zoneRates).values(toInsert.slice(i, i + 200));
      }
    });
    invalidateZoneRatesCache();

    for (const rem of removedRates) {
      await recordOrderHistory({
        orderId: null,
        orderCode: 'TABELA',
        eventType: 'deleted',
        actorId: req.user!.id,
        actorName: req.user!.full_name,
        actorRole: 'admin',
        details: `Bairro/Valor excluído da zona "${zone.name}": ${rem.neighborhood} (${rem.city}) — Ida R$ ${Number(rem.outbound_price || 0).toFixed(2)} / Retorno R$ ${Number(rem.return_price || 0).toFixed(2)}`,
      });
    }
    if (removedRates.length > 0) {
      broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    }

    const updatedRates = await db
      .select()
      .from(zoneRates)
      .where(eq(zoneRates.zone_id, zoneId))
      .orderBy(asc(zoneRates.city), asc(zoneRates.neighborhood));
    res.json({ rates: updatedRates });
  })
);

let lastUsersHousekeepingAt = 0;
let inflightUsersHousekeeping: Promise<void> | null = null;

async function runThrottledUsersHousekeeping(): Promise<void> {
  const now = Date.now();
  if (now - lastUsersHousekeepingAt < 30_000) return;
  if (inflightUsersHousekeeping) return inflightUsersHousekeeping;
  inflightUsersHousekeeping = (async () => {
    try {
      await cleanupExpiredRejectedRegistrations();
      await enforce15DayOverdueBlocks();
      lastUsersHousekeepingAt = Date.now();
    } finally {
      inflightUsersHousekeeping = null;
    }
  })();
  return inflightUsersHousekeeping;
}

// Users & Client Management (Admin)
app.get(
  '/api/users',
  requireAuth,
  requireRole('admin'),
  wrap(async (_req, res) => {
    await runThrottledUsersHousekeeping();
    const [rows, ratingRows] = await Promise.all([
      db.select().from(users).where(eq(users.is_deleted, 0)).orderBy(desc(users.id)),
      db
        .select({
          courier_id: orders.courier_id,
          courier_rating: orders.courier_rating,
        })
        .from(orders)
        .where(and(eq(orders.is_deleted, 0), isNotNull(orders.courier_rating))),
    ]);

    const ratingMap = new Map<number, { sum: number; count: number }>();
    for (const r of ratingRows) {
      if (!r.courier_id || r.courier_rating == null) continue;
      const cur = ratingMap.get(r.courier_id) || { sum: 0, count: 0 };
      cur.sum += Number(r.courier_rating);
      cur.count += 1;
      ratingMap.set(r.courier_id, cur);
    }

    const sanitizedList = rows.map((row) => sanitizeUser(row, true));
    const withOverdue = await attachClientsOverdueMetadata(sanitizedList);

    const enriched = withOverdue.map((clean) => {
      if (clean.role === 'courier') {
        const st = ratingMap.get(clean.id);
        const liveLoc = courierLiveLocations.get(clean.id);
        const hasVerifiedGps = Boolean(liveLoc || clean.location_updated_at);
        return {
          ...clean,
          ...(liveLoc
            ? {
                lat: liveLoc.lat,
                lng: liveLoc.lng,
                location_updated_at: new Date(liveLoc.updatedAtMs).toISOString(),
                ...(liveLoc.battery_level !== null
                  ? {
                      battery_level: liveLoc.battery_level,
                      battery_updated_at: liveLoc.battery_updated_at || clean.battery_updated_at,
                    }
                  : {}),
              }
            : !hasVerifiedGps
            ? {
                lat: null,
                lng: null,
                location_updated_at: null,
              }
            : {}),
          rating_avg: st ? Number((st.sum / st.count).toFixed(2)) : null,
          rating_count: st ? st.count : 0,
        };
      }
      return clean;
    });
    res.json({ users: enriched });
  })
);

app.get(
  '/api/users/lookup/:regNumber',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const reg = String(req.params.regNumber || '').trim().toUpperCase();
    const rows = await db
      .select()
      .from(users)
      .where(
        and(
          eq(sql`UPPER(${users.registration_number})`, reg),
          eq(users.role, 'client'),
          eq(users.is_deleted, 0)
        )
      )
      .limit(1);
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Cliente não encontrado para esse número de cadastro.' });
      return;
    }
    res.json({ user: await attachClientOverdueMetadata(sanitizeUser(row, true)) });
  })
);

// Block / Unblock Client or Courier (CENTRAL ONLY)
app.post(
  '/api/users/:id/block',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const targetId = Number(req.params.id);
    const rows = await db
      .select()
      .from(users)
      .where(and(eq(users.id, targetId), eq(users.is_deleted, 0)))
      .limit(1);
    const existing = rows[0];
    if (!existing) {
      res.status(404).json({ error: 'Cadastro não encontrado.' });
      return;
    }
    if (existing.role === 'admin') {
      res.status(400).json({ error: 'Não é possível bloquear a conta da Central.' });
      return;
    }

    const nextBlocked =
      typeof req.body?.blocked === 'boolean'
        ? req.body.blocked
          ? 1
          : 0
        : existing.is_blocked === 1
        ? 0
        : 1;
    const nowIso = new Date().toISOString();

    const roleLabel = existing.role === 'courier' ? 'Motoboy' : 'Cliente';
    const blockReason =
      existing.role === 'client'
        ? AUTO_OVERDUE_BLOCK_REASON
        : 'Acesso bloqueado — não está mais ativo na plataforma';

    const [updatedRow] =
      nextBlocked === 1
        ? await db
            .update(users)
            .set({ is_blocked: 1, blocked_at: nowIso, block_reason: blockReason, is_online: 0 })
            .where(eq(users.id, targetId))
            .returning()
        : await db
            .update(users)
            .set({ is_blocked: 0, blocked_at: null, block_reason: null })
            .where(eq(users.id, targetId))
            .returning();

    await recordOrderHistory({
      orderId: null,
      orderCode: existing.registration_number,
      eventType: nextBlocked === 1 ? 'blocked' : 'unblocked',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details:
        nextBlocked === 1
          ? `${roleLabel} bloqueado pela Central: ${existing.full_name} (${existing.registration_number}) — "${blockReason}"`
          : `${roleLabel} desbloqueado pela Central: ${existing.full_name} (${existing.registration_number})`,
      createdAt: nowIso,
    });

    if (nextBlocked === 1) {
      for (const c of wsChatClients) {
        if (c.userId === targetId) {
          try {
            c.ws.close(4003, 'blocked');
          } catch {
            // ignore
          }
          wsChatClients.delete(c);
        }
      }
      broadcastSse('force_logout', { reason: blockReason }, (c) => c.userId === targetId);
    }

    const updated = await attachClientOverdueMetadata(sanitizeUser(updatedRow, true));
    broadcastSse('profile_updated', { user: updated }, (c) => c.role === 'admin');
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ user: updated });
  })
);

// Soft-delete Client, Courier, or Pending Registration
app.delete(
  '/api/users/:id',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const targetId = Number(req.params.id);
    const rows = await db
      .select()
      .from(users)
      .where(and(eq(users.id, targetId), eq(users.is_deleted, 0)))
      .limit(1);
    const existing = rows[0];
    if (!existing) {
      res.status(404).json({ error: 'Cadastro não encontrado.' });
      return;
    }
    if (existing.role === 'admin') {
      res.status(400).json({ error: 'Não é possível excluir a conta da Central.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const archivedEmail = `${existing.email}#deleted#${targetId}#${Date.now()}`;
    await db
      .update(users)
      .set({ is_deleted: 1, deleted_at: nowIso, is_online: 0, email: archivedEmail, firebase_uid: null })
      .where(eq(users.id, targetId));

    const typeLabel =
      existing.approval_status === 'pending'
        ? `Cadastro pendente (${existing.role === 'courier' ? 'Motoboy' : 'Cliente'})`
        : existing.role === 'courier'
        ? 'Motoboy'
        : 'Cliente';

    await recordOrderHistory({
      orderId: null,
      orderCode: existing.registration_number,
      eventType: 'deleted',
      actorId: req.user!.id,
      actorName: req.user!.full_name,
      actorRole: 'admin',
      details: `${typeLabel} excluído pela Central: ${existing.full_name} (${existing.registration_number}) · ${existing.phone || existing.email}`,
      createdAt: nowIso,
    });

    for (const c of wsChatClients) {
      if (c.userId === targetId) {
        try {
          c.ws.close(4001, 'deleted');
        } catch {
          // ignore
        }
        wsChatClients.delete(c);
      }
    }
    broadcastSse('force_logout', { reason: 'Cadastro removido pela Central.' }, (c) => c.userId === targetId);
    broadcastSse('profile_updated', { deletedUserId: targetId }, (c) => c.role === 'admin');
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ ok: true });
  })
);

// ===== Per-Client Price Table Recalculation (with Backup, Audit Log & Rollback) =====
const ORDER_RECALC_INDEX_PREFIX = 'order_recalc_index:';
const ORDER_RECALC_BACKUP_PREFIX = 'order_recalc_backup:';

interface OrderRecalcCourierSummary {
  courier_id: number | null;
  courier_name: string;
  orders_count: number;
  old_amount: number;
  new_amount: number;
  diff_amount: number;
}

interface OrderRecalcItem {
  order_id: number;
  order_code: string;
  created_at: string;
  status: string;
  is_paid: number;
  is_manual: number;
  courier_id: number | null;
  courier_name: string;
  pickup_address: string;
  pickup_neighborhood: string;
  pickup_city: string;
  delivery_address: string;
  delivery_neighborhood: string;
  delivery_city: string;
  has_return: number;
  is_full: number;
  full_extra_percent: number;
  courier_percent: number;
  admin_percent: number;
  pricing_rule: string;
  pickup_found: boolean;
  delivery_found: boolean;
  distance_km: number;
  old_zone_name: string;
  new_zone_name: string;
  old_base_amount: number;
  new_base_amount: number;
  old_return_amount: number;
  new_return_amount: number;
  old_full_amount: number;
  new_full_amount: number;
  old_total_amount: number;
  new_total_amount: number;
  diff_total: number;
  old_courier_amount: number;
  new_courier_amount: number;
  diff_courier: number;
  old_admin_amount: number;
  new_admin_amount: number;
  diff_admin: number;
  price_changed: boolean;
  changed: boolean;
}

async function computeClientOrdersRecalc(params: {
  clientId: number;
  includePaid: boolean;
  includeCancelled: boolean;
  dateFrom?: string;
  dateTo?: string;
}) {
  const clientRows = await db
    .select()
    .from(users)
    .where(and(eq(users.id, params.clientId), eq(users.is_deleted, 0)))
    .limit(1);
  const client = clientRows[0];
  if (!client || client.role !== 'client') {
    throw Object.assign(new Error('Cliente não encontrado.'), { statusCode: 404 });
  }
  if (!client.assigned_zone_id) {
    throw Object.assign(
      new Error('Este cliente não possui uma tabela de preço vinculada. Defina a tabela na ficha dele primeiro.'),
      { statusCode: 400 }
    );
  }
  const zoneRows = await db
    .select()
    .from(zones)
    .where(eq(zones.id, client.assigned_zone_id))
    .limit(1);
  const zone = zoneRows[0];
  if (!zone) {
    throw Object.assign(
      new Error('A tabela de preço vinculada a este cliente não foi encontrada.'),
      { statusCode: 400 }
    );
  }

  const rawOrders = await db
    .select()
    .from(orders)
    .where(and(eq(orders.client_id, client.id), eq(orders.is_deleted, 0)))
    .orderBy(orders.created_at, orders.id);

  const dateFromStr = params.dateFrom ? String(params.dateFrom).slice(0, 10) : '';
  const dateToStr = params.dateTo ? String(params.dateTo).slice(0, 10) : '';

  const filteredOrders = rawOrders.filter((o) => {
    if (!params.includeCancelled && o.status === 'cancelled') return false;
    if (!params.includePaid && o.is_paid === 1) return false;
    const day = String(o.created_at || '').slice(0, 10);
    if (dateFromStr && day && day < dateFromStr) return false;
    if (dateToStr && day && day > dateToStr) return false;
    return true;
  });

  const items: OrderRecalcItem[] = [];
  const rawById = new Map<number, (typeof rawOrders)[number]>();

  for (const o of filteredOrders) {
    rawById.set(o.id, o);
    const pricing = await computeOrderPricing({
      zoneId: zone.id,
      pickupZoneId: zone.id,
      deliveryZoneId: zone.id,
      pickupAddress: o.pickup_address || '',
      pickupNeighborhood: o.pickup_neighborhood || '',
      pickupCity: o.pickup_city || client.city || 'Curitiba',
      pickupCep: o.pickup_cep || '',
      pickupLat: o.pickup_lat,
      pickupLng: o.pickup_lng,
      deliveryAddress: o.delivery_address || '',
      deliveryNeighborhood: o.delivery_neighborhood || '',
      deliveryCity: o.delivery_city || 'Curitiba',
      deliveryCep: o.delivery_cep || '',
      deliveryLat: o.delivery_lat,
      deliveryLng: o.delivery_lng,
      clientAddress: client.address || '',
      clientNeighborhood: client.neighborhood || '',
      clientCity: client.city || 'Curitiba',
      clientLat: client.lat,
      clientLng: client.lng,
      hasReturn: o.has_return === 1,
      isFull: o.is_full === 1,
    });

    const newBase = Number(pricing.baseAmount.toFixed(2));
    const newReturn = Number(pricing.returnAmount.toFixed(2));
    const subtotal = newBase + newReturn;
    const effectiveFullPercent =
      o.is_full === 1
        ? Number(o.full_extra_percent) > 0
          ? Number(o.full_extra_percent)
          : Number(pricing.fullPercent)
        : 0;
    const newFull =
      o.is_full === 1 ? Number(((subtotal * effectiveFullPercent) / 100).toFixed(2)) : 0;
    const newTotal = Number((subtotal + newFull).toFixed(2));

    const cPct = Number.isFinite(Number(o.courier_percent)) ? Number(o.courier_percent) : 75;
    const aPct = Number((100 - cPct).toFixed(2));
    const newCourier = Number(((newTotal * cPct) / 100).toFixed(2));
    const newAdmin = Number((newTotal - newCourier).toFixed(2));

    const oldBase = Number(Number(o.base_amount || 0).toFixed(2));
    const oldReturn = Number(Number(o.return_amount || 0).toFixed(2));
    const oldFull = Number(Number(o.full_amount || 0).toFixed(2));
    const oldTotal = Number(Number(o.total_amount || 0).toFixed(2));
    const oldCourier = Number(Number(o.courier_amount || 0).toFixed(2));
    const oldAdmin = Number(Number(o.admin_amount || 0).toFixed(2));

    const diffTotal = Number((newTotal - oldTotal).toFixed(2));
    const diffCourier = Number((newCourier - oldCourier).toFixed(2));
    const diffAdmin = Number((newAdmin - oldAdmin).toFixed(2));

    const priceChanged =
      Math.abs(newBase - oldBase) >= 0.01 ||
      Math.abs(newReturn - oldReturn) >= 0.01 ||
      Math.abs(newFull - oldFull) >= 0.01 ||
      Math.abs(newTotal - oldTotal) >= 0.01 ||
      Math.abs(newCourier - oldCourier) >= 0.01 ||
      Math.abs(newAdmin - oldAdmin) >= 0.01;
    const zoneChanged = String(o.zone_name || '').trim() !== String(zone.name || '').trim();

    items.push({
      order_id: o.id,
      order_code: o.order_code,
      created_at: o.created_at,
      status: o.status,
      is_paid: o.is_paid,
      is_manual: o.is_manual,
      courier_id: o.courier_id,
      courier_name: o.courier_name || (o.courier_id ? `Motoboy #${o.courier_id}` : 'Sem motoboy'),
      pickup_address: o.pickup_address || '',
      pickup_neighborhood: o.pickup_neighborhood || '',
      pickup_city: o.pickup_city || '',
      delivery_address: o.delivery_address || '',
      delivery_neighborhood: o.delivery_neighborhood || '',
      delivery_city: o.delivery_city || '',
      has_return: o.has_return,
      is_full: o.is_full,
      full_extra_percent: effectiveFullPercent,
      courier_percent: cPct,
      admin_percent: aPct,
      pricing_rule: pricing.pricingRule,
      pickup_found: pricing.pickupFound,
      delivery_found: pricing.deliveryFound,
      distance_km: Number(Number(pricing.distanceKm || 0).toFixed(2)),
      old_zone_name: o.zone_name || '',
      new_zone_name: zone.name,
      old_base_amount: oldBase,
      new_base_amount: newBase,
      old_return_amount: oldReturn,
      new_return_amount: newReturn,
      old_full_amount: oldFull,
      new_full_amount: newFull,
      old_total_amount: oldTotal,
      new_total_amount: newTotal,
      diff_total: diffTotal,
      old_courier_amount: oldCourier,
      new_courier_amount: newCourier,
      diff_courier: diffCourier,
      old_admin_amount: oldAdmin,
      new_admin_amount: newAdmin,
      diff_admin: diffAdmin,
      price_changed: priceChanged,
      changed: priceChanged || zoneChanged,
    });
  }

  return { client, zone, items, rawById, totalClientOrders: rawOrders.length };
}

function summarizeRecalcItems(items: OrderRecalcItem[]) {
  const oldTotal = Number(items.reduce((s, i) => s + i.old_total_amount, 0).toFixed(2));
  const newTotal = Number(items.reduce((s, i) => s + i.new_total_amount, 0).toFixed(2));
  const diffTotal = Number((newTotal - oldTotal).toFixed(2));
  const oldCourierTotal = Number(items.reduce((s, i) => s + i.old_courier_amount, 0).toFixed(2));
  const newCourierTotal = Number(items.reduce((s, i) => s + i.new_courier_amount, 0).toFixed(2));
  const diffCourierTotal = Number((newCourierTotal - oldCourierTotal).toFixed(2));
  const oldAdminTotal = Number(items.reduce((s, i) => s + i.old_admin_amount, 0).toFixed(2));
  const newAdminTotal = Number(items.reduce((s, i) => s + i.new_admin_amount, 0).toFixed(2));
  const diffAdminTotal = Number((newAdminTotal - oldAdminTotal).toFixed(2));

  const courierMap = new Map<string, OrderRecalcCourierSummary>();
  for (const item of items) {
    const key = item.courier_id ? `id:${item.courier_id}` : `name:${item.courier_name}`;
    const existing = courierMap.get(key) || {
      courier_id: item.courier_id,
      courier_name: item.courier_name,
      orders_count: 0,
      old_amount: 0,
      new_amount: 0,
      diff_amount: 0,
    };
    existing.orders_count += 1;
    existing.old_amount = Number((existing.old_amount + item.old_courier_amount).toFixed(2));
    existing.new_amount = Number((existing.new_amount + item.new_courier_amount).toFixed(2));
    existing.diff_amount = Number((existing.new_amount - existing.old_amount).toFixed(2));
    courierMap.set(key, existing);
  }

  const courierSummaries = Array.from(courierMap.values()).sort((a, b) =>
    a.courier_name.localeCompare(b.courier_name, 'pt-BR')
  );

  return {
    orders_count: items.length,
    changed_count: items.filter((i) => i.changed).length,
    price_changed_count: items.filter((i) => i.price_changed).length,
    out_of_table_count: items.filter(
      (i) => i.pricing_rule === 'out_of_table_km' || i.pricing_rule === 'fallback'
    ).length,
    old_total: oldTotal,
    new_total: newTotal,
    diff_total: diffTotal,
    old_courier_total: oldCourierTotal,
    new_courier_total: newCourierTotal,
    diff_courier_total: diffCourierTotal,
    old_admin_total: oldAdminTotal,
    new_admin_total: newAdminTotal,
    diff_admin_total: diffAdminTotal,
    courier_summaries: courierSummaries,
  };
}

app.post(
  '/api/admin/clients/:id/recalculate-orders/preview',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const clientId = Number(req.params.id);
    if (!Number.isInteger(clientId) || clientId <= 0) {
      res.status(400).json({ error: 'ID do cliente inválido.' });
      return;
    }
    const b = req.body || {};
    try {
      const { client, zone, items, totalClientOrders } = await computeClientOrdersRecalc({
        clientId,
        includePaid: b.includePaid !== false,
        includeCancelled: b.includeCancelled === true,
        dateFrom: typeof b.dateFrom === 'string' ? b.dateFrom : undefined,
        dateTo: typeof b.dateTo === 'string' ? b.dateTo : undefined,
      });
      res.json({
        client: {
          id: client.id,
          full_name: client.full_name,
          registration_number: client.registration_number,
          payment_method: client.payment_method,
          payment_due_date: client.payment_due_date,
          assigned_zone_id: client.assigned_zone_id,
        },
        zone: { id: zone.id, name: zone.name },
        total_client_orders: totalClientOrders,
        summary: summarizeRecalcItems(items),
        items,
      });
    } catch (e: any) {
      res.status(e?.statusCode || 500).json({ error: e?.message || 'Erro ao simular recálculo.' });
    }
  })
);

app.post(
  '/api/admin/clients/:id/recalculate-orders/apply',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const clientId = Number(req.params.id);
    if (!Number.isInteger(clientId) || clientId <= 0) {
      res.status(400).json({ error: 'ID do cliente inválido.' });
      return;
    }
    const b = req.body || {};
    const requestedIds: number[] | null = Array.isArray(b.orderIds)
      ? Array.from(
          new Set(
            b.orderIds
              .map((v: any) => Number(v))
              .filter((n: number) => Number.isInteger(n) && n > 0)
          )
        )
      : null;
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 300) : '';

    let computed;
    try {
      computed = await computeClientOrdersRecalc({
        clientId,
        includePaid: b.includePaid !== false,
        includeCancelled: b.includeCancelled === true,
        dateFrom: typeof b.dateFrom === 'string' ? b.dateFrom : undefined,
        dateTo: typeof b.dateTo === 'string' ? b.dateTo : undefined,
      });
    } catch (e: any) {
      res.status(e?.statusCode || 500).json({ error: e?.message || 'Erro ao recalcular corridas.' });
      return;
    }

    const { client, zone, items, rawById } = computed;
    const idSet = requestedIds ? new Set(requestedIds) : null;
    const targets = items.filter((item) => {
      if (!item.changed) return false;
      if (idSet && !idSet.has(item.order_id)) return false;
      return true;
    });

    if (targets.length === 0) {
      res.status(400).json({
        error: 'Nenhuma corrida selecionada precisa de alteração — os valores já batem com a tabela do cliente.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const backupId = `recalc_${client.id}_${Date.now()}`;
    const summary = summarizeRecalcItems(targets);

    // 1. Save COMPLETE immutable backup BEFORE modifying any order row
    const rawBackupRows = targets.map((t) => {
      const r = rawById.get(t.order_id)!;
      return {
        id: r.id,
        order_code: r.order_code,
        client_id: r.client_id,
        client_name: r.client_name,
        courier_id: r.courier_id,
        courier_name: r.courier_name,
        status: r.status,
        is_paid: r.is_paid,
        zone_name: r.zone_name,
        base_amount: r.base_amount,
        return_amount: r.return_amount,
        full_amount: r.full_amount,
        full_extra_percent: r.full_extra_percent,
        total_amount: r.total_amount,
        courier_amount: r.courier_amount,
        admin_amount: r.admin_amount,
        courier_percent: r.courier_percent,
        admin_percent: r.admin_percent,
        pickup_address: r.pickup_address,
        pickup_neighborhood: r.pickup_neighborhood,
        pickup_city: r.pickup_city,
        delivery_address: r.delivery_address,
        delivery_neighborhood: r.delivery_neighborhood,
        delivery_city: r.delivery_city,
        has_return: r.has_return,
        is_full: r.is_full,
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    });

    const backupPayload = {
      id: backupId,
      client_id: client.id,
      client_name: client.full_name,
      client_reg_number: client.registration_number,
      payment_method: client.payment_method,
      zone_id: zone.id,
      zone_name: zone.name,
      note,
      filters: {
        includePaid: b.includePaid !== false,
        includeCancelled: b.includeCancelled === true,
        dateFrom: typeof b.dateFrom === 'string' ? b.dateFrom : '',
        dateTo: typeof b.dateTo === 'string' ? b.dateTo : '',
      },
      created_at: nowIso,
      created_by_id: req.user!.id,
      created_by_name: req.user!.full_name,
      restored_at: null as string | null,
      restored_by_name: null as string | null,
      summary,
      changes: targets,
      raw_backup_rows: rawBackupRows,
    };

    await setAppSecret(`${ORDER_RECALC_BACKUP_PREFIX}${backupId}`, JSON.stringify(backupPayload));

    // Update index for this client
    const indexKey = `${ORDER_RECALC_INDEX_PREFIX}${client.id}`;
    let existingIndex: any[] = [];
    try {
      const rawIdx = await getAppSecret(indexKey);
      if (rawIdx) {
        const parsed = JSON.parse(rawIdx);
        if (Array.isArray(parsed)) existingIndex = parsed;
      }
    } catch {
      existingIndex = [];
    }
    const indexEntry = {
      id: backupId,
      client_id: client.id,
      client_name: client.full_name,
      zone_id: zone.id,
      zone_name: zone.name,
      note,
      created_at: nowIso,
      created_by_name: req.user!.full_name,
      restored_at: null as string | null,
      restored_by_name: null as string | null,
      orders_count: summary.orders_count,
      old_total: summary.old_total,
      new_total: summary.new_total,
      diff_total: summary.diff_total,
      old_courier_total: summary.old_courier_total,
      new_courier_total: summary.new_courier_total,
      diff_courier_total: summary.diff_courier_total,
    };
    await setAppSecret(indexKey, JSON.stringify([indexEntry, ...existingIndex].slice(0, 50)));

    // 2. Apply updates atomically inside a single database transaction (ONLY this client's orders)
    await db.transaction(async (tx) => {
      for (const item of targets) {
        await tx
          .update(orders)
          .set({
            base_amount: item.new_base_amount,
            return_amount: item.new_return_amount,
            full_amount: item.new_full_amount,
            full_extra_percent: item.full_extra_percent,
            total_amount: item.new_total_amount,
            courier_amount: item.new_courier_amount,
            admin_amount: item.new_admin_amount,
            zone_name: item.new_zone_name,
            updated_at: nowIso,
          })
          .where(and(eq(orders.id, item.order_id), eq(orders.client_id, client.id)));

        await tx.insert(orderHistory).values({
          order_id: item.order_id,
          order_code: item.order_code,
          event_type: 'price_recalculated',
          actor_id: req.user!.id,
          actor_name: req.user!.full_name,
          actor_role: 'admin',
          details: `Recálculo pela tabela "${zone.name}" (backup ${backupId}): Total R$ ${item.old_total_amount.toFixed(2)} → R$ ${item.new_total_amount.toFixed(2)} (${item.diff_total >= 0 ? '+' : ''}R$ ${item.diff_total.toFixed(2)}) | Motoboy R$ ${item.old_courier_amount.toFixed(2)} → R$ ${item.new_courier_amount.toFixed(2)} | Central R$ ${item.old_admin_amount.toFixed(2)} → R$ ${item.new_admin_amount.toFixed(2)}${item.old_zone_name && item.old_zone_name !== item.new_zone_name ? ` | Tabela "${item.old_zone_name}" → "${item.new_zone_name}"` : ''}${note ? ` | Obs: ${note}` : ''}`,
          created_at: nowIso,
        });
      }

      await tx.insert(orderHistory).values({
        order_id: null,
        order_code: client.registration_number,
        event_type: 'price_recalculated_batch',
        actor_id: req.user!.id,
        actor_name: req.user!.full_name,
        actor_role: 'admin',
        details: `Acerto em lote do cliente ${client.full_name} pela tabela "${zone.name}" (backup ${backupId}): ${targets.length} corrida(s) atualizada(s) · Total R$ ${summary.old_total.toFixed(2)} → R$ ${summary.new_total.toFixed(2)} (${summary.diff_total >= 0 ? '+' : ''}R$ ${summary.diff_total.toFixed(2)})${note ? ` · Obs: ${note}` : ''}`,
        created_at: nowIso,
      });
    });

    broadcastSse('orders_updated', { clientId: client.id }, (c) => c.role === 'admin' || c.userId === client.id);
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ ok: true, backup: backupPayload });
  })
);

app.get(
  '/api/admin/clients/:id/recalculate-orders/backups',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const clientId = Number(req.params.id);
    if (!Number.isInteger(clientId) || clientId <= 0) {
      res.status(400).json({ error: 'ID do cliente inválido.' });
      return;
    }
    try {
      const rawIdx = await getAppSecret(`${ORDER_RECALC_INDEX_PREFIX}${clientId}`);
      const list = rawIdx ? JSON.parse(rawIdx) : [];
      res.json({ backups: Array.isArray(list) ? list : [] });
    } catch {
      res.json({ backups: [] });
    }
  })
);

app.get(
  '/api/admin/clients/:id/recalculate-orders/backups/:backupId',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const clientId = Number(req.params.id);
    const backupId = String(req.params.backupId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!Number.isInteger(clientId) || clientId <= 0 || !backupId) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const raw = await getAppSecret(`${ORDER_RECALC_BACKUP_PREFIX}${backupId}`);
    if (!raw) {
      res.status(404).json({ error: 'Backup não encontrado.' });
      return;
    }
    const parsed = JSON.parse(raw);
    if (Number(parsed.client_id) !== clientId) {
      res.status(403).json({ error: 'Backup não pertence a este cliente.' });
      return;
    }
    res.json({ backup: parsed });
  })
);

app.post(
  '/api/admin/clients/:id/recalculate-orders/backups/:backupId/restore',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const clientId = Number(req.params.id);
    const backupId = String(req.params.backupId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!Number.isInteger(clientId) || clientId <= 0 || !backupId) {
      res.status(400).json({ error: 'Parâmetros inválidos.' });
      return;
    }
    const raw = await getAppSecret(`${ORDER_RECALC_BACKUP_PREFIX}${backupId}`);
    if (!raw) {
      res.status(404).json({ error: 'Backup não encontrado.' });
      return;
    }
    const backup = JSON.parse(raw);
    if (Number(backup.client_id) !== clientId) {
      res.status(403).json({ error: 'Backup não pertence a este cliente.' });
      return;
    }
    if (backup.restored_at) {
      res.status(400).json({ error: 'Este backup já foi restaurado anteriormente.' });
      return;
    }

    const rowsToRestore: any[] = Array.isArray(backup.raw_backup_rows) ? backup.raw_backup_rows : [];
    const nowIso = new Date().toISOString();

    await db.transaction(async (tx) => {
      for (const r of rowsToRestore) {
        await tx
          .update(orders)
          .set({
            base_amount: Number(r.base_amount || 0),
            return_amount: Number(r.return_amount || 0),
            full_amount: Number(r.full_amount || 0),
            full_extra_percent: Number(r.full_extra_percent || 0),
            total_amount: Number(r.total_amount || 0),
            courier_amount: Number(r.courier_amount || 0),
            admin_amount: Number(r.admin_amount || 0),
            zone_name: String(r.zone_name || ''),
            updated_at: nowIso,
          })
          .where(and(eq(orders.id, Number(r.id)), eq(orders.client_id, clientId)));

        await tx.insert(orderHistory).values({
          order_id: Number(r.id),
          order_code: String(r.order_code || ''),
          event_type: 'price_recalc_restored',
          actor_id: req.user!.id,
          actor_name: req.user!.full_name,
          actor_role: 'admin',
          details: `Backup ${backupId} restaurado: Total voltou para R$ ${Number(r.total_amount || 0).toFixed(2)} | Motoboy R$ ${Number(r.courier_amount || 0).toFixed(2)}`,
          created_at: nowIso,
        });
      }
    });

    backup.restored_at = nowIso;
    backup.restored_by_name = req.user!.full_name;
    await setAppSecret(`${ORDER_RECALC_BACKUP_PREFIX}${backupId}`, JSON.stringify(backup));

    const indexKey = `${ORDER_RECALC_INDEX_PREFIX}${clientId}`;
    try {
      const rawIdx = await getAppSecret(indexKey);
      if (rawIdx) {
        const list = JSON.parse(rawIdx);
        if (Array.isArray(list)) {
          const updatedList = list.map((entry: any) =>
            entry.id === backupId
              ? { ...entry, restored_at: nowIso, restored_by_name: req.user!.full_name }
              : entry
          );
          await setAppSecret(indexKey, JSON.stringify(updatedList));
        }
      }
    } catch {
      // ignore index update failure
    }

    broadcastSse('orders_updated', { clientId }, (c) => c.role === 'admin' || c.userId === clientId);
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    res.json({ ok: true, restoredCount: rowsToRestore.length, backup });
  })
);

app.put(
  '/api/users/:id',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const targetId = Number(req.params.id);
    const rows = await db
      .select()
      .from(users)
      .where(and(eq(users.id, targetId), eq(users.is_deleted, 0)))
      .limit(1);
    const existing = rows[0];
    if (!existing) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }

    const b = req.body || {};

    if (req.user!.role !== 'admin') {
      if (req.user!.id !== targetId) {
        res.status(403).json({ error: 'Acesso negado.' });
        return;
      }
      const [updatedRow] = await db
        .update(users)
        .set({
          full_name: String(b.full_name ?? existing.full_name),
          phone: String(b.phone ?? existing.phone),
          address: String(b.address ?? existing.address),
          neighborhood: String(b.neighborhood ?? existing.neighborhood),
          city: String(b.city ?? existing.city),
        })
        .where(eq(users.id, targetId))
        .returning();
      const updated = sanitizeUser(updatedRow);
      res.json({ user: updated });
      return;
    }

    const newRole = b.role === 'courier' ? 'courier' : b.role === 'client' ? 'client' : existing.role;
    const newStatus = ['pending', 'approved', 'rejected'].includes(b.approval_status)
      ? b.approval_status
      : existing.approval_status;
    const rejectedAt =
      newStatus === 'rejected' ? existing.rejected_at || new Date().toISOString() : null;

    const newEmail = String(b.email ?? existing.email).trim().toLowerCase();
    if (newEmail !== existing.email.toLowerCase()) {
      const dupRows = await db
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(and(eq(sql`LOWER(${users.email})`, newEmail), eq(users.is_deleted, 0), ne(users.id, targetId)));
      if (isDualAccountEmail(newEmail)) {
        const sameRoleExists = dupRows.some((r) => r.role === newRole);
        if (sameRoleExists || dupRows.length >= 2) {
          res.status(409).json({ error: 'Este e-mail já está em uso nesta função.' });
          return;
        }
      } else if (dupRows.length > 0) {
        res.status(409).json({ error: 'Este e-mail já está em uso.' });
        return;
      }
    }

    let split = normalizeCourierSplit(existing.courier_percent, existing.admin_percent);
    if (b.courier_percent !== undefined || b.admin_percent !== undefined) {
      if (b.courier_percent !== undefined) {
        const cp = Number(b.courier_percent);
        if (Number.isNaN(cp) || cp < 0 || cp > 100) {
          res.status(400).json({ error: 'A porcentagem do motoboy deve estar entre 0% e 100%.' });
          return;
        }
      }
      if (b.admin_percent !== undefined) {
        const ap = Number(b.admin_percent);
        if (Number.isNaN(ap) || ap < 0 || ap > 100) {
          res.status(400).json({ error: 'A porcentagem da Central/Aplicativo deve estar entre 0% e 100%.' });
          return;
        }
      }
      if (b.courier_percent !== undefined && b.admin_percent !== undefined) {
        const totalPct = Number(b.courier_percent) + Number(b.admin_percent);
        if (Math.abs(totalPct - 100) > 0.05) {
          res.status(400).json({ error: 'As porcentagens do Motoboy e da Central devem somar exatamente 100%.' });
          return;
        }
      }
      split = normalizeCourierSplit(b.courier_percent, b.admin_percent);
    }

    const allPaymentMethods = [
      'a_vista',
      'dinheiro',
      'pix',
      'bloco_semanal',
      'bloco_quinzenal',
      'bloco_mensal',
    ];
    const periodicMethods = ['bloco_semanal', 'bloco_quinzenal', 'bloco_mensal'];
    const nextPaymentMethod =
      b.payment_method !== undefined && allPaymentMethods.includes(String(b.payment_method))
        ? String(b.payment_method)
        : existing.payment_method;

    let nextPaymentDueDate: string | null = null;
    if (newRole === 'client' && periodicMethods.includes(nextPaymentMethod)) {
      const rawDue =
        b.payment_due_date !== undefined
          ? String(b.payment_due_date || '').trim()
          : String(existing.payment_due_date || '').trim();
      if (!rawDue || !/^\d{4}-\d{2}-\d{2}$/.test(rawDue)) {
        if (newStatus === 'approved' || b.payment_method !== undefined || b.payment_due_date !== undefined) {
          res.status(400).json({
            error:
              'Informe uma data de vencimento válida para clientes com pagamento Semanal, Quinzenal ou Mensal.',
          });
          return;
        }
        nextPaymentDueDate = existing.payment_due_date || null;
      } else {
        nextPaymentDueDate = rawDue;
      }
    }

    const nextAddress = String(b.address ?? existing.address).trim();
    const nextNeighborhood = String(b.neighborhood ?? existing.neighborhood).trim();
    const nextCity = String(b.city ?? existing.city).trim() || 'Curitiba';
    let nextLat = existing.lat;
    let nextLng = existing.lng;
    if (newRole === 'courier') {
      // Couriers track exclusively via real GPS — never overwrite with home/office geocoding
      if (!existing.location_updated_at) {
        nextLat = null;
        nextLng = null;
      }
    } else {
      const addressChanged =
        nextAddress !== (existing.address || '').trim() ||
        nextNeighborhood !== (existing.neighborhood || '').trim() ||
        nextCity !== (existing.city || '').trim();
      const hasApproxOrFake = isApproximateOrFakeCoord(
        nextLat,
        nextLng,
        nextNeighborhood,
        nextAddress.length >= 3
      );
      if ((addressChanged || hasApproxOrFake) && (nextAddress || nextNeighborhood)) {
        const geo = await resolveAddressCoordinates({
          address: nextAddress,
          neighborhood: nextNeighborhood,
          city: nextCity,
        });
        if (geo.resolved && geo.lat != null && geo.lng != null) {
          nextLat = geo.lat;
          nextLng = geo.lng;
        } else if (addressChanged || hasApproxOrFake) {
          nextLat = null;
          nextLng = null;
        }
      }
    }

    const [freshRow] = await db
      .update(users)
      .set({
        email: newEmail,
        role: newRole,
        approval_status: newStatus,
        rejected_at: rejectedAt,
        full_name: String(b.full_name ?? existing.full_name),
        phone: String(b.phone ?? existing.phone),
        address: nextAddress,
        neighborhood: nextNeighborhood,
        city: nextCity,
        lat: nextLat,
        lng: nextLng,
        cpf: String(b.cpf ?? existing.cpf),
        cnpj: String(b.cnpj ?? existing.cnpj),
        rg: String(b.rg ?? existing.rg ?? ''),
        payment_method: nextPaymentMethod,
        payment_due_date: nextPaymentDueDate,
        assigned_zone_id:
          b.assigned_zone_id !== undefined
            ? b.assigned_zone_id
              ? Number(b.assigned_zone_id)
              : null
            : existing.assigned_zone_id,
        assigned_pix_slot:
          Number(b.assigned_pix_slot) === 3 ? 3 : Number(b.assigned_pix_slot) === 2 ? 2 : 1,
        plate: String(b.plate ?? existing.plate).toUpperCase(),
        vehicle_model: String(b.vehicle_model ?? existing.vehicle_model),
        internal_notes: String(b.internal_notes ?? existing.internal_notes ?? ''),
        courier_percent: split.courierPercent,
        admin_percent: split.adminPercent,
      })
      .where(eq(users.id, targetId))
      .returning();

    if (newRole === 'courier') {
      const openCourierOrders = await db
        .select({ id: orders.id, total_amount: orders.total_amount })
        .from(orders)
        .where(
          and(
            eq(orders.courier_id, targetId),
            eq(orders.is_deleted, 0),
            inArray(orders.status, ['waiting', 'accepted', 'collected', 'in_transit'])
          )
        );
      if (openCourierOrders.length > 0) {
        for (const ord of openCourierOrders) {
          const calc = computeSplitAmounts(Number(ord.total_amount || 0), split.courierPercent);
          await db
            .update(orders)
            .set({
              courier_percent: calc.courierPercent,
              admin_percent: calc.adminPercent,
              courier_amount: calc.courierAmount,
              admin_amount: calc.adminAmount,
            })
            .where(eq(orders.id, ord.id));
        }
        broadcastSse('orders_refresh', {});
      }
    }

    if (
      newRole === 'client' &&
      (b.preferred_courier_id !== undefined || b.blocked_courier_ids !== undefined)
    ) {
      const currentPrefs = await getClientCourierPrefs(targetId);
      await saveClientCourierPrefs(targetId, {
        preferred_courier_id:
          b.preferred_courier_id !== undefined
            ? b.preferred_courier_id
            : currentPrefs.preferred_courier_id,
        blocked_courier_ids:
          b.blocked_courier_ids !== undefined
            ? b.blocked_courier_ids
            : currentPrefs.blocked_courier_ids,
      });
    }

    const adminUpdated = await attachClientOverdueMetadata(sanitizeUser(freshRow, true));
    const publicUpdated = sanitizeUser(freshRow, false);
    broadcastSse('profile_updated', { user: adminUpdated }, (c) => c.role === 'admin');
    broadcastSse(
      'profile_updated',
      { user: publicUpdated },
      (c) => c.role !== 'admin' && c.userId === targetId
    );
    res.json({ user: adminUpdated });
  })
);

// Client Payments
app.get(
  '/api/client-payments',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    if (req.user!.role === 'client') {
      const rows = await db
        .select()
        .from(clientPayments)
        .where(eq(clientPayments.client_id, req.user!.id))
        .orderBy(desc(clientPayments.id));
      res.json({ payments: rows });
      return;
    }
    if (req.user!.role === 'admin') {
      const clientId = req.query.clientId ? Number(req.query.clientId) : null;
      const rows = clientId
        ? await db
            .select()
            .from(clientPayments)
            .where(eq(clientPayments.client_id, clientId))
            .orderBy(desc(clientPayments.id))
        : await db.select().from(clientPayments).orderBy(desc(clientPayments.id));
      res.json({ payments: rows });
      return;
    }
    res.status(403).json({ error: 'Acesso negado.' });
  })
);

app.post(
  '/api/client-payments',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const clientId = Number(req.body?.client_id);
    const amount = Number(req.body?.amount);
    const method = String(req.body?.method || 'pix');
    const note = String(req.body?.note || '').trim();

    if (!clientId || Number.isNaN(amount) || amount <= 0) {
      res.status(400).json({ error: 'Informe cliente e valor válido.' });
      return;
    }
    const nowIso = new Date().toISOString();
    const [created] = await db
      .insert(clientPayments)
      .values({
        client_id: clientId,
        amount,
        method,
        note,
        recorded_by: req.user!.id,
        created_at: nowIso,
      })
      .returning();

    await maybeAutoUnblockClient(clientId);
    broadcastSse('payment_recorded', { payment: created }, (c) => c.role === 'admin' || c.userId === clientId);
    res.status(201).json({ payment: created });
  })
);

// Self-service Profile Update (Client / Courier / Admin)
app.put(
  '/api/profile/me',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const me = req.user!;
    const rows = await db
      .select()
      .from(users)
      .where(and(eq(users.id, me.id), eq(users.is_deleted, 0)))
      .limit(1);
    const existing = rows[0];
    if (!existing) {
      res.status(404).json({ error: 'Usuário não encontrado.' });
      return;
    }

    const b = req.body || {};
    const photoData =
      b.photo_data !== undefined
        ? String(b.photo_data || '').slice(0, 750000)
        : existing.photo_data || '';

    const nextAddress = String(b.address ?? existing.address).trim();
    const nextNeighborhood = String(b.neighborhood ?? existing.neighborhood).trim();
    const nextCity = String(b.city ?? existing.city).trim() || 'Curitiba';
    let nextLat = existing.lat;
    let nextLng = existing.lng;
    if (existing.role === 'courier') {
      if (!existing.location_updated_at) {
        nextLat = null;
        nextLng = null;
      }
    } else {
      const addressChanged =
        nextAddress !== (existing.address || '').trim() ||
        nextNeighborhood !== (existing.neighborhood || '').trim() ||
        nextCity !== (existing.city || '').trim();
      const hasApproxOrFake = isApproximateOrFakeCoord(
        nextLat,
        nextLng,
        nextNeighborhood,
        nextAddress.length >= 3
      );
      if ((addressChanged || hasApproxOrFake) && (nextAddress || nextNeighborhood)) {
        const geo = await resolveAddressCoordinates({
          address: nextAddress,
          neighborhood: nextNeighborhood,
          city: nextCity,
        });
        if (geo.resolved && geo.lat != null && geo.lng != null) {
          nextLat = geo.lat;
          nextLng = geo.lng;
        } else if (addressChanged || hasApproxOrFake) {
          nextLat = null;
          nextLng = null;
        }
      }
    }

    const patch: Record<string, any> = {
      full_name: String(b.full_name ?? existing.full_name).trim() || existing.full_name,
      phone: String(b.phone ?? existing.phone).trim(),
      address: nextAddress,
      neighborhood: nextNeighborhood,
      city: nextCity,
      lat: nextLat,
      lng: nextLng,
      photo_data: photoData,
      pix_key: String(b.pix_key ?? existing.pix_key ?? '').trim().slice(0, 140),
    };

    if (existing.role === 'courier') {
      if (b.plate !== undefined) {
        patch.plate = String(b.plate || '').trim().toUpperCase().slice(0, 16);
      }
      if (b.vehicle_model !== undefined) {
        patch.vehicle_model = String(b.vehicle_model || '').trim().slice(0, 80);
      }
      if (b.assigned_zone_id !== undefined) {
        const zId = b.assigned_zone_id ? Number(b.assigned_zone_id) : null;
        if (zId) {
          const zRows = await db.select({ id: zones.id }).from(zones).where(eq(zones.id, zId)).limit(1);
          if (zRows.length === 0) {
            res.status(400).json({ error: 'Zona de atuação selecionada não existe.' });
            return;
          }
        }
        patch.assigned_zone_id = zId;
      }
      if (b.restrict_to_assigned_zone !== undefined) {
        const nextRestrict = b.restrict_to_assigned_zone ? 1 : 0;
        const effectiveZoneId =
          patch.assigned_zone_id !== undefined ? patch.assigned_zone_id : existing.assigned_zone_id;
        if (nextRestrict === 1 && !effectiveZoneId) {
          res.status(400).json({ error: 'Escolha sua zona de atuação antes de ativar o filtro por zona.' });
          return;
        }
        patch.restrict_to_assigned_zone = nextRestrict;
      }
    }

    if (b.new_password !== undefined && String(b.new_password).trim() !== '') {
      const currentPassword = String(b.current_password || '');
      const newPassword = String(b.new_password || '');
      if (!currentPassword || !verifyPassword(currentPassword, existing.password_hash)) {
        res.status(400).json({ error: 'Senha atual incorreta.' });
        return;
      }
      if (newPassword.length < 6 || newPassword.length > 128) {
        res.status(400).json({ error: 'A nova senha deve ter entre 6 e 128 caracteres.' });
        return;
      }
      patch.password_hash = hashPassword(newPassword);
    }

    const [updatedRow] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, me.id))
      .returning();

    const updated = sanitizeUser(updatedRow, me.role === 'admin');
    broadcastSse('profile_updated', { user: updated }, (c) => c.role === 'admin' || c.userId === me.id);
    res.json({ user: updated });
  })
);

// Favorite Addresses (Client / Any authenticated user)
app.get(
  '/api/favorite-addresses',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const rows = await db
      .select()
      .from(favoriteAddresses)
      .where(eq(favoriteAddresses.user_id, req.user!.id))
      .orderBy(asc(favoriteAddresses.id));
    res.json({ addresses: rows });
  })
);

app.post(
  '/api/favorite-addresses',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const b = req.body || {};
    const label = String(b.label || '').trim().slice(0, 60);
    const address = String(b.address || '').trim();
    if (!label || !address) {
      res.status(400).json({ error: 'Informe um nome (ex: Casa, Trabalho) e um endereço.' });
      return;
    }

    const [created] = await db
      .insert(favoriteAddresses)
      .values({
        user_id: req.user!.id,
        label,
        address,
        neighborhood: String(b.neighborhood || '').trim(),
        city: String(b.city || 'Curitiba').trim(),
        cep: String(b.cep || '').trim(),
        lat: b.lat != null && !Number.isNaN(Number(b.lat)) ? Number(b.lat) : null,
        lng: b.lng != null && !Number.isNaN(Number(b.lng)) ? Number(b.lng) : null,
        created_at: new Date().toISOString(),
      })
      .returning();

    res.status(201).json({ address: created });
  })
);

app.delete(
  '/api/favorite-addresses/:id',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = await db
      .select({ id: favoriteAddresses.id, user_id: favoriteAddresses.user_id })
      .from(favoriteAddresses)
      .where(eq(favoriteAddresses.id, id))
      .limit(1);
    if (!existing[0] || existing[0].user_id !== req.user!.id) {
      res.status(404).json({ error: 'Endereço favorito não encontrado.' });
      return;
    }
    await db.delete(favoriteAddresses).where(eq(favoriteAddresses.id, id));
    res.json({ ok: true });
  })
);

// Emergency / Urgent Help Alert (Client or Courier -> Central Siren + GPS + Push)
app.post(
  '/api/emergency-alert',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const u = req.user!;
    const rawType = String(req.body?.type || '').trim();
    const alertType =
      rawType === 'courier_help' || u.role === 'courier' ? 'courier_help' : 'client_emergency';
    const attemptType = alertType === 'courier_help' ? 'courier_help' : 'emergency';
    const lat = req.body?.lat != null && !Number.isNaN(Number(req.body.lat)) ? Number(req.body.lat) : u.lat;
    const lng = req.body?.lng != null && !Number.isNaN(Number(req.body.lng)) ? Number(req.body.lng) : u.lng;
    const orderId = req.body?.order_id ? Number(req.body.order_id) : null;
    const note = String(req.body?.message || '').trim().slice(0, 240);

    let orderCode = alertType === 'courier_help' ? 'AJUDA' : 'EMERGÊNCIA';
    if (orderId) {
      const oRows = await db
        .select({ id: orders.id, order_code: orders.order_code, client_id: orders.client_id, courier_id: orders.courier_id })
        .from(orders)
        .where(eq(orders.id, orderId))
        .limit(1);
      if (oRows[0] && (u.role === 'admin' || oRows[0].client_id === u.id || oRows[0].courier_id === u.id)) {
        orderCode = oRows[0].order_code;
      }
    }

    const nowIso = new Date().toISOString();
    const roleLabel = u.role === 'courier' ? 'Motoboy' : u.role === 'client' ? 'Cliente' : 'Central';
    const whoLabel = `${u.full_name} (${u.registration_number})${u.phone ? ` · ${u.phone}` : ''}`;
    const gpsPart =
      lat != null && lng != null ? `GPS: ${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}` : 'GPS indisponível';
    const fullMsg = `${
      alertType === 'courier_help' ? '🆘 PEDIDO DE AJUDA DO MOTOBOY' : '🚨 ALERTA DE EMERGÊNCIA DO CLIENTE'
    } — ${roleLabel}: ${whoLabel}${orderId ? ` · Corrida ${orderCode}` : ''} · ${gpsPart}${
      note ? ` · "${note}"` : ''
    }`;

    const [alertRow] = await db
      .insert(securityAlerts)
      .values({
        alert_type: alertType,
        who_label: whoLabel,
        attempt_type: attemptType,
        message: fullMsg,
        is_acknowledged: 0,
        created_at: nowIso,
      })
      .returning();

    await recordOrderHistory({
      orderId,
      orderCode,
      eventType: 'security_alert',
      actorId: u.id,
      actorName: u.full_name,
      actorRole: u.role,
      details: fullMsg,
      createdAt: nowIso,
    });

    broadcastSse('security_alert', { alert: alertRow }, (c) => c.role === 'admin');
    broadcastSse('history_updated', {}, (c) => c.role === 'admin');
    broadcastWsEvent({ type: 'security_alert', alert: alertRow }, (c) => c.role === 'admin');

    const adminTargets = await getAdminPushTargetIds();
    await sendPushToUsers(adminTargets, {
      title: alertType === 'courier_help' ? '🆘 Motoboy pediu ajuda!' : '🚨 EMERGÊNCIA no Super Express!',
      body: `${whoLabel} · ${gpsPart}`,
      orderId: orderId ?? undefined,
      urgent: true,
      soundMode: 'loud',
      targetRole: 'admin',
      eventType: 'emergency_alert',
      tag: `emergency-${alertRow.id}`,
    }).catch(() => {});

    res.status(201).json({ alert: alertRow });
  })
);

// Notices
app.get(
  '/api/notices',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const u = req.user!;
    if (u.role === 'admin') {
      const rows = await db.select().from(notices).orderBy(desc(notices.id)).limit(50);
      const noticeIds = rows.map((n) => n.id);
      const readsByNotice = new Map<
        number,
        Array<{
          user_id: number;
          full_name: string;
          registration_number: string;
          role: string;
          read_at: string;
        }>
      >();
      if (noticeIds.length > 0) {
        const readRows = await db
          .select({
            notice_id: noticeReads.notice_id,
            user_id: noticeReads.user_id,
            read_at: noticeReads.read_at,
            full_name: users.full_name,
            registration_number: users.registration_number,
            role: users.role,
          })
          .from(noticeReads)
          .innerJoin(users, eq(noticeReads.user_id, users.id))
          .where(inArray(noticeReads.notice_id, noticeIds));
        for (const r of readRows) {
          const list = readsByNotice.get(r.notice_id) || [];
          list.push({
            user_id: r.user_id,
            full_name: r.full_name,
            registration_number: r.registration_number,
            role: r.role,
            read_at: r.read_at,
          });
          readsByNotice.set(r.notice_id, list);
        }
      }
      res.json({
        notices: rows.map((n) => ({
          ...n,
          reads: readsByNotice.get(n.id) || [],
        })),
      });
      return;
    }
    const targetRoleGroup = u.role === 'client' ? 'all_clients' : 'all_couriers';
    const noticeRows = await db
      .select()
      .from(notices)
      .where(
        or(
          eq(notices.target_type, 'all'),
          eq(notices.target_type, targetRoleGroup),
          eq(notices.target_user_id, u.id)
        )
      )
      .orderBy(desc(notices.id))
      .limit(30);

    const readRows = await db
      .select({ notice_id: noticeReads.notice_id })
      .from(noticeReads)
      .where(eq(noticeReads.user_id, u.id));
    const readSet = new Set(readRows.map((r) => r.notice_id));

    res.json({
      notices: noticeRows.map((n) => ({
        ...n,
        is_read: readSet.has(n.id) ? 1 : 0,
      })),
    });
  })
);

app.post(
  '/api/notices',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const title = String(req.body?.title || 'Aviso da Central').trim();
    const message = String(req.body?.message || '').trim();
    const targetType = String(req.body?.target_type || 'all');
    const targetUserId = req.body?.target_user_id ? Number(req.body.target_user_id) : null;

    if (!message) {
      res.status(400).json({ error: 'Escreva a mensagem do aviso.' });
      return;
    }
    const validTargets = ['all', 'all_clients', 'all_couriers', 'client', 'courier'];
    if (!validTargets.includes(targetType)) {
      res.status(400).json({ error: 'Destinatário inválido.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const [notice] = await db
      .insert(notices)
      .values({
        title,
        message,
        target_type: targetType,
        target_user_id: targetUserId,
        sender_id: req.user!.id,
        created_at: nowIso,
      })
      .returning();

    broadcastSse('notice_created', { notice }, (c) => {
      if (c.role === 'admin') return true;
      if (targetType === 'all') return true;
      if (targetType === 'all_clients' && c.role === 'client') return true;
      if (targetType === 'all_couriers' && c.role === 'courier') return true;
      if ((targetType === 'client' || targetType === 'courier') && c.userId === targetUserId) return true;
      return false;
    });

    let pushTargetIds: number[] = [];
    if (targetType === 'all') {
      const rows = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            ne(users.role, 'admin'),
            eq(users.approval_status, 'approved'),
            eq(users.is_deleted, 0),
            eq(users.is_blocked, 0)
          )
        );
      pushTargetIds = rows.map((r) => r.id);
    } else if (targetType === 'all_clients') {
      const rows = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.role, 'client'),
            eq(users.approval_status, 'approved'),
            eq(users.is_deleted, 0),
            eq(users.is_blocked, 0)
          )
        );
      pushTargetIds = rows.map((r) => r.id);
    } else if (targetType === 'all_couriers') {
      const rows = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.role, 'courier'),
            eq(users.approval_status, 'approved'),
            eq(users.is_deleted, 0),
            eq(users.is_blocked, 0)
          )
        );
      pushTargetIds = rows.map((r) => r.id);
    } else if (targetUserId) {
      pushTargetIds = [targetUserId];
    }

    await sendPushToUsers(pushTargetIds, {
      title: notice.title || 'Motoboy — Aviso da Central',
      body: notice.message,
      urgent: true,
      soundMode: 'soft',
      eventType: 'notice_created',
      tag: `notice-${notice.id}`,
    }).catch(() => {});

    res.status(201).json({ notice });
  })
);

app.post(
  '/api/notices/:id/read',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const noticeId = Number(req.params.id);
    await db
      .insert(noticeReads)
      .values({
        notice_id: noticeId,
        user_id: req.user!.id,
        read_at: new Date().toISOString(),
      })
      .onConflictDoNothing();
    res.json({ ok: true });
  })
);

// Settings & Admin Password Change
app.put(
  '/api/settings',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const b = req.body || {};
    const existing = await getSettingsRow();

    const fixedReturnFee =
      b.fixed_return_fee !== undefined && !Number.isNaN(Number(b.fixed_return_fee))
        ? Math.max(0, Number(b.fixed_return_fee))
        : Number(existing.fixed_return_fee ?? 7.0);
    const outOfTableKmRate =
      b.out_of_table_km_rate !== undefined && !Number.isNaN(Number(b.out_of_table_km_rate))
        ? Math.max(0, Number(b.out_of_table_km_rate))
        : Number(existing.out_of_table_km_rate ?? 2.25);

    const rawRingtone = b.ringtone_id ? String(b.ringtone_id).trim() : '';
    const ringtoneId = /^[a-z0-9_]{2,40}$/.test(rawRingtone)
      ? rawRingtone
      : String(existing.ringtone_id || 'sirene_express');

    await db
      .update(settingsTable)
      .set({
        company_name: String(b.company_name ?? existing.company_name),
        company_phone: String(b.company_phone ?? existing.company_phone),
        pix_key_1: String(b.pix_key_1 ?? existing.pix_key_1),
        pix_key_1_label: String(b.pix_key_1_label ?? existing.pix_key_1_label),
        pix_key_2: String(b.pix_key_2 ?? existing.pix_key_2),
        pix_key_2_label: String(b.pix_key_2_label ?? existing.pix_key_2_label),
        pix_key_3: String(b.pix_key_3 ?? existing.pix_key_3 ?? ''),
        pix_key_3_label: String(b.pix_key_3_label ?? existing.pix_key_3_label ?? 'Chave PIX 3'),
        full_extra_percent: Number(b.full_extra_percent ?? existing.full_extra_percent),
        default_cancel_fee: Number(b.default_cancel_fee ?? existing.default_cancel_fee),
        fixed_return_fee: fixedReturnFee,
        out_of_table_km_rate: outOfTableKmRate,
        ringtone_id: ringtoneId,
      })
      .where(eq(settingsTable.id, 1));

    invalidateSettingsCache();
    const settings = await getSettingsRow();
    broadcastSse('settings_updated', { settings });
    res.json({ settings });
  })
);

app.get(
  '/api/ringtone/custom',
  wrap(async (_req, res) => {
    const rec = await getCustomRingtoneRecord();
    if (!rec) {
      res.status(404).json({ error: 'Nenhum som personalizado configurado.' });
      return;
    }
    const buf = Buffer.from(rec.base64, 'base64');
    res.setHeader('Content-Type', rec.mimeType);
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.send(buf);
  })
);

app.put(
  '/api/settings/custom-ringtone',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const rawDataUrl = String(req.body?.dataUrl || '').trim();
    const rawName = String(req.body?.name || 'som-personalizado.mp3')
      .replace(/[^\w.\-() ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100);
    const name = rawName || 'som-personalizado.mp3';

    const match = rawDataUrl.match(/^data:(audio\/[a-zA-Z0-9.+-]+|application\/ogg);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
      res.status(400).json({ error: 'Arquivo de áudio inválido. Envie um arquivo MP3, WAV, OGG ou M4A.' });
      return;
    }

    const mimeType = match[1].toLowerCase();
    const base64Clean = match[2].replace(/\s+/g, '');
    const buf = Buffer.from(base64Clean, 'base64');
    if (buf.length < 128) {
      res.status(400).json({ error: 'Arquivo de áudio vazio ou corrompido.' });
      return;
    }
    if (buf.length > 3 * 1024 * 1024) {
      res.status(400).json({ error: 'O arquivo de som deve ter no máximo 3 MB.' });
      return;
    }

    const updatedAt = new Date().toISOString();
    const record: CustomRingtoneRecord = {
      name,
      mimeType,
      base64: base64Clean,
      updatedAt,
    };

    await setAppSecret('custom_ringtone_audio', JSON.stringify(record));
    cachedCustomRingtone = record;
    invalidateSettingsCache();

    const settings = await getSettingsRow();
    broadcastSse('settings_updated', { settings });
    res.json({ settings });
  })
);

app.delete(
  '/api/settings/custom-ringtone',
  requireAuth,
  requireRole('admin'),
  wrap(async (_req, res) => {
    await setAppSecret('custom_ringtone_audio', '');
    cachedCustomRingtone = null;
    invalidateSettingsCache();
    const settings = await getSettingsRow();
    broadcastSse('settings_updated', { settings });
    res.json({ settings });
  })
);

app.post(
  '/api/admin/change-password',
  requireAuth,
  requireRole('admin'),
  wrap(async (req: AuthedRequest, res) => {
    const currentPassword = String(req.body?.current_password || '');
    const newPassword = String(req.body?.new_password || '');
    if (!currentPassword || newPassword.length < 6) {
      res.status(400).json({ error: 'Informe a senha atual e uma nova senha com ao menos 6 caracteres.' });
      return;
    }
    const rows = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
    const adminRow = rows[0];
    if (!adminRow || !verifyPassword(currentPassword, adminRow.password_hash)) {
      res.status(401).json({ error: 'Senha atual incorreta.' });
      return;
    }
    await db
      .update(users)
      .set({ password_hash: hashPassword(newPassword) })
      .where(eq(users.id, req.user!.id));
    res.json({ ok: true, message: 'Senha da Central atualizada com sucesso.' });
  })
);

// Admin PostgreSQL Backups (JSON snapshots)
function listBackupFiles() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => /^super_express_\d{4}-\d{2}-\d{2}\.(json|db)$/.test(f))
    .sort()
    .reverse()
    .map((filename) => {
      const stat = fs.statSync(path.join(BACKUP_DIR, filename));
      return {
        filename,
        size_bytes: stat.size,
        created_at: stat.mtime.toISOString(),
      };
    });
}

app.get('/api/admin/backups', requireAuth, requireRole('admin'), (_req, res) => {
  res.json({ backups: listBackupFiles() });
});

app.post(
  '/api/admin/backups/run',
  requireAuth,
  requireRole('admin'),
  wrap(async (_req, res) => {
    try {
      const result = await runDailyBackup(true);
      res.json({ ok: true, filename: result.filename, backups: listBackupFiles() });
    } catch (err) {
      console.error('Manual backup error:', err);
      res.status(500).json({ error: 'Falha ao gerar backup do banco de dados.' });
    }
  })
);

app.get('/api/admin/backups/:filename', requireAuth, requireRole('admin'), (req, res) => {
  const filename = String(req.params.filename || '').trim();
  if (!/^super_express_\d{4}-\d{2}-\d{2}\.(json|db)$/.test(filename)) {
    res.status(400).json({ error: 'Nome de backup inválido.' });
    return;
  }
  const resolved = path.resolve(BACKUP_DIR, filename);
  if (!resolved.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'Arquivo de backup não encontrado.' });
    return;
  }
  res.download(resolved, filename);
});

let lastWeeklyCleanupCheckMs = 0;
const WEEKLY_CLEANUP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const LOG_RETENTION_30D_MS = 30 * 24 * 60 * 60 * 1000;

const ORDER_TRASH_RETENTION_DAYS = 30;
const ORDER_TRASH_RETENTION_MS = ORDER_TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const ORDER_TRASH_MAX_ITEMS = 500;
let lastTrashPurgeCheckMs = 0;

async function permanentlyDeleteOrdersByIds(orderIds: number[]): Promise<void> {
  if (orderIds.length === 0) return;
  const secretKeys = orderIds.map((id) => `order_dispatch:${id}`);
  await db.delete(appSecrets).where(inArray(appSecrets.key, secretKeys)).catch(() => {});
  await db.delete(orders).where(inArray(orders.id, orderIds));
}

async function purgeExpiredTrashOrders(force = false): Promise<number> {
  const nowMs = Date.now();
  if (!force && nowMs - lastTrashPurgeCheckMs < 30 * 60 * 1000) return 0;
  lastTrashPurgeCheckMs = nowMs;

  const deletedRows = await db
    .select({
      id: orders.id,
      deleted_at: orders.deleted_at,
      updated_at: orders.updated_at,
      created_at: orders.created_at,
    })
    .from(orders)
    .where(eq(orders.is_deleted, 1));

  if (deletedRows.length === 0) return 0;

  const cutoffMs = nowMs - ORDER_TRASH_RETENTION_MS;
  const withTime = deletedRows.map((r) => {
    const rawTs = r.deleted_at || r.updated_at || r.created_at || '';
    const tsMs = rawTs ? new Date(rawTs).getTime() : NaN;
    return {
      id: Number(r.id),
      tsMs: Number.isNaN(tsMs) ? 0 : tsMs,
    };
  });

  // Sort oldest first
  withTime.sort((a, b) => a.tsMs - b.tsMs || a.id - b.id);

  const expiredSet = new Set<number>();
  for (const item of withTime) {
    if (item.tsMs > 0 && item.tsMs < cutoffMs) {
      expiredSet.add(item.id);
    }
  }

  // If trash still exceeds ORDER_TRASH_MAX_ITEMS, purge oldest remaining rows to make room for new ones
  const remaining = withTime.filter((item) => !expiredSet.has(item.id));
  if (remaining.length > ORDER_TRASH_MAX_ITEMS) {
    const excessCount = remaining.length - ORDER_TRASH_MAX_ITEMS;
    for (let i = 0; i < excessCount; i++) {
      expiredSet.add(remaining[i].id);
    }
  }

  const idsToPurge = Array.from(expiredSet);
  if (idsToPurge.length > 0) {
    await permanentlyDeleteOrdersByIds(idsToPurge);
  }
  return idsToPurge.length;
}

async function runWeeklyMaintenanceIfDue(): Promise<void> {
  const nowMs = Date.now();
  if (nowMs - lastWeeklyCleanupCheckMs < 60 * 60 * 1000) return;
  lastWeeklyCleanupCheckMs = nowMs;

  const lastCleanupIso = await getAppSecret('last_weekly_cleanup_at');
  if (lastCleanupIso) {
    const lastMs = new Date(lastCleanupIso).getTime();
    if (!Number.isNaN(lastMs) && nowMs - lastMs < WEEKLY_CLEANUP_INTERVAL_MS) {
      return;
    }
  }

  const cutoffMs = nowMs - LOG_RETENTION_30D_MS;
  const cutoffIso = new Date(cutoffMs).toISOString();

  await Promise.allSettled([
    db.delete(orderHistory).where(lt(orderHistory.created_at, cutoffIso)),
    db.delete(revokedTokens).where(lt(revokedTokens.expires_at, nowMs)),
    db.delete(authAttempts).where(lt(authAttempts.created_at_ms, cutoffMs)),
    db
      .delete(securityAlerts)
      .where(and(eq(securityAlerts.is_acknowledged, 1), lt(securityAlerts.created_at, cutoffIso))),
  ]);
  await setAppSecret('last_weekly_cleanup_at', new Date(nowMs).toISOString());
}

// Background Automation Loop (15s tick, non-overlapping)
let automationRunning = false;
setInterval(() => {
  if (automationRunning) return;
  automationRunning = true;
  (async () => {
    try {
      await ensureDatabaseInitialized();
      await cleanupExpiredRejectedRegistrations();
      await enforce15DayOverdueBlocks();
      await runWeeklyMaintenanceIfDue();
      await purgeExpiredTrashOrders();

      const nowMs = Date.now();
      const fiveMinAgo = new Date(nowMs - 5 * 60 * 1000).toISOString();
      const repeatCutOffIso = new Date(nowMs - 20 * 1000).toISOString();

      const scheduledOrders = await db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.is_deleted, 0),
            eq(orders.status, 'waiting'),
            eq(orders.is_scheduled, 1),
            eq(orders.schedule_opened, 0)
          )
        );

      for (const raw of scheduledOrders) {
        if (!raw.scheduled_for) continue;
        const schedMs = new Date(raw.scheduled_for).getTime();
        if (Number.isNaN(schedMs)) continue;
        const diffMin = (schedMs - nowMs) / 60000;
        const nowIso = new Date().toISOString();

        if (diffMin <= 0) {
          const [updRow] = await db
            .update(orders)
            .set({
              schedule_opened: 1,
              schedule_notified_60: 1,
              schedule_notified_40: 1,
              schedule_notified_20: 1,
              last_alert_at: nowIso,
              updated_at: nowIso,
            })
            .where(eq(orders.id, raw.id))
            .returning();
          await saveOrderDispatch(raw.id, {
            notified_couriers: [],
            wave_last_expanded_at: nowIso,
          }).catch(() => {});
          let opened = await hydrateOrder(updRow);
          opened = await offerOrderToLowestAccumulatedCourier(opened);
          await recordOrderHistory({
            orderId: opened.id,
            orderCode: opened.order_code,
            eventType: 'scheduled_alert',
            actorName: 'Sistema',
            actorRole: 'admin',
            details: `Horário marcado chegou (${new Date(raw.scheduled_for).toLocaleString('pt-BR')}) — corrida aberta como disponível`,
            createdAt: nowIso,
          });
          const [adminTargets, courierTargets] = await Promise.all([
            getAdminPushTargetIds(),
            getEligibleCourierPushTargetIds(opened),
          ]);
          broadcastSse(
            'scheduled_opened',
            { order: opened },
            (c) => c.role === 'admin' || (c.role === 'courier' && courierTargets.includes(c.userId))
          );
          sendPushToUsers(
            [...adminTargets, ...courierTargets],
            buildRidePushPayload(opened, {
              prefix: 'Agendada aberta agora!',
              soundMode: 'loud',
              targetRole: 'staff',
              eventType: 'scheduled_opened',
            })
          ).catch(() => {});
          if (courierTargets.length > 0) {
            notifyCouriersWhatsAppForOrder({
              order: opened,
              targetCourierIds: courierTargets,
              reason: 'agendada_aberta',
            }).catch(() => {});
          }
        } else if (diffMin <= 20 && raw.schedule_notified_20 === 0) {
          const [updRow] = await db
            .update(orders)
            .set({
              schedule_notified_20: 1,
              schedule_notified_40: 1,
              schedule_notified_60: 1,
              updated_at: nowIso,
            })
            .where(eq(orders.id, raw.id))
            .returning();
          const order = await hydrateOrder(updRow);
          await recordOrderHistory({
            orderId: order.id,
            orderCode: order.order_code,
            eventType: 'scheduled_alert',
            actorName: 'Sistema',
            actorRole: 'admin',
            details: `Aviso: faltam 20 minutos para a corrida agendada (${order.order_code})`,
            createdAt: nowIso,
          });
          const [adminTargets, courierTargets] = await Promise.all([
            getAdminPushTargetIds(),
            getEligibleCourierPushTargetIds(order),
          ]);
          broadcastSse(
            'scheduled_reminder',
            {
              order,
              minutesLeft: 20,
              message: `Faltam 20 minutos para a corrida agendada ${order.order_code}!`,
            },
            (c) => c.role === 'admin' || (c.role === 'courier' && courierTargets.includes(c.userId))
          );
          sendPushToUsers([...adminTargets, ...courierTargets], {
            title: '🚨 SIRENE: Corrida Agendada — Super Express!',
            body: `Faltam 20 minutos para a corrida agendada ${order.order_code}!`,
            orderId: order.id,
            urgent: true,
            soundMode: 'loud',
            targetRole: 'staff',
            eventType: 'scheduled_reminder',
            isScheduled: true,
            isSiren: true,
            tag: `sched-${order.id}-20`,
          }).catch(() => {});
        } else if (diffMin <= 40 && raw.schedule_notified_40 === 0) {
          const [updRow] = await db
            .update(orders)
            .set({ schedule_notified_40: 1, schedule_notified_60: 1, updated_at: nowIso })
            .where(eq(orders.id, raw.id))
            .returning();
          const order = await hydrateOrder(updRow);
          await recordOrderHistory({
            orderId: order.id,
            orderCode: order.order_code,
            eventType: 'scheduled_alert',
            actorName: 'Sistema',
            actorRole: 'admin',
            details: `Aviso: faltam 40 minutos para a corrida agendada (${order.order_code})`,
            createdAt: nowIso,
          });
          const [adminTargets, courierTargets] = await Promise.all([
            getAdminPushTargetIds(),
            getEligibleCourierPushTargetIds(order),
          ]);
          broadcastSse(
            'scheduled_reminder',
            {
              order,
              minutesLeft: 40,
              message: `Faltam 40 minutos para a corrida agendada ${order.order_code}!`,
            },
            (c) => c.role === 'admin' || (c.role === 'courier' && courierTargets.includes(c.userId))
          );
          sendPushToUsers([...adminTargets, ...courierTargets], {
            title: '🚨 SIRENE: Corrida Agendada — Super Express!',
            body: `Faltam 40 minutos para a corrida agendada ${order.order_code}!`,
            orderId: order.id,
            urgent: true,
            soundMode: 'loud',
            targetRole: 'staff',
            eventType: 'scheduled_reminder',
            isScheduled: true,
            isSiren: true,
            tag: `sched-${order.id}-40`,
          }).catch(() => {});
        } else if (diffMin <= 60 && raw.schedule_notified_60 === 0) {
          const [updRow] = await db
            .update(orders)
            .set({ schedule_notified_60: 1, updated_at: nowIso })
            .where(eq(orders.id, raw.id))
            .returning();
          const order = await hydrateOrder(updRow);
          await recordOrderHistory({
            orderId: order.id,
            orderCode: order.order_code,
            eventType: 'scheduled_alert',
            actorName: 'Sistema',
            actorRole: 'admin',
            details: `Aviso: falta 1 hora para a corrida agendada (${order.order_code})`,
            createdAt: nowIso,
          });
          const [adminTargets, courierTargets] = await Promise.all([
            getAdminPushTargetIds(),
            getEligibleCourierPushTargetIds(order),
          ]);
          broadcastSse(
            'scheduled_reminder',
            {
              order,
              minutesLeft: 60,
              message: `Falta 1 hora para a corrida agendada ${order.order_code}!`,
            },
            (c) => c.role === 'admin' || (c.role === 'courier' && courierTargets.includes(c.userId))
          );
          sendPushToUsers([...adminTargets, ...courierTargets], {
            title: '🚨 SIRENE: Corrida Agendada — Super Express!',
            body: `Falta 1 hora para a corrida agendada ${order.order_code}!`,
            orderId: order.id,
            urgent: true,
            soundMode: 'loud',
            targetRole: 'staff',
            eventType: 'scheduled_reminder',
            isScheduled: true,
            isSiren: true,
            tag: `sched-${order.id}-60`,
          }).catch(() => {});
        }
      }

      const waitingRows = await db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.is_deleted, 0),
            eq(orders.status, 'waiting'),
            or(eq(orders.is_scheduled, 0), eq(orders.schedule_opened, 1))
          )
        );
      const waitingOrders = await hydrateOrders(waitingRows);

      const onlineCouriers = await getOnlineApprovedCouriers();

      for (const order of waitingOrders) {
        // Legacy/in-flight 'auto' or unassigned orders open into progressive wave mode starting from the single closest courier
        if (order.assignment_type === 'auto' || (!order.assignment_type && !order.courier_id)) {
          const nowIso = new Date().toISOString();
          const defaultAmounts = computeSplitAmounts(Number(order.total_amount || 0), 75);
          const [releasedRow] = await db
            .update(orders)
            .set({
              status: 'waiting',
              courier_id: null,
              courier_name: null,
              assignment_type: 'open',
              assigned_at: null,
              ...(order.assignment_type === 'auto'
                ? {
                    courier_percent: defaultAmounts.courierPercent,
                    admin_percent: defaultAmounts.adminPercent,
                    courier_amount: defaultAmounts.courierAmount,
                    admin_amount: defaultAmounts.adminAmount,
                  }
                : {}),
              last_alert_at: nowIso,
              updated_at: nowIso,
            })
            .where(and(eq(orders.id, order.id), eq(orders.status, 'waiting')))
            .returning();
          if (releasedRow) {
            const hydratedReleased = await hydrateOrder(releasedRow);
            const { updatedOrder, addedCourier } = await addNextClosestCourierToWave(
              hydratedReleased,
              onlineCouriers
            );
            if (addedCourier) {
              const targetIds = [addedCourier.id];
              broadcastSse(
                'order_created',
                { order: updatedOrder },
                (c) => c.role === 'courier' && targetIds.includes(c.userId)
              );
              sendPushToUsers(
                targetIds,
                buildRidePushPayload(updatedOrder, {
                  prefix: 'Nova corrida disponível!',
                  soundMode: 'loud',
                  targetRole: 'courier',
                  eventType: 'order_created',
                })
              ).catch(() => {});
              notifyCouriersWhatsAppForOrder({
                order: updatedOrder,
                targetCourierIds: targetIds,
                reason: 'fila_proximidade',
              }).catch(() => {});
            }
            broadcastSse('order_updated', { order: updatedOrder }, (c) => c.role === 'admin');
            continue;
          }
        }

        if (
          order.wait_3m_notified === 0 &&
          nowMs - new Date(order.created_at).getTime() >= 3 * 60 * 1000
        ) {
          const nowIso = new Date().toISOString();
          const [upd3m] = await db
            .update(orders)
            .set({ wait_3m_notified: 1, updated_at: nowIso })
            .where(and(eq(orders.id, order.id), eq(orders.status, 'waiting'), eq(orders.wait_3m_notified, 0)))
            .returning();
          if (upd3m) {
            const hydrated3m = await hydrateOrder(upd3m);
            broadcastSse('order_updated', { order: hydrated3m });
          }
        }

        const lastAlert = order.last_alert_at || order.created_at;

        // If waiting order is directly assigned to a specific courier (manual Central assignment), keep alerting that courier every 20s
        if (order.courier_id) {
          if (lastAlert <= repeatCutOffIso) {
            const nowIso = new Date().toISOString();
            await db
              .update(orders)
              .set({ last_alert_at: nowIso, updated_at: nowIso })
              .where(eq(orders.id, order.id));
            const courierTargets = await getEligibleCourierPushTargetIds(order, onlineCouriers);
            if (courierTargets.length > 0) {
              broadcastSse(
                'order_alert_repeat',
                { order },
                (c) => c.role === 'courier' && courierTargets.includes(c.userId)
              );
              sendPushToUsers(
                courierTargets,
                buildRidePushPayload(order, {
                  prefix: 'Aguardando aceite!',
                  soundMode: 'repeat',
                  targetRole: 'courier',
                  eventType: 'order_alert_repeat',
                })
              ).catch(() => {});
            }
          }
          continue;
        }

        // Open waiting order: progressive additive wave expansion every WAVE_STEP_MS (1m45s)
        // Always starts with #1 closest courier, adds #2 after ~1:45, then #3, etc., within max distance cap.
        // Couriers already unlocked keep receiving repeat alerts every 20s unless they manually click RECUSAR.
        const meta = await getOrderDispatch(order.id);
        const activeWaveIds = await getEligibleCourierPushTargetIds(order, onlineCouriers);
        const lastExpandedIso =
          meta.wave_last_expanded_at ||
          meta.notified_couriers[meta.notified_couriers.length - 1]?.notified_at ||
          order.created_at;
        const lastExpandedMs = new Date(lastExpandedIso).getTime();
        const waveTimedOut = Number.isFinite(lastExpandedMs)
          ? nowMs - lastExpandedMs >= WAVE_STEP_MS
          : true;

        if (meta.notified_couriers.length === 0 || activeWaveIds.length === 0 || waveTimedOut) {
          const { updatedOrder, addedCourier, activeWaveIds: nextActiveIds } =
            await addNextClosestCourierToWave(order, onlineCouriers);
          if (addedCourier) {
            const nowIso = new Date().toISOString();
            await db
              .update(orders)
              .set({ last_alert_at: nowIso, updated_at: nowIso })
              .where(eq(orders.id, order.id));

            const newIds = [addedCourier.id];
            broadcastSse(
              'order_created',
              { order: updatedOrder },
              (c) => c.role === 'courier' && newIds.includes(c.userId)
            );
            sendPushToUsers(
              newIds,
              buildRidePushPayload(updatedOrder, {
                prefix: 'Corrida disponível próxima a você!',
                soundMode: 'loud',
                targetRole: 'courier',
                eventType: 'order_created',
              })
            ).catch(() => {});
            notifyCouriersWhatsAppForOrder({
              order: updatedOrder,
              targetCourierIds: newIds,
              reason: 'fila_proximo_motoboy',
            }).catch(() => {});

            const prevIds = nextActiveIds.filter((id) => id !== addedCourier.id);
            if (prevIds.length > 0 && lastAlert <= repeatCutOffIso) {
              broadcastSse(
                'order_alert_repeat',
                { order: updatedOrder },
                (c) => c.role === 'courier' && prevIds.includes(c.userId)
              );
              sendPushToUsers(
                prevIds,
                buildRidePushPayload(updatedOrder, {
                  prefix: 'Aguardando aceite!',
                  soundMode: 'repeat',
                  targetRole: 'courier',
                  eventType: 'order_alert_repeat',
                })
              ).catch(() => {});
            }

            broadcastSse('order_updated', { order: updatedOrder }, (c) => c.role === 'admin');
            continue;
          }
        }

        if (lastAlert <= repeatCutOffIso && activeWaveIds.length > 0) {
          const nowIso = new Date().toISOString();
          await db
            .update(orders)
            .set({ last_alert_at: nowIso, updated_at: nowIso })
            .where(eq(orders.id, order.id));
          broadcastSse(
            'order_alert_repeat',
            { order },
            (c) => c.role === 'courier' && activeWaveIds.includes(c.userId)
          );
          sendPushToUsers(
            activeWaveIds,
            buildRidePushPayload(order, {
              prefix: 'Aguardando aceite!',
              soundMode: 'repeat',
              targetRole: 'courier',
              eventType: 'order_alert_repeat',
            })
          ).catch(() => {});
        }
      }

      // Check delayed orders (waiting >= 20 min OR active with NO status/GPS update >= 20 min) & notify Central automatically
      const DELAY_ALERT_THRESHOLD_MIN = 20;
      const DELAY_ALERT_COOLDOWN_MS = 20 * 60 * 1000;
      const activeMonitorRows = await db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.is_deleted, 0),
            inArray(orders.status, ['waiting', 'accepted', 'collected', 'in_transit'])
          )
        );
      const activeCourierIdsForMonitor = Array.from(
        new Set(
          activeMonitorRows
            .map((o) => o.courier_id)
            .filter((cid): cid is number => cid != null && cid > 0)
        )
      );
      const courierLocDbMap = new Map<number, number>();
      if (activeCourierIdsForMonitor.length > 0) {
        const cLocRows = await db
          .select({ id: users.id, location_updated_at: users.location_updated_at })
          .from(users)
          .where(inArray(users.id, activeCourierIdsForMonitor));
        for (const cr of cLocRows) {
          if (cr.location_updated_at) {
            const ms = new Date(cr.location_updated_at).getTime();
            if (!Number.isNaN(ms)) courierLocDbMap.set(cr.id, ms);
          }
        }
      }
      for (const ord of activeMonitorRows) {
        if (ord.is_scheduled === 1 && ord.schedule_opened !== 1) continue;
        let lastActivityMs: number;
        if (ord.status === 'waiting') {
          lastActivityMs = new Date(ord.created_at).getTime();
        } else {
          const statusRefIso =
            ord.started_at || ord.collected_at || ord.accepted_at || ord.updated_at || ord.created_at;
          lastActivityMs = new Date(statusRefIso).getTime();
          if (ord.courier_id) {
            const liveLocMs = courierLiveLocations.get(ord.courier_id)?.updatedAtMs || 0;
            const dbLocMs = courierLocDbMap.get(ord.courier_id) || 0;
            const freshestLocMs = Math.max(liveLocMs, dbLocMs);
            if (freshestLocMs > lastActivityMs) {
              lastActivityMs = freshestLocMs;
            }
          }
        }
        if (Number.isNaN(lastActivityMs) || lastActivityMs <= 0) continue;
        const idleMin = Math.floor((nowMs - lastActivityMs) / 60000);
        if (idleMin < DELAY_ALERT_THRESHOLD_MIN) continue;
        const dMeta = await getOrderDispatch(ord.id);
        const lastAlertMs = dMeta.delayed_alerted_at ? new Date(dMeta.delayed_alerted_at).getTime() : 0;
        if (lastAlertMs && nowMs - lastAlertMs < DELAY_ALERT_COOLDOWN_MS) continue;
        await saveOrderDispatch(ord.id, { delayed_alerted_at: new Date(nowMs).toISOString() }).catch(() => {});
        const reason =
          ord.status === 'waiting'
            ? `Aguardando motoboy há ${idleMin} min`
            : `Sem atualização de rota há ${idleMin} min (${ord.courier_name || 'Motoboy'})`;
        const hydratedDelayed = await hydrateOrder(ord);
        broadcastSse(
          'order_delayed',
          { order: hydratedDelayed, delay_minutes: idleMin, reason },
          (c) => c.role === 'admin'
        );
      }

      // Auto-refresh today's daily report snapshot periodically
      if (Math.floor(nowMs / 15000) % 20 === 0) {
        await buildDailyReportForDate(toBrtDateKey(new Date())).catch(() => {});
      }
    } catch (err: any) {
      const msg = String(err?.message || err || 'Unknown background dispatch error');
      const code = String(err?.code || err?.cause?.code || '');
      if (
        msg.includes('Connection terminated') ||
        code === 'ECONNRESET' ||
        code === '57P01' ||
        code === '57P03'
      ) {
        console.warn(`[Background Dispatch] Transient DB disconnect (${code || msg}); will resume next tick.`);
      } else {
        console.error('Background dispatch error:', msg);
      }
    } finally {
      automationRunning = false;
    }
  })();
}, 15000);

// Automatic WhatsApp Configuration & Outbox (Central only)
app.get(
  '/api/admin/whatsapp-config',
  requireAuth,
  requireRole('admin'),
  wrap(async (_req, res) => {
    const [config, outbox] = await Promise.all([getWhatsAppConfig(), getWhatsAppOutbox()]);
    res.json({ config, outbox });
  })
);

app.put(
  '/api/admin/whatsapp-config',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const b = req.body || {};
    const cur = await getWhatsAppConfig();
    const next: WhatsAppConfigState = {
      enabled: b.enabled !== undefined ? Boolean(b.enabled) : cur.enabled,
      webhook_url:
        b.webhook_url !== undefined ? String(b.webhook_url || '').trim().slice(0, 400) : cur.webhook_url,
      webhook_token:
        b.webhook_token !== undefined
          ? String(b.webhook_token || '').trim().slice(0, 300)
          : cur.webhook_token,
      notify_stages: {
        created: b.notify_stages?.created !== undefined ? Boolean(b.notify_stages.created) : cur.notify_stages.created,
        accepted:
          b.notify_stages?.accepted !== undefined ? Boolean(b.notify_stages.accepted) : cur.notify_stages.accepted,
        arrived: b.notify_stages?.arrived !== undefined ? Boolean(b.notify_stages.arrived) : cur.notify_stages.arrived,
        collected:
          b.notify_stages?.collected !== undefined ? Boolean(b.notify_stages.collected) : cur.notify_stages.collected,
        in_transit:
          b.notify_stages?.in_transit !== undefined
            ? Boolean(b.notify_stages.in_transit)
            : cur.notify_stages.in_transit,
        delivered:
          b.notify_stages?.delivered !== undefined ? Boolean(b.notify_stages.delivered) : cur.notify_stages.delivered,
        cancelled:
          b.notify_stages?.cancelled !== undefined ? Boolean(b.notify_stages.cancelled) : cur.notify_stages.cancelled,
      },
    };
    await saveWhatsAppConfig(next);
    res.json({ config: next });
  })
);

app.post(
  '/api/admin/whatsapp-test',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const testPhone = normalizeBrPhoneForWhatsApp(req.body?.phone || '41999999999');
    const cfg = await getWhatsAppConfig();
    const st = await getSettingsRow();
    const message = `✅ Teste de mensagem automática — ${st?.company_name || 'Super Express'}! Integração WhatsApp ativa.`;
    let sentViaWebhook = false;
    let webhookError: string | undefined;
    if (cfg.webhook_url && /^https?:\/\//i.test(cfg.webhook_url)) {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (cfg.webhook_token) {
          headers['Authorization'] = `Bearer ${cfg.webhook_token}`;
          headers['apikey'] = cfg.webhook_token;
        }
        const r = await fetch(cfg.webhook_url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            event: 'whatsapp_test',
            phone: testPhone,
            number: testPhone,
            message,
            text: message,
          }),
          signal: AbortSignal.timeout(8000),
        });
        sentViaWebhook = r.ok;
        if (!r.ok) webhookError = `HTTP ${r.status}`;
      } catch (err: any) {
        webhookError = err?.message || 'Falha ao conectar ao webhook';
      }
    }
    res.json({
      ok: true,
      sent_via_webhook: sentViaWebhook,
      webhook_error: webhookError,
      wa_url: `https://wa.me/${testPhone}?text=${encodeURIComponent(message)}`,
      message,
    });
  })
);

// Automatic Courier WhatsApp Alert (Central Direct Number + Text + Audio)
app.get(
  '/api/admin/whatsapp-courier/status',
  requireAuth,
  requireRole('admin'),
  wrap(async (_req, res) => {
    const [status, config, outbox] = await Promise.all([
      getCourierWhatsAppStatus(),
      getCourierWhatsAppConfig(),
      getCourierWhatsAppOutbox(),
    ]);
    res.json({ status, config, outbox });
  })
);

app.put(
  '/api/admin/whatsapp-courier/config',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const b = req.body || {};
    const config = await saveCourierWhatsAppConfig({
      ...(b.enabled !== undefined ? { enabled: Boolean(b.enabled) } : {}),
      ...(b.sender_phone !== undefined ? { sender_phone: String(b.sender_phone || '') } : {}),
      ...(b.send_text !== undefined ? { send_text: Boolean(b.send_text) } : {}),
      ...(b.send_audio !== undefined ? { send_audio: Boolean(b.send_audio) } : {}),
    });
    const status = await getCourierWhatsAppStatus();
    res.json({ config, status });
  })
);

app.post(
  '/api/admin/whatsapp-courier/connect',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const mode = req.body?.mode === 'pairing' ? 'pairing' : 'qr';
    const phone = req.body?.phone ? String(req.body.phone) : undefined;
    if (phone) {
      await saveCourierWhatsAppConfig({ sender_phone: phone });
    }
    const status = await connectCourierWhatsApp({ mode, phone });
    res.json({ status });
  })
);

app.post(
  '/api/admin/whatsapp-courier/disconnect',
  requireAuth,
  requireRole('admin'),
  wrap(async (_req, res) => {
    const status = await disconnectCourierWhatsApp();
    res.json({ status });
  })
);

app.post(
  '/api/admin/whatsapp-courier/test',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const cfg = await getCourierWhatsAppConfig();
    const rawPhone = String(req.body?.phone || cfg.sender_phone || '(41) 99735-2699').trim();
    const isSiren = Boolean(req.body?.isSiren);
    const result = await sendTestCourierWhatsApp({ phone: rawPhone, isSiren });
    res.json(result);
  })
);

// Automatic Daily Report Endpoint (Central only)
app.get(
  '/api/admin/daily-report',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const dateParam = String(req.query?.date || '').trim();
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : toBrtDateKey(new Date());
    const report = await buildDailyReportForDate(dateKey);
    res.json({ report });
  })
);

// Security Alerts (Central only)
app.get(
  '/api/security-alerts',
  requireAuth,
  requireRole('admin'),
  wrap(async (_req, res) => {
    const alerts = await db
      .select()
      .from(securityAlerts)
      .orderBy(desc(securityAlerts.id))
      .limit(100);
    res.json({ alerts });
  })
);

app.post(
  '/api/security-alerts/:id/acknowledge',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const alertId = Number(req.params.id);
    await db
      .update(securityAlerts)
      .set({ is_acknowledged: 1 })
      .where(eq(securityAlerts.id, alertId));
    res.json({ ok: true });
  })
);

// ==================== REAL-TIME CHAT SYSTEM ====================
interface ResolvedChatThread {
  channel: ChatChannel;
  orderId: number | null;
  clientId: number | null;
  courierId: number | null;
  canSend: boolean;
  denyReason?: string;
}

async function parseAndAuthorizeThread(
  user: UserProfile,
  threadKey: string,
  forSending: boolean
): Promise<ResolvedChatThread | { error: string; status: number }> {
  const parts = String(threadKey || '').split(':');
  if (parts.length !== 2) {
    return { error: 'Conversa inválida.', status: 400 };
  }
  const [channelRaw, idStr] = parts;
  const targetId = Number(idStr);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return { error: 'Identificador de conversa inválido.', status: 400 };
  }

  if (channelRaw === 'client_central') {
    if (user.role === 'courier') {
      return { error: 'Motoboy não acessa chat entre Cliente e Central.', status: 403 };
    }
    if (user.role === 'client' && user.id !== targetId) {
      return { error: 'Você só pode acessar sua própria conversa com a Central.', status: 403 };
    }
    const clientRows = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, targetId), eq(users.role, 'client'), eq(users.is_deleted, 0)))
      .limit(1);
    if (clientRows.length === 0) {
      return { error: 'Cliente não encontrado.', status: 404 };
    }
    return {
      channel: 'client_central',
      orderId: null,
      clientId: targetId,
      courierId: null,
      canSend: true,
    };
  }

  if (channelRaw === 'courier_central') {
    if (user.role === 'client') {
      return { error: 'Cliente não acessa chat entre Motoboy e Central.', status: 403 };
    }
    if (user.role === 'courier' && user.id !== targetId) {
      return { error: 'Você só pode acessar sua própria conversa com a Central.', status: 403 };
    }
    const courierRows = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, targetId), eq(users.role, 'courier'), eq(users.is_deleted, 0)))
      .limit(1);
    if (courierRows.length === 0) {
      return { error: 'Motoboy não encontrado.', status: 404 };
    }
    return {
      channel: 'courier_central',
      orderId: null,
      clientId: null,
      courierId: targetId,
      canSend: true,
    };
  }

  if (channelRaw === 'client_courier') {
    const orderRows = await db.select().from(orders).where(eq(orders.id, targetId)).limit(1);
    const order = orderRows[0];
    if (!order || !order.courier_id) {
      return { error: 'Corrida não encontrada ou sem motoboy atribuído.', status: 404 };
    }
    if (user.role === 'client' && order.client_id !== user.id) {
      return { error: 'Você só pode conversar com o motoboy da sua própria corrida.', status: 403 };
    }
    if (user.role === 'courier' && order.courier_id !== user.id) {
      return { error: 'Você só pode conversar com o cliente da sua própria corrida.', status: 403 };
    }
    const isActiveRide =
      order.is_deleted === 0 && ['accepted', 'collected', 'in_transit'].includes(order.status);
    if (forSending && !isActiveRide) {
      return {
        error: 'O chat entre Cliente e Motoboy fica disponível apenas durante a corrida.',
        status: 400,
      };
    }
    return {
      channel: 'client_courier',
      orderId: order.id,
      clientId: order.client_id ?? null,
      courierId: order.courier_id ?? null,
      canSend: isActiveRide,
      denyReason: isActiveRide
        ? undefined
        : 'Corrida encerrada — histórico salvo em modo somente leitura.',
    };
  }

  return { error: 'Canal de chat desconhecido.', status: 400 };
}

async function getThreadSummary(
  channel: ChatChannel,
  orderId: number | null,
  clientId: number | null,
  courierId: number | null,
  viewerRole: string
): Promise<{ unread_count: number; last_message: string | null; last_message_at: string | null }> {
  const scopeCond =
    channel === 'client_courier'
      ? and(eq(chatMessages.channel, 'client_courier'), eq(chatMessages.order_id, orderId!))
      : channel === 'client_central'
      ? and(eq(chatMessages.channel, 'client_central'), eq(chatMessages.client_id, clientId!))
      : and(eq(chatMessages.channel, 'courier_central'), eq(chatMessages.courier_id, courierId!));

  const unreadCol =
    viewerRole === 'admin'
      ? chatMessages.read_by_admin
      : viewerRole === 'client'
      ? chatMessages.read_by_client
      : chatMessages.read_by_courier;

  const [lastRows, unreadRows] = await Promise.all([
    db
      .select({ message: chatMessages.message, created_at: chatMessages.created_at })
      .from(chatMessages)
      .where(scopeCond)
      .orderBy(desc(chatMessages.id))
      .limit(1),
    db
      .select({ c: count() })
      .from(chatMessages)
      .where(and(scopeCond, eq(unreadCol, 0))),
  ]);

  return {
    unread_count: Number(unreadRows[0]?.c || 0),
    last_message: lastRows[0]?.message || null,
    last_message_at: lastRows[0]?.created_at || null,
  };
}

app.get(
  '/api/chat/threads',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const u = req.user!;
    const threads: ChatThread[] = [];

    if (u.role === 'client') {
      const centralSummary = await getThreadSummary('client_central', null, u.id, null, 'client');
      threads.push({
        thread_key: `client_central:${u.id}`,
        channel: 'client_central',
        title: 'Central Motoboy',
        subtitle: 'Atendimento direto com a Central',
        order_id: null,
        order_code: null,
        order_status: null,
        client_id: u.id,
        courier_id: null,
        can_send: true,
        ...centralSummary,
      });

      const myCourierOrders = await db
        .select()
        .from(orders)
        .where(and(eq(orders.client_id, u.id), isNotNull(orders.courier_id)))
        .orderBy(desc(orders.id))
        .limit(60);

      for (const o of myCourierOrders) {
        const isActive =
          o.is_deleted === 0 && ['accepted', 'collected', 'in_transit'].includes(o.status);
        const summary = await getThreadSummary('client_courier', o.id, o.client_id, o.courier_id, 'client');
        if (!isActive && !summary.last_message) continue;
        threads.push({
          thread_key: `client_courier:${o.id}`,
          channel: 'client_courier',
          title: `${o.order_code} · ${o.courier_name || 'Motoboy'}`,
          subtitle: isActive
            ? `Corrida em andamento (${o.pickup_neighborhood} → ${o.delivery_neighborhood})`
            : 'Corrida encerrada · Histórico salvo',
          order_id: o.id,
          order_code: o.order_code,
          order_status: o.status as Order['status'],
          client_id: o.client_id,
          courier_id: o.courier_id,
          can_send: isActive,
          ...summary,
        });
      }
    } else if (u.role === 'courier') {
      const centralSummary = await getThreadSummary('courier_central', null, null, u.id, 'courier');
      threads.push({
        thread_key: `courier_central:${u.id}`,
        channel: 'courier_central',
        title: 'Central Motoboy',
        subtitle: 'Suporte e despacho direto com a Central',
        order_id: null,
        order_code: null,
        order_status: null,
        client_id: null,
        courier_id: u.id,
        can_send: true,
        ...centralSummary,
      });

      const myOrders = await db
        .select()
        .from(orders)
        .where(eq(orders.courier_id, u.id))
        .orderBy(desc(orders.id))
        .limit(60);

      for (const o of myOrders) {
        const isActive =
          o.is_deleted === 0 && ['accepted', 'collected', 'in_transit'].includes(o.status);
        const summary = await getThreadSummary('client_courier', o.id, o.client_id, o.courier_id, 'courier');
        if (!isActive && !summary.last_message) continue;
        threads.push({
          thread_key: `client_courier:${o.id}`,
          channel: 'client_courier',
          title: `${o.order_code} · ${o.client_name}`,
          subtitle: isActive
            ? `Corrida em andamento (${o.pickup_neighborhood} → ${o.delivery_neighborhood})`
            : 'Corrida encerrada · Histórico salvo',
          order_id: o.id,
          order_code: o.order_code,
          order_status: o.status as Order['status'],
          client_id: o.client_id,
          courier_id: o.courier_id,
          can_send: isActive,
          ...summary,
        });
      }
    } else {
      const [approvedClients, approvedCouriers, rideOrders] = await Promise.all([
        db
          .select({
            id: users.id,
            full_name: users.full_name,
            registration_number: users.registration_number,
          })
          .from(users)
          .where(
            and(
              eq(users.role, 'client'),
              eq(users.approval_status, 'approved'),
              eq(users.is_deleted, 0)
            )
          )
          .orderBy(asc(users.full_name)),
        db
          .select({
            id: users.id,
            full_name: users.full_name,
            registration_number: users.registration_number,
            plate: users.plate,
          })
          .from(users)
          .where(
            and(
              eq(users.role, 'courier'),
              eq(users.approval_status, 'approved'),
              eq(users.is_deleted, 0)
            )
          )
          .orderBy(asc(users.full_name)),
        db
          .select()
          .from(orders)
          .where(isNotNull(orders.courier_id))
          .orderBy(desc(orders.id))
          .limit(100),
      ]);

      for (const c of approvedClients) {
        const summary = await getThreadSummary('client_central', null, c.id, null, 'admin');
        threads.push({
          thread_key: `client_central:${c.id}`,
          channel: 'client_central',
          title: `${c.full_name}`,
          subtitle: `Cliente ↔️ Central · ${c.registration_number}`,
          order_id: null,
          order_code: null,
          order_status: null,
          client_id: c.id,
          courier_id: null,
          can_send: true,
          ...summary,
        });
      }

      for (const m of approvedCouriers) {
        const summary = await getThreadSummary('courier_central', null, null, m.id, 'admin');
        threads.push({
          thread_key: `courier_central:${m.id}`,
          channel: 'courier_central',
          title: `${m.full_name}`,
          subtitle: `Motoboy ↔️ Central · ${m.registration_number}${m.plate ? ` · ${m.plate}` : ''}`,
          order_id: null,
          order_code: null,
          order_status: null,
          client_id: null,
          courier_id: m.id,
          can_send: true,
          ...summary,
        });
      }

      for (const o of rideOrders) {
        const isActive =
          o.is_deleted === 0 && ['accepted', 'collected', 'in_transit'].includes(o.status);
        const summary = await getThreadSummary('client_courier', o.id, o.client_id, o.courier_id, 'admin');
        if (!isActive && !summary.last_message) continue;
        threads.push({
          thread_key: `client_courier:${o.id}`,
          channel: 'client_courier',
          title: `${o.order_code} · ${o.client_name} ↔️ ${o.courier_name || 'Motoboy'}`,
          subtitle: isActive ? 'Cliente ↔️ Motoboy (Corrida ativa)' : 'Cliente ↔️ Motoboy (Salva)',
          order_id: o.id,
          order_code: o.order_code,
          order_status: o.status as Order['status'],
          client_id: o.client_id,
          courier_id: o.courier_id,
          can_send: isActive,
          ...summary,
        });
      }
    }

    threads.sort((a, b) => {
      if (b.unread_count !== a.unread_count) return b.unread_count - a.unread_count;
      if (a.last_message_at && b.last_message_at) {
        return b.last_message_at.localeCompare(a.last_message_at);
      }
      if (a.last_message_at) return -1;
      if (b.last_message_at) return 1;
      return 0;
    });

    res.json({ threads });
  })
);

app.get(
  '/api/chat/messages',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const threadKey = String(req.query.threadKey || '');
    const resolved = await parseAndAuthorizeThread(req.user!, threadKey, false);
    if ('error' in resolved) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    const scopeCond =
      resolved.channel === 'client_courier'
        ? and(eq(chatMessages.channel, 'client_courier'), eq(chatMessages.order_id, resolved.orderId!))
        : resolved.channel === 'client_central'
        ? and(eq(chatMessages.channel, 'client_central'), eq(chatMessages.client_id, resolved.clientId!))
        : and(eq(chatMessages.channel, 'courier_central'), eq(chatMessages.courier_id, resolved.courierId!));

    const messages = (await db
      .select()
      .from(chatMessages)
      .where(scopeCond)
      .orderBy(asc(chatMessages.id))
      .limit(500)) as ChatMessage[];

    res.json({ messages, can_send: resolved.canSend });
  })
);

app.post(
  '/api/chat/read',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const threadKey = String(req.body?.thread_key || '');
    const resolved = await parseAndAuthorizeThread(req.user!, threadKey, false);
    if ('error' in resolved) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    const scopeCond =
      resolved.channel === 'client_courier'
        ? and(eq(chatMessages.channel, 'client_courier'), eq(chatMessages.order_id, resolved.orderId!))
        : resolved.channel === 'client_central'
        ? and(eq(chatMessages.channel, 'client_central'), eq(chatMessages.client_id, resolved.clientId!))
        : and(eq(chatMessages.channel, 'courier_central'), eq(chatMessages.courier_id, resolved.courierId!));

    if (req.user!.role === 'admin') {
      await db
        .update(chatMessages)
        .set({ read_by_admin: 1 })
        .where(and(scopeCond, eq(chatMessages.read_by_admin, 0)));
    } else if (req.user!.role === 'client') {
      await db
        .update(chatMessages)
        .set({ read_by_client: 1 })
        .where(and(scopeCond, eq(chatMessages.read_by_client, 0)));
    } else {
      await db
        .update(chatMessages)
        .set({ read_by_courier: 1 })
        .where(and(scopeCond, eq(chatMessages.read_by_courier, 0)));
    }

    res.json({ ok: true });
  })
);

app.post(
  '/api/chat/messages',
  requireAuth,
  wrap(async (req: AuthedRequest, res) => {
    const u = req.user!;
    const threadKey = String(req.body?.thread_key || '');
    const text = String(req.body?.message || '').trim();

    if (!text) {
      res.status(400).json({ error: 'Digite uma mensagem para enviar.' });
      return;
    }
    if (text.length > 2000) {
      res.status(400).json({ error: 'A mensagem pode ter no máximo 2000 caracteres.' });
      return;
    }

    const resolved = await parseAndAuthorizeThread(u, threadKey, true);
    if ('error' in resolved) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }

    const nowIso = new Date().toISOString();
    const [savedMsg] = (await db
      .insert(chatMessages)
      .values({
        channel: resolved.channel,
        order_id: resolved.orderId,
        client_id: resolved.clientId,
        courier_id: resolved.courierId,
        sender_id: u.id,
        sender_name: u.full_name,
        sender_role: u.role,
        message: text,
        read_by_client: u.role === 'client' ? 1 : 0,
        read_by_courier: u.role === 'courier' ? 1 : 0,
        read_by_admin: u.role === 'admin' ? 1 : 0,
        created_at: nowIso,
      })
      .returning()) as ChatMessage[];

    const isAuthorizedRecipient = (targetRole: string, targetUserId: number) => {
      if (targetRole === 'admin') return true;
      if (resolved.channel === 'client_central') {
        return targetRole === 'client' && targetUserId === resolved.clientId;
      }
      if (resolved.channel === 'courier_central') {
        return targetRole === 'courier' && targetUserId === resolved.courierId;
      }
      return (
        (targetRole === 'client' && targetUserId === resolved.clientId) ||
        (targetRole === 'courier' && targetUserId === resolved.courierId)
      );
    };

    const payload = {
      type: 'chat_message',
      thread_key: threadKey,
      message: savedMsg,
      _evtSeq: ++sseEventSeq,
    };

    broadcastWsEvent(payload, (c) => isAuthorizedRecipient(c.role, c.userId));
    broadcastSse('chat_message', payload, (c) => isAuthorizedRecipient(c.role, c.userId), true);

    const chatTargetIds: number[] = [];
    if (u.role !== 'admin') {
      chatTargetIds.push(...(await getAdminPushTargetIds()));
    }
    if (resolved.clientId && resolved.clientId !== u.id) {
      chatTargetIds.push(resolved.clientId);
    }
    if (resolved.courierId && resolved.courierId !== u.id) {
      chatTargetIds.push(resolved.courierId);
    }
    await sendPushToUsers(chatTargetIds, {
      title: `Chat Motoboy — ${u.full_name}`,
      body: text.slice(0, 120),
      urgent: true,
      soundMode: 'soft',
      eventType: 'chat_message',
      tag: `chat-${threadKey}`,
    }).catch(() => {});

    res.status(201).json({ message: savedMsg });
  })
);

// Permanently delete a chat message (CENTRAL ONLY — NEVER archived in order_history)
app.delete(
  '/api/chat/messages/:id',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => {
    const msgId = Number(req.params.id);
    const rows = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.id, msgId))
      .limit(1);
    const existing = rows[0] as ChatMessage | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Mensagem não encontrada.' });
      return;
    }

    await db.delete(chatMessages).where(eq(chatMessages.id, msgId));

    const threadKey =
      existing.channel === 'client_courier'
        ? `client_courier:${existing.order_id}`
        : existing.channel === 'client_central'
        ? `client_central:${existing.client_id}`
        : `courier_central:${existing.courier_id}`;

    const isAuthorizedRecipient = (targetRole: string, targetUserId: number) => {
      if (targetRole === 'admin') return true;
      if (existing.channel === 'client_central') {
        return targetRole === 'client' && targetUserId === existing.client_id;
      }
      if (existing.channel === 'courier_central') {
        return targetRole === 'courier' && targetUserId === existing.courier_id;
      }
      return (
        (targetRole === 'client' && targetUserId === existing.client_id) ||
        (targetRole === 'courier' && targetUserId === existing.courier_id)
      );
    };

    const payload = {
      type: 'chat_message_deleted',
      message_id: msgId,
      thread_key: threadKey,
      _evtSeq: ++sseEventSeq,
    };

    broadcastWsEvent(payload, (c) => isAuthorizedRecipient(c.role, c.userId));
    broadcastSse(
      'chat_message_deleted',
      payload,
      (c) => isAuthorizedRecipient(c.role, c.userId),
      true
    );

    res.json({ ok: true, message_id: msgId, thread_key: threadKey });
  })
);

// Global error handler for API routes (sanitized, never leaks internal DB details)
app.use('/api', (err: any, req: Request, res: Response, _next: NextFunction) => {
  const errCode = String(err?.code || err?.cause?.code || '');
  console.error(`API route error [${req.method} ${req.originalUrl}] code=${errCode || 'none'}:`, err);
  if (!res.headersSent) {
    res.status(500).json({
      error: errCode
        ? `Erro interno ao processar solicitação (${errCode}). Tente novamente.`
        : 'Erro interno ao processar solicitação. Tente novamente.',
    });
  }
});

async function startServer() {
  const PORT = 3000;
  registerWhatsAppSseBroadcaster((evt, data) => {
    broadcastSse(evt, data, (c) => c.role === 'admin');
  });
  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws: WebSocket, _req: http.IncomingMessage, user: UserProfile) => {
    const clientEntry: WsChatClient = { ws, userId: user.id, role: user.role };
    wsChatClients.add(clientEntry);

    // Sync any fresher in-memory courier coordinates to newly connected Central or Client tabs immediately
    if (user.role === 'admin' && courierLiveLocations.size > 0) {
      try {
        for (const [courierId, live] of courierLiveLocations.entries()) {
          if (ws.readyState !== WebSocket.OPEN) break;
          const locIso = new Date(live.updatedAtMs).toISOString();
          ws.send(
            JSON.stringify({
              type: 'courier_location',
              _bootId: SERVER_BOOT_ID,
              userId: courierId,
              lat: live.lat,
              lng: live.lng,
              heading: live.heading,
              speed: live.speed,
              ...(live.battery_level !== null
                ? {
                    battery_level: live.battery_level,
                    battery_updated_at: live.battery_updated_at,
                  }
                : {}),
              location_updated_at: locIso,
              updated_at: locIso,
            })
          );
        }
      } catch {
        // ignore initial sync failure
      }
    } else if (user.role === 'client' && courierLiveLocations.size > 0) {
      getClientActiveCourierPayloads(user.id)
        .then((payloads) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          for (const payload of payloads) {
            ws.send(JSON.stringify(payload));
          }
        })
        .catch(() => {});
    }

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(String(raw));
        if (parsed?.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
          return;
        }
        if (parsed?.type === 'courier_location_update' && user.role === 'courier') {
          const lat = Number(parsed.lat);
          const lng = Number(parsed.lng);
          const heading =
            parsed.heading !== undefined && parsed.heading !== null ? Number(parsed.heading) : null;
          const speed =
            parsed.speed !== undefined && parsed.speed !== null ? Number(parsed.speed) : null;
          const batteryLevel =
            parsed.battery_level !== undefined && parsed.battery_level !== null
              ? Number(parsed.battery_level)
              : null;
          const fixAtMs =
            parsed.fix_at_ms !== undefined && parsed.fix_at_ms !== null
              ? Number(parsed.fix_at_ms)
              : null;
          const fixAgeMs =
            parsed.fix_age_ms !== undefined && parsed.fix_age_ms !== null
              ? Number(parsed.fix_age_ms)
              : null;
          void processCourierLocationUpdate({
            courierId: user.id,
            lat,
            lng,
            heading,
            speed,
            batteryLevel,
            fixAtMs,
            fixAgeMs,
            source: 'ws',
          });
        }
      } catch {
        // ignore malformed frames
      }
    });

    const handleWsCleanup = () => {
      wsChatClients.delete(clientEntry);
      if (user.role === 'courier') {
        const live = courierLiveLocations.get(user.id);
        if (live?.dirty) {
          void flushCourierLiveStateToDb(user.id, live, true);
        }
      }
    };

    ws.on('close', handleWsCleanup);
    ws.on('error', handleWsCleanup);
  });

  httpServer.on('upgrade', async (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      if (reqUrl.pathname !== '/ws/chat') {
        return;
      }
      await ensureDatabaseInitialized();
      const queryToken = reqUrl.searchParams.get('token') || '';
      const fallbackToken = extractToken({
        headers: req.headers,
        query: { token: queryToken },
      } as any);
      const token = queryToken || fallbackToken || '';
      const payload = await verifySession(token);
      if (!payload || (await isTokenRevoked(token))) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const userRows = await db
        .select()
        .from(users)
        .where(
          and(
            eq(users.id, payload.uid),
            eq(users.approval_status, 'approved'),
            eq(users.is_deleted, 0),
            eq(users.is_blocked, 0)
          )
        )
        .limit(1);
      const userRow = userRows[0];
      if (!userRow) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req, sanitizeUser(userRow, userRow.role === 'admin'));
      });
    } catch {
      socket.destroy();
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const hmrDisabled =
      process.env.DISABLE_HMR === 'true' || Boolean(process.env.K_SERVICE);
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: hmrDisabled ? false : { server: httpServer },
        ws: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    if (hmrDisabled) {
      app.get('/@vite/client', async (_req, res, next) => {
        try {
          const mod = await vite.environments.client.transformRequest('/@vite/client');
          if (mod?.code) {
            const safeClientCode = mod.code
              .replace(
                'transport.connect(createHMRHandler(handleMessage));',
                '/* HMR WebSocket disabled */'
              )
              .replace(
                'throw new SendBeforeConnectError("send was called before connect");',
                'return;'
              )
              .replace(
                'throw new SendBeforeConnectError("invoke was called before connect");',
                'return undefined;'
              );
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            res.send(safeClientCode);
            return;
          }
        } catch {
          // fall through to vite.middlewares
        }
        next();
      });
    }
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith('sw.js') ||
            filePath.endsWith('sw-push.js') ||
            filePath.endsWith('index.html') ||
            filePath.endsWith('manifest.webmanifest')
          ) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Motoboy rodando na porta ${PORT}`);
    ensureDatabaseInitialized()
      .then(() => restoreCourierWhatsAppIfSaved())
      .catch(() => {});
  });
}

startServer();
