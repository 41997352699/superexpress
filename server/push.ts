import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import dotenv from 'dotenv';
import { and, eq, inArray } from 'drizzle-orm';
import { getApps, initializeApp, cert } from 'firebase-admin/app';
import { getMessaging, type Messaging } from 'firebase-admin/messaging';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import { db, getAppSecret, setAppSecret } from './db.ts';
import { nativePushTokens, pushSubscriptions } from '../src/db/schema.ts';

const require = createRequire(import.meta.url);
const webpush = require('web-push') as typeof import('web-push');

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const VAPID_FILE = path.join(DATA_DIR, '.vapid_keys.json');
const DOTENV_FILE = path.resolve(process.cwd(), '.env');

const ANDROID_GOOGLE_SERVICES_FILE = path.resolve(process.cwd(), 'android', 'app', 'google-services.json');

let cachedFcmMessaging: Messaging | null = null;
let cachedFcmProjectId: string | null = null;
let cachedHasExplicitSa = false;
let lastFcmErrorReason: string | null = null;

function getAndroidGoogleServicesProjectId(): string | null {
  try {
    if (!fs.existsSync(ANDROID_GOOGLE_SERVICES_FILE)) return null;
    const parsed = JSON.parse(fs.readFileSync(ANDROID_GOOGLE_SERVICES_FILE, 'utf8'));
    const pid = String(parsed?.project_info?.project_id || '').trim();
    return pid || null;
  } catch {
    return null;
  }
}

function parseServiceAccountJson(rawCred: string): { project_id: string; private_key: string; client_email: string } | null {
  const trimmed = rawCred.trim();
  if (!trimmed) return null;
  try {
    let parsed: any = null;
    if (trimmed.startsWith('{')) {
      parsed = JSON.parse(trimmed);
    } else {
      const resolved = path.resolve(process.cwd(), trimmed);
      if (fs.existsSync(resolved)) {
        parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
      }
    }
    if (parsed && parsed.project_id && parsed.private_key && parsed.client_email) {
      return parsed;
    }
  } catch {
    // ignore malformed credential
  }
  return null;
}

async function resolveFcmMessagingAsync(): Promise<{
  messaging: Messaging | null;
  hasExplicitServiceAccount: boolean;
  projectId: string | null;
}> {
  const latestDotEnv = readDotEnvFile();
  const envCred = (
    process.env.FCM_SERVICE_ACCOUNT_JSON ||
    latestDotEnv.FCM_SERVICE_ACCOUNT_JSON ||
    ''
  ).trim();
  const rawCred = envCred || ((await getAppSecret('fcm_service_account_json').catch(() => null)) || '').trim();

  if (cachedFcmMessaging && (cachedHasExplicitSa || !rawCred)) {
    return {
      messaging: cachedFcmMessaging,
      hasExplicitServiceAccount: cachedHasExplicitSa,
      projectId: cachedFcmProjectId,
    };
  }

  try {
    const parsed = parseServiceAccountJson(rawCred);
    if (parsed) {
      const namedApp =
        getApps().find((a) => a.name === 'fcm-service-account') ||
        initializeApp(
          {
            credential: cert(parsed as any),
            projectId: parsed.project_id,
          },
          'fcm-service-account'
        );
      cachedFcmMessaging = getMessaging(namedApp);
      cachedFcmProjectId = String(parsed.project_id);
      cachedHasExplicitSa = true;
      lastFcmErrorReason = null;
      return {
        messaging: cachedFcmMessaging,
        hasExplicitServiceAccount: true,
        projectId: cachedFcmProjectId,
      };
    }

    const defaultApp = getApps()[0] || initializeApp({ projectId: firebaseConfig.projectId });
    cachedFcmMessaging = getMessaging(defaultApp);
    cachedFcmProjectId = String(firebaseConfig.projectId || '');
    cachedHasExplicitSa = false;
    return {
      messaging: cachedFcmMessaging,
      hasExplicitServiceAccount: false,
      projectId: cachedFcmProjectId,
    };
  } catch (err: any) {
    lastFcmErrorReason = String(err?.code || err?.message || 'fcm_init_error');
    return {
      messaging: null,
      hasExplicitServiceAccount: Boolean(rawCred),
      projectId: null,
    };
  }
}

export async function getFcmDiagnostics(): Promise<{
  fcmConfigured: boolean;
  fcmProjectId: string | null;
  androidProjectId: string | null;
  fcmProjectMismatch: boolean;
  fcmLastError: string | null;
}> {
  const { hasExplicitServiceAccount, projectId } = await resolveFcmMessagingAsync();
  const androidProjectId = getAndroidGoogleServicesProjectId();
  const effectiveProject = projectId || String(firebaseConfig.projectId || '') || null;
  const mismatch = Boolean(androidProjectId && effectiveProject && androidProjectId !== effectiveProject);
  return {
    fcmConfigured: hasExplicitServiceAccount,
    fcmProjectId: effectiveProject,
    androidProjectId,
    fcmProjectMismatch: mismatch,
    fcmLastError: lastFcmErrorReason,
  };
}

function normalizeSubject(raw?: string): string {
  const trimmed = (raw || '').trim().replace(/^["']|["']$/g, '');
  if (!trimmed) return 'mailto:rafael.superexpress@gmail.com';
  if (trimmed.startsWith('mailto:') || trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return trimmed.includes('@') ? `mailto:${trimmed}` : 'mailto:rafael.superexpress@gmail.com';
}

function readDotEnvFile(): Record<string, string> {
  try {
    if (fs.existsSync(DOTENV_FILE)) {
      return dotenv.parse(fs.readFileSync(DOTENV_FILE, 'utf-8'));
    }
  } catch {
    // ignore unreadable .env
  }
  return {};
}

const dotEnvValues = readDotEnvFile();
const vapidSubject = normalizeSubject(process.env.VAPID_SUBJECT || dotEnvValues.VAPID_SUBJECT);

function tryApplyVapidKeys(rawPublic?: string, rawPrivate?: string): VapidKeys | null {
  const publicKey = (rawPublic || '').trim().replace(/^["']|["']$/g, '');
  const privateKey = (rawPrivate || '').trim().replace(/^["']|["']$/g, '');
  if (!publicKey || !privateKey) return null;

  try {
    const pubBytes = Buffer.from(publicKey, 'base64url');
    const privBytes = Buffer.from(privateKey, 'base64url');
    if (pubBytes.length !== 65 || privBytes.length !== 32) {
      return null;
    }
    webpush.setVapidDetails(vapidSubject, publicKey, privateKey);
    return { publicKey, privateKey };
  } catch {
    return null;
  }
}

function persistVapidKeysToDisk(keys: VapidKeys): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(
      VAPID_FILE,
      JSON.stringify({ publicKey: keys.publicKey, privateKey: keys.privateKey }, null, 2),
      { mode: 0o600 }
    );
  } catch {
    // ignore filesystem permission errors in ephemeral envs
  }
}

let cachedVapidKeys: VapidKeys | null = null;

async function ensureVapidKeys(): Promise<VapidKeys> {
  if (cachedVapidKeys) return cachedVapidKeys;

  const fromProcessEnv = tryApplyVapidKeys(process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  if (fromProcessEnv) {
    cachedVapidKeys = fromProcessEnv;
    return fromProcessEnv;
  }

  const fromDotEnv = tryApplyVapidKeys(dotEnvValues.VAPID_PUBLIC_KEY, dotEnvValues.VAPID_PRIVATE_KEY);
  if (fromDotEnv) {
    cachedVapidKeys = fromDotEnv;
    return fromDotEnv;
  }

  // Try persisted keys in central Postgres app_secrets so all containers share identical VAPID keys
  const rawDb = await getAppSecret('vapid_keys');
  if (rawDb) {
    try {
      const parsed = JSON.parse(rawDb);
      const valid = tryApplyVapidKeys(parsed?.publicKey, parsed?.privateKey);
      if (valid) {
        cachedVapidKeys = valid;
        return valid;
      }
    } catch {
      // ignore corrupted secret
    }
  }

  // Fallback to local file if present, then sync to Postgres
  try {
    if (fs.existsSync(VAPID_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf-8'));
      const valid = tryApplyVapidKeys(parsed?.publicKey, parsed?.privateKey);
      if (valid) {
        await setAppSecret('vapid_keys', JSON.stringify(valid));
        cachedVapidKeys = valid;
        return valid;
      }
    }
  } catch {
    // ignore
  }

  const generated = webpush.generateVAPIDKeys();
  webpush.setVapidDetails(vapidSubject, generated.publicKey, generated.privateKey);
  await setAppSecret('vapid_keys', JSON.stringify(generated));
  persistVapidKeysToDisk(generated);
  cachedVapidKeys = generated;
  return generated;
}

export async function getPublicVapidKey(): Promise<string> {
  const keys = await ensureVapidKeys();
  return keys.publicKey;
}

export async function savePushSubscription(params: {
  userId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
}): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    await db
      .insert(pushSubscriptions)
      .values({
        user_id: params.userId,
        endpoint: params.endpoint,
        p256dh: params.p256dh,
        auth: params.auth,
        user_agent: params.userAgent || '',
        created_at: nowIso,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: {
          user_id: params.userId,
          p256dh: params.p256dh,
          auth: params.auth,
          user_agent: params.userAgent || '',
        },
      });
  } catch (error) {
    console.error('Failed to save push subscription:', error);
    throw new Error('Database write failed. Please try again later.', { cause: error });
  }
}

export async function deletePushSubscription(userId: number, endpoint?: string): Promise<void> {
  try {
    if (endpoint) {
      await db
        .delete(pushSubscriptions)
        .where(and(eq(pushSubscriptions.user_id, userId), eq(pushSubscriptions.endpoint, endpoint)));
    } else {
      await db.delete(pushSubscriptions).where(eq(pushSubscriptions.user_id, userId));
    }
  } catch (error) {
    console.error('Failed to delete push subscription:', error);
    throw new Error('Database write failed. Please try again later.', { cause: error });
  }
}

export async function saveNativePushToken(params: {
  userId: number;
  token: string;
  platform: 'android' | 'ios';
  deviceManufacturer?: string;
  deviceModel?: string;
  appVersion?: string;
}): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    await db
      .insert(nativePushTokens)
      .values({
        user_id: params.userId,
        token: params.token,
        platform: params.platform,
        device_manufacturer: (params.deviceManufacturer || '').slice(0, 80),
        device_model: (params.deviceModel || '').slice(0, 120),
        app_version: (params.appVersion || '').slice(0, 40),
        updated_at: nowIso,
        created_at: nowIso,
      })
      .onConflictDoUpdate({
        target: nativePushTokens.token,
        set: {
          user_id: params.userId,
          platform: params.platform,
          device_manufacturer: (params.deviceManufacturer || '').slice(0, 80),
          device_model: (params.deviceModel || '').slice(0, 120),
          app_version: (params.appVersion || '').slice(0, 40),
          updated_at: nowIso,
        },
      });
  } catch (error) {
    console.error('Failed to save native push token:', error);
    throw new Error('Database write failed. Please try again later.', { cause: error });
  }
}

export async function deleteNativePushToken(userId: number, token?: string): Promise<void> {
  try {
    if (token) {
      await db
        .delete(nativePushTokens)
        .where(and(eq(nativePushTokens.user_id, userId), eq(nativePushTokens.token, token)));
    } else {
      await db.delete(nativePushTokens).where(eq(nativePushTokens.user_id, userId));
    }
  } catch (error) {
    console.error('Failed to delete native push token:', error);
    throw new Error('Database write failed. Please try again later.', { cause: error });
  }
}

export async function getUserNativePushStatus(
  userId: number,
  token?: string
): Promise<{
  count: number;
  tokenMatched: boolean;
  devices: Array<{ platform: string; manufacturer: string; model: string; updatedAt: string }>;
  fcmLastError: string | null;
}> {
  const rows = await db
    .select({
      token: nativePushTokens.token,
      platform: nativePushTokens.platform,
      device_manufacturer: nativePushTokens.device_manufacturer,
      device_model: nativePushTokens.device_model,
      updated_at: nativePushTokens.updated_at,
    })
    .from(nativePushTokens)
    .where(eq(nativePushTokens.user_id, userId));

  const trimmed = (token || '').trim();
  const tokenMatched = trimmed ? rows.some((r) => r.token === trimmed) : rows.length > 0;
  return {
    count: rows.length,
    tokenMatched,
    devices: rows.map((r) => ({
      platform: r.platform,
      manufacturer: r.device_manufacturer,
      model: r.device_model,
      updatedAt: r.updated_at,
    })),
    fcmLastError: lastFcmErrorReason,
  };
}

export async function getUserPushSubscriptionStatus(
  userId: number,
  endpoint?: string
): Promise<{
  count: number;
  endpointMatched: boolean;
  endpoints: Array<{ host: string; isFcm: boolean; createdAt: string }>;
}> {
  const rows = await db
    .select({
      id: pushSubscriptions.id,
      endpoint: pushSubscriptions.endpoint,
      created_at: pushSubscriptions.created_at,
    })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.user_id, userId));

  const trimmed = (endpoint || '').trim();
  const endpointMatched = trimmed ? rows.some((r) => r.endpoint === trimmed) : rows.length > 0;
  const endpoints = rows.map((r) => {
    let host = 'push-service';
    try {
      host = new URL(r.endpoint).hostname || 'push-service';
    } catch {
      // ignore invalid URL
    }
    return {
      host,
      isFcm: host.includes('fcm.googleapis.com') || host.includes('google'),
      createdAt: r.created_at,
    };
  });
  return { count: rows.length, endpointMatched, endpoints };
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  tag?: string;
  orderId?: number;
  urgent?: boolean;
  soundMode?: 'loud' | 'repeat' | 'soft';
  persistent?: boolean;
  targetRole?: 'courier' | 'client' | 'admin' | 'staff';
  eventType?: string;
  isFull?: boolean;
  isScheduled?: boolean;
  isSiren?: boolean;
  reactivated?: boolean;
  url?: string;
  nativeOnly?: boolean;
}

export interface PushDeliverySummary {
  totalSubscriptions: number;
  sent: number;
  failed: number;
  removed: number;
  nativeTotal: number;
  nativeSent: number;
  nativeFailed: number;
  errors: string[];
}

async function sendNativeFcmToUsers(
  uniqueIds: number[],
  payload: PushNotificationPayload
): Promise<{ total: number; sent: number; failed: number; removed: number; errors: string[] }> {
  const res = { total: 0, sent: 0, failed: 0, removed: 0, errors: [] as string[] };
  if (uniqueIds.length === 0) return res;

  const nativeRows = await db
    .select({
      id: nativePushTokens.id,
      token: nativePushTokens.token,
      platform: nativePushTokens.platform,
    })
    .from(nativePushTokens)
    .where(inArray(nativePushTokens.user_id, uniqueIds));

  res.total = nativeRows.length;
  if (nativeRows.length === 0) return res;

  const { messaging, hasExplicitServiceAccount, projectId } = await resolveFcmMessagingAsync();
  if (!messaging) {
    res.failed = nativeRows.length;
    res.errors.push(lastFcmErrorReason || 'FCM Admin não inicializado');
    return res;
  }

  const isStopEvent = payload.eventType === 'order_alert_stop';
  const isUrgent = !isStopEvent && payload.urgent !== false;
  const useHighAndroidPriority = isUrgent || isStopEvent;
  const isSiren = Boolean(
    payload.isSiren ||
      payload.isFull ||
      payload.isScheduled ||
      payload.eventType === 'scheduled_opened' ||
      payload.eventType === 'emergency_alert'
  );
  const dataFields: Record<string, string> = {
    title: payload.title,
    body: payload.body,
    orderId: payload.orderId ? String(payload.orderId) : '',
    eventType: payload.eventType || 'order_alert',
    soundMode: payload.soundMode || (isUrgent ? 'loud' : 'soft'),
    targetRole: payload.targetRole || 'courier',
    isFull: payload.isFull ? '1' : '0',
    isScheduled: payload.isScheduled ? '1' : '0',
    isSiren: isSiren ? '1' : '0',
    reactivated: payload.reactivated ? '1' : '0',
    urgent: isUrgent ? '1' : '0',
    wakeScreen: isUrgent ? '1' : '0',
    priority: isUrgent ? 'max' : 'high',
    channelId: isSiren
      ? 'superexpress_rides_siren_v4'
      : isUrgent
      ? 'superexpress_rides_urgent_v4'
      : 'superexpress_general',
    persistent: payload.persistent !== false ? '1' : '0',
    tag: payload.tag || (payload.orderId ? `order-${payload.orderId}` : 'motoboy-alert'),
    url: payload.url || '/',
    createdAtMs: String(Date.now()),
  };

  const collapseKey =
    isStopEvent && payload.orderId
      ? `ride-stop-${payload.orderId}`
      : payload.eventType === 'order_alert_repeat' && payload.orderId
      ? `ride-repeat-${payload.orderId}`
      : undefined;

  const sendAll = Promise.allSettled(
    nativeRows.map(async (row) => {
      try {
        if (row.platform !== 'android') {
          return;
        }
        // Android: data-only HIGH priority so RideAlertMessagingService.onMessageReceived ALWAYS wakes up,
        // even when screen is off, in Doze mode, or killed by system/OEM battery manager.
        await messaging.send({
          token: row.token,
          data: dataFields,
          android: {
            priority: useHighAndroidPriority ? 'high' : 'normal',
            ttl: isStopEvent ? 120000 : isUrgent ? 3600000 : 300000,
            directBootOk: true,
            ...(collapseKey ? { collapseKey } : {}),
          },
        });
        res.sent += 1;
        lastFcmErrorReason = null;
      } catch (err: any) {
        res.failed += 1;
        const code = String(err?.code || '');
        const msg = String(err?.message || code || 'FCM send error');
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token'
        ) {
          await db.delete(nativePushTokens).where(eq(nativePushTokens.id, row.id));
          res.removed += 1;
        }
        const androidProj = getAndroidGoogleServicesProjectId();
        if (
          code === 'messaging/mismatched-credential' ||
          msg.includes('cloudmessaging.messages.create') ||
          msg.includes('PERMISSION_DENIED') ||
          !hasExplicitServiceAccount
        ) {
          lastFcmErrorReason = androidProj && projectId && androidProj !== projectId
            ? `Divergência Firebase: Android APK usa "${androidProj}", mas o servidor usa "${projectId}". Configure FCM_SERVICE_ACCOUNT_JSON do projeto "${androidProj}".`
            : 'FCM HTTP v1 sem credencial de Service Account válida (configure FCM_SERVICE_ACCOUNT_JSON).';
        } else {
          lastFcmErrorReason = code || msg;
        }
        if (res.errors.length < 5) res.errors.push(lastFcmErrorReason);
      }
    })
  );

  await Promise.race([sendAll, new Promise<void>((resolve) => setTimeout(resolve, 8000))]);
  return res;
}

export async function sendPushToUsers(
  userIds: number[],
  payload: PushNotificationPayload
): Promise<PushDeliverySummary> {
  const summary: PushDeliverySummary = {
    totalSubscriptions: 0,
    sent: 0,
    failed: 0,
    removed: 0,
    nativeTotal: 0,
    nativeSent: 0,
    nativeFailed: 0,
    errors: [],
  };

  const uniqueIds = Array.from(new Set(userIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (uniqueIds.length === 0) return summary;

  await ensureVapidKeys();

  const subs = payload.nativeOnly
    ? []
    : await db
        .select({
          id: pushSubscriptions.id,
          user_id: pushSubscriptions.user_id,
          endpoint: pushSubscriptions.endpoint,
          p256dh: pushSubscriptions.p256dh,
          auth: pushSubscriptions.auth,
        })
        .from(pushSubscriptions)
        .where(inArray(pushSubscriptions.user_id, uniqueIds));

  summary.totalSubscriptions = subs.length;

  const bodyStr = JSON.stringify({
    ...payload,
    urgent: payload.urgent !== false,
    createdAtMs: Date.now(),
  });
  const isUrgent = payload.urgent !== false;
  const ttlSeconds = isUrgent ? 3600 : 300;
  const urgency: 'high' | 'normal' = isUrgent ? 'high' : 'normal';

  const sendWebPushAll =
    subs.length > 0
      ? Promise.allSettled(
          subs.map(async (sub) => {
            try {
              await webpush.sendNotification(
                {
                  endpoint: sub.endpoint,
                  keys: {
                    p256dh: sub.p256dh,
                    auth: sub.auth,
                  },
                },
                bodyStr,
                {
                  TTL: ttlSeconds,
                  urgency,
                  timeout: 6000,
                } as any
              );
              summary.sent += 1;
            } catch (err: any) {
              const statusCode = Number(err?.statusCode || 0);
              summary.failed += 1;
              if (statusCode === 404 || statusCode === 410) {
                await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
                summary.removed += 1;
              }
              const msg = statusCode ? `HTTP ${statusCode}` : String(err?.message || 'Push send error');
              if (summary.errors.length < 5) summary.errors.push(msg);
              console.warn('[WebPush] Delivery failure for sub', sub.id, msg);
            }
          })
        )
      : Promise.resolve();

  const [, nativeResult] = await Promise.all([
    Promise.race([sendWebPushAll, new Promise<void>((resolve) => setTimeout(resolve, 8000))]),
    sendNativeFcmToUsers(uniqueIds, payload),
  ]);

  summary.nativeTotal = nativeResult.total;
  summary.nativeSent = nativeResult.sent;
  summary.nativeFailed = nativeResult.failed;
  summary.removed += nativeResult.removed;
  for (const err of nativeResult.errors) {
    if (summary.errors.length < 8) summary.errors.push(err);
  }

  if (summary.totalSubscriptions > 0 || summary.nativeTotal > 0) {
    console.log(
      `[PushDual] event=${payload.eventType || 'generic'} urgency=${urgency} web=${summary.sent}/${summary.totalSubscriptions} native=${summary.nativeSent}/${summary.nativeTotal} failed=${summary.failed + summary.nativeFailed}`
    );
  }

  return summary;
}

