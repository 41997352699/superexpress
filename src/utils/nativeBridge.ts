import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Network } from '@capacitor/network';
import { PushNotifications, type ActionPerformed, type PushNotificationSchema, type Token } from '@capacitor/push-notifications';
import { apiFetch, getStoredToken } from './api';

const DEFAULT_NATIVE_API_BASE = 'https://super-express-motoboy.ai.studio';
const RETIRED_NATIVE_API_BASES = new Set([
  'https://ais-pre-pr45bwi2r7bqw43jjeww5w-373480780393.us-east1.run.app',
  'https://super-express-motoboy-1.ai.studio',
]);
const NATIVE_TOKEN_STORAGE_KEY = 'se_native_push_token_v1';

export interface NativeDeviceInfo {
  platform: 'android' | 'ios';
  manufacturer: string;
  rawManufacturer: string;
  model: string;
  sdkInt: number;
  ignoringBatteryOptimizations: boolean;
  fullScreenIntentAllowed?: boolean;
  overlayAllowed?: boolean;
  notificationsEnabled: boolean;
  fcmToken: string | null;
  customTrackName: string | null;
  customAlertRingtoneName?: string | null;
  customAlertSaved?: boolean;
  continuousStatus: 'stopped' | 'playing' | 'paused';
  standbyActive?: boolean;
  alarmVolumePct?: number;
  musicVolumePct?: number;
  lastAlertSource?: string;
  lastTtsStatus?: string;
  lastAlertError?: string | null;
  batteryLevel?: number;
  batteryCharging?: boolean;
  locationForegroundGranted?: boolean;
  locationBackgroundGranted?: boolean;
  backgroundRestricted?: boolean;
  exactAlarmsAllowed?: boolean;
  postNotificationsGranted?: boolean;
  vibratePermissionGranted?: boolean;
  urgentChannelImportance?: number;
  urgentChannelSoundOk?: boolean;
  urgentChannelVibrationOk?: boolean;
  sirenChannelSoundOk?: boolean;
  fgsChannelImportance?: number;
  ringerMode?: 'normal' | 'vibrate' | 'silent';
  ringVolumePct?: number;
  fcmConfigured?: boolean;
}

export interface NativeContinuousStateEvent {
  status: 'stopped' | 'playing' | 'paused';
  sourceType: string;
  volume: number;
  ducked: boolean;
  totalElapsedSec: number;
}

export interface SuperExpressAudioNativePlugin {
  getDeviceInfo(): Promise<NativeDeviceInfo>;
  requestBatteryOptimizationExemption(): Promise<{
    opened: boolean;
    ignoringBatteryOptimizations: boolean;
    isIos?: boolean;
  }>;
  openManufacturerBatterySettings(): Promise<{ opened: boolean }>;
  openNotificationSettings(): Promise<{ opened: boolean }>;
  openUrgentChannelSettings(opts?: { channelId?: string }): Promise<{ opened: boolean }>;
  openFullScreenIntentSettings(): Promise<{ opened: boolean; fullScreenIntentAllowed?: boolean }>;
  openOverlaySettings(): Promise<{ opened: boolean; overlayAllowed?: boolean }>;
  openExactAlarmSettings(): Promise<{ opened: boolean; exactAlarmsAllowed?: boolean }>;
  requestNotificationPermission(): Promise<{ granted: boolean; notificationsEnabled?: boolean }>;
  getFcmToken(): Promise<{ configured: boolean; token: string | null }>;
  syncAlertConfig(cfg: {
    volume?: number;
    alertType?: string;
    vibrationEnabled?: boolean;
    maxRepeats?: number;
    repeatIntervalSec?: number;
    soundEnabled?: boolean;
    userRole?: string;
    userId?: number;
    isOnline?: boolean;
  }): Promise<{ ok: boolean }>;
  startContinuousAudio(opts: { sourceType?: string; volume?: number }): Promise<{ ok: boolean }>;
  pauseContinuousAudio(): Promise<{ ok: boolean }>;
  stopContinuousAudio(): Promise<{ ok: boolean }>;
  setContinuousVolume(opts: { volume: number }): Promise<{ ok: boolean }>;
  saveCustomContinuousTrack(opts: {
    base64Data: string;
    fileName: string;
  }): Promise<{ ok: boolean; fileName: string }>;
  clearCustomContinuousTrack(): Promise<{ ok: boolean }>;
  saveCustomAlertRingtone(opts: {
    base64Data: string;
    fileName: string;
  }): Promise<{ ok: boolean; fileName: string }>;
  clearCustomAlertRingtone(): Promise<{ ok: boolean }>;
  triggerNativeRideAlert(opts: {
    title?: string;
    body?: string;
    orderId?: string;
    isSiren?: boolean;
    delaySeconds?: number;
    volume?: number;
    alertType?: string;
    vibrationEnabled?: boolean;
    maxRepeats?: number;
    repeatIntervalSec?: number;
  }): Promise<{ ok: boolean; scheduled?: boolean; delaySeconds?: number }>;
  stopNativeRideAlert(opts?: { orderId?: string }): Promise<{ ok: boolean }>;
  startStandbyService(opts?: {
    apiBase?: string;
    authToken?: string;
    userId?: number;
    isOnline?: boolean;
  }): Promise<{ ok: boolean }>;
  stopStandbyService(): Promise<{ ok: boolean }>;
  startRideTracking(opts: { apiBase: string; authToken: string }): Promise<{ ok: boolean }>;
  stopRideTracking(): Promise<{ ok: boolean }>;
  getLocationPermissionStatus(): Promise<{
    foregroundGranted: boolean;
    backgroundGranted: boolean;
    sdkInt: number;
    ignoringBatteryOptimizations?: boolean;
    fullScreenIntentAllowed?: boolean;
    overlayAllowed?: boolean;
  }>;
  requestForegroundLocationPermission(): Promise<{
    requested: boolean;
    foregroundGranted: boolean;
    backgroundGranted: boolean;
  }>;
  requestBackgroundLocationPermission(): Promise<{
    openedSettings?: boolean;
    requestedForegroundFirst?: boolean;
    foregroundGranted: boolean;
    backgroundGranted: boolean;
  }>;
  getBatteryStatus(): Promise<{ level: number | null; isCharging: boolean }>;
  syncTelemetrySession(opts: {
    apiBase: string;
    authToken: string;
    enabled: boolean;
    userId?: number;
    isOnline?: boolean;
  }): Promise<{ ok: boolean }>;
  consumePendingRideOpen(): Promise<{ orderId: string | null }>;
  minimizeApp(): Promise<{ ok: boolean; iosHomeHint?: boolean }>;
  shareApp(opts: { title: string; text: string; url: string }): Promise<{ ok: boolean }>;
  addListener(
    eventName: 'continuousStateChanged',
    listenerFunc: (data: NativeContinuousStateEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'fcmTokenRefresh',
    listenerFunc: (data: { token: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'notificationRideOpened',
    listenerFunc: (data: { orderId: string }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'batteryChanged',
    listenerFunc: (data: { level: number; isCharging: boolean }) => void
  ): Promise<PluginListenerHandle>;
  getCurrentNativeLocation(): Promise<{
    lat: number | null;
    lng: number | null;
    heading?: number | null;
    speed?: number | null;
    fix_at_ms?: number | null;
    fix_age_ms?: number | null;
  }>;
  addListener(
    eventName: 'locationPermissionChanged',
    listenerFunc: (data: {
      foregroundGranted: boolean;
      backgroundGranted: boolean;
      notificationsEnabled?: boolean;
      sdkInt: number;
      ignoringBatteryOptimizations?: boolean;
      fullScreenIntentAllowed?: boolean;
      overlayAllowed?: boolean;
    }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'nativeLocationUpdate',
    listenerFunc: (data: {
      lat: number;
      lng: number;
      heading?: number | null;
      speed?: number | null;
      fix_at_ms?: number | null;
      fix_age_ms?: number | null;
    }) => void
  ): Promise<PluginListenerHandle>;
}

export const SuperExpressAudio = registerPlugin<SuperExpressAudioNativePlugin>('SuperExpressAudio');

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getNativePlatform(): 'android' | 'ios' | 'web' {
  if (!isNativeApp()) return 'web';
  const p = Capacitor.getPlatform();
  if (p === 'android') return 'android';
  if (p === 'ios') return 'ios';
  return 'web';
}

export function getApiBaseUrl(): string {
  if (!isNativeApp()) return '';
  const envBase = (import.meta as any).env?.VITE_API_BASE_URL;
  const raw = typeof envBase === 'string' && envBase.trim() ? envBase.trim() : DEFAULT_NATIVE_API_BASE;
  const cleaned = raw.replace(/\/+$/, '');
  return RETIRED_NATIVE_API_BASES.has(cleaned) ? DEFAULT_NATIVE_API_BASE : cleaned;
}

export function resolveApiUrl(url: string): string {
  if (!url || /^https?:\/\//i.test(url) || !isNativeApp()) return url;
  const normalized = url.startsWith('/') ? url : `/${url}`;
  return `${getApiBaseUrl()}${normalized}`;
}

export function resolveWsUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (!isNativeApp()) {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}${normalized}`;
  }
  const base = getApiBaseUrl();
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  return `${wsBase}${normalized}`;
}

let cachedDeviceInfo: NativeDeviceInfo | null = null;

export async function getNativeDeviceInfo(forceRefresh = false): Promise<NativeDeviceInfo | null> {
  if (!isNativeApp()) return null;
  if (cachedDeviceInfo && !forceRefresh) return cachedDeviceInfo;
  try {
    const info = await SuperExpressAudio.getDeviceInfo();
    cachedDeviceInfo = info;
    return info;
  } catch {
    return cachedDeviceInfo;
  }
}

export function getStoredNativePushToken(): string | null {
  try {
    return localStorage.getItem(NATIVE_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeNativePushToken(token: string | null) {
  try {
    if (token) {
      localStorage.setItem(NATIVE_TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(NATIVE_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage restriction
  }
}

export async function registerNativeTokenOnServer(
  token: string,
  tokenType: 'fcm' | 'apns' = 'fcm'
): Promise<boolean> {
  if (!token || !getStoredToken()) return false;
  try {
    storeNativePushToken(token);
    const info = await getNativeDeviceInfo(true);
    const platform = info?.platform || (getNativePlatform() === 'ios' ? 'ios' : 'android');
    await apiFetch('/api/push/native/register', {
      method: 'POST',
      body: JSON.stringify({
        token,
        platform,
        manufacturer: info?.manufacturer || undefined,
        model: info?.model || undefined,
        tokenType,
      }),
    });
    return true;
  } catch {
    return false;
  }
}

export async function unregisterNativePushFromServer(): Promise<void> {
  if (!isNativeApp()) return;
  const token = getStoredNativePushToken();
  if (!token) return;
  try {
    if (getStoredToken()) {
      await apiFetch('/api/push/native/unregister', {
        method: 'POST',
        body: JSON.stringify({ token }),
      }).catch(() => {});
    }
  } finally {
    storeNativePushToken(null);
  }
}

export interface NativePushHandlers {
  onRidePushReceived?: (data: Record<string, any>) => void;
  onRidePushAction?: (orderId?: number, data?: Record<string, any>) => void;
  onTokenSynced?: (ok: boolean) => void;
}

let pushListenersInitialized = false;
let activePushHandlers: NativePushHandlers = {};
let queuedNativeOrderId: number | null = null;

function dispatchNativeRideOpen(rawOrderId: unknown, data?: Record<string, any>) {
  const num = rawOrderId != null ? Number(rawOrderId) : NaN;
  const orderId = Number.isFinite(num) && num > 0 ? num : undefined;
  if (!orderId) return;
  if (activePushHandlers.onRidePushAction) {
    activePushHandlers.onRidePushAction(orderId, data);
  } else {
    queuedNativeOrderId = orderId;
  }
}

export async function consumePendingNativeRideOpen(): Promise<number | null> {
  if (queuedNativeOrderId != null) {
    const id = queuedNativeOrderId;
    queuedNativeOrderId = null;
    return id;
  }
  if (!isNativeApp() || getNativePlatform() !== 'android') return null;
  try {
    const res = await SuperExpressAudio.consumePendingRideOpen();
    const num = res?.orderId != null ? Number(res.orderId) : NaN;
    return Number.isFinite(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

export async function initNativePushAndListeners(handlers: NativePushHandlers): Promise<void> {
  activePushHandlers = handlers;
  if (!isNativeApp()) return;

  if (queuedNativeOrderId != null && activePushHandlers.onRidePushAction) {
    const oid = queuedNativeOrderId;
    queuedNativeOrderId = null;
    activePushHandlers.onRidePushAction(oid);
  }

  if (!pushListenersInitialized) {
    pushListenersInitialized = true;

    PushNotifications.addListener('registration', async (tokenObj: Token) => {
      const val = tokenObj?.value;
      if (!val) return;
      const platform = getNativePlatform();
      if (platform === 'ios') {
        // On iOS without FirebaseMessaging pod, registration returns APNs hex token;
        // if FirebaseMessaging is active, getFcmToken() returns the real FCM token.
        const fcmRes = await SuperExpressAudio.getFcmToken().catch(() => ({
          configured: false,
          token: null,
        }));
        if (fcmRes.configured && fcmRes.token) {
          const ok = await registerNativeTokenOnServer(fcmRes.token, 'fcm');
          activePushHandlers.onTokenSynced?.(ok);
        } else {
          const ok = await registerNativeTokenOnServer(val, 'apns');
          activePushHandlers.onTokenSynced?.(ok);
        }
      } else {
        const ok = await registerNativeTokenOnServer(val, 'fcm');
        activePushHandlers.onTokenSynced?.(ok);
      }
    });

    PushNotifications.addListener('registrationError', () => {
      activePushHandlers.onTokenSynced?.(false);
    });

    PushNotifications.addListener('pushNotificationReceived', (notification: PushNotificationSchema) => {
      const data = (notification?.data || {}) as Record<string, any>;
      activePushHandlers.onRidePushReceived?.(data);
    });

    PushNotifications.addListener('pushNotificationActionPerformed', (action: ActionPerformed) => {
      const data = (action?.notification?.data || {}) as Record<string, any>;
      const rawOrderId = data.orderId ?? data.order_id;
      const num = rawOrderId ? Number(rawOrderId) : NaN;
      if (Number.isFinite(num) && num > 0) {
        dispatchNativeRideOpen(num, data);
      } else {
        activePushHandlers.onRidePushAction?.(undefined, data);
      }
    });

    SuperExpressAudio.addListener('notificationRideOpened', (data) => {
      if (data?.orderId) {
        dispatchNativeRideOpen(data.orderId, data);
      }
    }).catch(() => {});

    SuperExpressAudio.addListener('fcmTokenRefresh', async ({ token }) => {
      if (!token) return;
      const ok = await registerNativeTokenOnServer(token, 'fcm');
      activePushHandlers.onTokenSynced?.(ok);
    }).catch(() => {});
  }

  try {
    const pendingFromNative = await consumePendingNativeRideOpen();
    if (pendingFromNative != null && activePushHandlers.onRidePushAction) {
      activePushHandlers.onRidePushAction(pendingFromNative);
    }
    const perm = await PushNotifications.checkPermissions().catch(() => ({ receive: 'prompt' as const }));
    const info = await getNativeDeviceInfo(true);
    const fcmRes = await SuperExpressAudio.getFcmToken().catch(() => ({
      configured: false,
      token: null,
    }));
    if (fcmRes.configured && fcmRes.token) {
      storeNativePushToken(fcmRes.token);
      if (getStoredToken()) {
        const ok = await registerNativeTokenOnServer(fcmRes.token, 'fcm');
        activePushHandlers.onTokenSynced?.(ok);
      }
    }
    if (perm.receive === 'granted' || info?.notificationsEnabled) {
      if (getNativePlatform() === 'ios' || getNativePlatform() === 'android' || fcmRes.configured) {
        await PushNotifications.register().catch(() => {});
      }
    }
  } catch {
    // ignore push startup failure
  }
}

export async function requestAndSyncNativePush(): Promise<{
  granted: boolean;
  synced: boolean;
  fcmConfigured: boolean;
  platform: 'android' | 'ios' | 'web';
}> {
  const platform = getNativePlatform();
  if (!isNativeApp()) {
    return { granted: false, synced: false, fcmConfigured: false, platform: 'web' };
  }
  try {
    let status = await PushNotifications.checkPermissions().catch(() => ({ receive: 'prompt' as const }));
    if (status.receive !== 'granted') {
      status = await PushNotifications.requestPermissions().catch(() => status);
    }
    let granted = status.receive === 'granted';

    if (!granted && platform === 'android') {
      const directPerm = await SuperExpressAudio.requestNotificationPermission().catch(() => null);
      if (directPerm?.granted || directPerm?.notificationsEnabled) {
        granted = true;
      }
    }

    if (!granted) {
      const info = await getNativeDeviceInfo(true);
      if (info?.notificationsEnabled) {
        granted = true;
      }
    }

    if (!granted) {
      return { granted: false, synced: false, fcmConfigured: false, platform };
    }

    const fcmRes = await SuperExpressAudio.getFcmToken().catch(() => ({
      configured: false,
      token: null,
    }));
    if (platform === 'ios' || fcmRes.configured) {
      await PushNotifications.register().catch(() => {});
    }
    const tokenToSave = fcmRes.token || getStoredNativePushToken();
    const synced = tokenToSave
      ? await registerNativeTokenOnServer(tokenToSave, fcmRes.configured ? 'fcm' : 'apns')
      : false;
    return {
      granted: true,
      synced,
      fcmConfigured: Boolean(fcmRes.configured && fcmRes.token),
      platform,
    };
  } catch {
    const info = await getNativeDeviceInfo(true);
    return {
      granted: Boolean(info?.notificationsEnabled),
      synced: false,
      fcmConfigured: false,
      platform,
    };
  }
}

export async function checkNativeNotificationGranted(): Promise<boolean> {
  if (!isNativeApp()) return false;
  try {
    const res = await PushNotifications.checkPermissions();
    if (res.receive === 'granted') return true;
    const info = await getNativeDeviceInfo(true);
    return Boolean(info?.notificationsEnabled);
  } catch {
    return false;
  }
}

export async function syncNativeAlertConfig(cfg: {
  volume?: number;
  alertType?: string;
  vibrationEnabled?: boolean;
  maxRepeats?: number;
  repeatIntervalSec?: number;
  soundEnabled?: boolean;
  userRole?: string;
  userId?: number;
  isOnline?: boolean;
}): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await SuperExpressAudio.syncAlertConfig(cfg);
  } catch {
    // ignore
  }
}

export async function saveNativeCustomAlertRingtone(
  base64Data: string,
  fileName: string
): Promise<boolean> {
  if (!isNativeApp()) return false;
  try {
    await SuperExpressAudio.saveCustomAlertRingtone({ base64Data, fileName });
    return true;
  } catch {
    return false;
  }
}

export async function clearNativeCustomAlertRingtone(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await SuperExpressAudio.clearCustomAlertRingtone();
  } catch {
    // ignore
  }
}

export async function triggerNativeDelayedTest(opts: {
  title?: string;
  body?: string;
  orderId?: string;
  isSiren?: boolean;
  delaySeconds?: number;
  volume?: number;
  alertType?: string;
  vibrationEnabled?: boolean;
  maxRepeats?: number;
  repeatIntervalSec?: number;
}): Promise<{ ok: boolean; scheduled?: boolean }> {
  if (!isNativeApp()) return { ok: false };
  return SuperExpressAudio.triggerNativeRideAlert(opts);
}

export async function stopNativeRideAlert(orderId?: number | string): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await SuperExpressAudio.stopNativeRideAlert(
      orderId != null ? { orderId: String(orderId) } : undefined
    );
  } catch {
    // ignore
  }
}

export async function startNativeStandbyService(opts?: {
  userId?: number;
  isOnline?: boolean;
}): Promise<void> {
  if (!isNativeApp() || getNativePlatform() !== 'android') return;
  try {
    const authToken = getStoredToken() || '';
    await SuperExpressAudio.startStandbyService({
      apiBase: getApiBaseUrl() || DEFAULT_NATIVE_API_BASE,
      authToken,
      ...(opts?.userId ? { userId: opts.userId } : {}),
      ...(typeof opts?.isOnline === 'boolean' ? { isOnline: opts.isOnline } : {}),
    });
  } catch {
    // ignore
  }
}

export async function stopNativeStandbyService(): Promise<void> {
  if (!isNativeApp() || getNativePlatform() !== 'android') return;
  try {
    await SuperExpressAudio.stopStandbyService();
  } catch {
    // ignore
  }
}

export async function startNativeRideTracking(): Promise<void> {
  if (!isNativeApp() || getNativePlatform() !== 'android') return;
  const authToken = getStoredToken();
  if (!authToken) return;
  try {
    await SuperExpressAudio.startRideTracking({
      apiBase: getApiBaseUrl() || DEFAULT_NATIVE_API_BASE,
      authToken,
    });
  } catch {
    // ignore
  }
}

export async function stopNativeRideTracking(): Promise<void> {
  if (!isNativeApp() || getNativePlatform() !== 'android') return;
  try {
    await SuperExpressAudio.stopRideTracking();
  } catch {
    // ignore
  }
}

export async function getNativeLocationPermissionStatus(): Promise<{
  foregroundGranted: boolean;
  backgroundGranted: boolean;
  sdkInt: number;
  ignoringBatteryOptimizations?: boolean;
} | null> {
  if (!isNativeApp() || getNativePlatform() !== 'android') return null;
  try {
    return await SuperExpressAudio.getLocationPermissionStatus();
  } catch {
    return null;
  }
}

export async function requestNativeForegroundLocation(): Promise<{
  requested: boolean;
  foregroundGranted: boolean;
  backgroundGranted: boolean;
}> {
  if (!isNativeApp() || getNativePlatform() !== 'android') {
    return { requested: false, foregroundGranted: false, backgroundGranted: false };
  }
  try {
    return await SuperExpressAudio.requestForegroundLocationPermission();
  } catch {
    return { requested: false, foregroundGranted: false, backgroundGranted: false };
  }
}

export async function requestNativeBackgroundLocation(): Promise<{
  openedSettings?: boolean;
  requestedForegroundFirst?: boolean;
  foregroundGranted: boolean;
  backgroundGranted: boolean;
}> {
  if (!isNativeApp() || getNativePlatform() !== 'android') {
    return { openedSettings: false, foregroundGranted: false, backgroundGranted: false };
  }
  try {
    return await SuperExpressAudio.requestBackgroundLocationPermission();
  } catch {
    return { openedSettings: false, foregroundGranted: false, backgroundGranted: false };
  }
}

export function subscribeNativeLocationPermissionChanges(
  cb: (status: {
    foregroundGranted: boolean;
    backgroundGranted: boolean;
    notificationsEnabled?: boolean;
    sdkInt: number;
    ignoringBatteryOptimizations?: boolean;
    fullScreenIntentAllowed?: boolean;
    overlayAllowed?: boolean;
  }) => void
): () => void {
  if (!isNativeApp() || getNativePlatform() !== 'android') return () => {};
  let handle: PluginListenerHandle | null = null;
  let cancelled = false;

  SuperExpressAudio.addListener('locationPermissionChanged', (data) => {
    if (data && typeof data.foregroundGranted === 'boolean') {
      cb({
        foregroundGranted: Boolean(data.foregroundGranted),
        backgroundGranted: Boolean(data.backgroundGranted),
        ...(typeof data.notificationsEnabled === 'boolean'
          ? { notificationsEnabled: Boolean(data.notificationsEnabled) }
          : {}),
        sdkInt: Number(data.sdkInt || 0),
        ...(typeof data.ignoringBatteryOptimizations === 'boolean'
          ? { ignoringBatteryOptimizations: Boolean(data.ignoringBatteryOptimizations) }
          : {}),
        ...(typeof data.fullScreenIntentAllowed === 'boolean'
          ? { fullScreenIntentAllowed: Boolean(data.fullScreenIntentAllowed) }
          : {}),
        ...(typeof data.overlayAllowed === 'boolean'
          ? { overlayAllowed: Boolean(data.overlayAllowed) }
          : {}),
      });
    }
  })
    .then((h) => {
      if (cancelled) {
        h.remove().catch(() => {});
      } else {
        handle = h;
      }
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    handle?.remove().catch(() => {});
  };
}

export async function getNativeCurrentLocation(): Promise<{
  lat: number;
  lng: number;
  heading?: number | null;
  speed?: number | null;
  fix_at_ms?: number | null;
  fix_age_ms?: number | null;
} | null> {
  if (!isNativeApp() || getNativePlatform() !== 'android') return null;
  try {
    const res = await SuperExpressAudio.getCurrentNativeLocation();
    if (
      res &&
      typeof res.lat === 'number' &&
      typeof res.lng === 'number' &&
      Number.isFinite(res.lat) &&
      Number.isFinite(res.lng) &&
      !(res.lat === 0 && res.lng === 0)
    ) {
      return {
        lat: res.lat,
        lng: res.lng,
        heading: typeof res.heading === 'number' && Number.isFinite(res.heading) ? res.heading : null,
        speed: typeof res.speed === 'number' && Number.isFinite(res.speed) ? res.speed : null,
        fix_at_ms:
          typeof res.fix_at_ms === 'number' && Number.isFinite(res.fix_at_ms)
            ? res.fix_at_ms
            : null,
        fix_age_ms:
          typeof res.fix_age_ms === 'number' && Number.isFinite(res.fix_age_ms)
            ? res.fix_age_ms
            : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function subscribeNativeLocationUpdates(
  cb: (loc: {
    lat: number;
    lng: number;
    heading?: number | null;
    speed?: number | null;
    fix_at_ms?: number | null;
    fix_age_ms?: number | null;
  }) => void
): () => void {
  if (!isNativeApp() || getNativePlatform() !== 'android') return () => {};
  let handle: PluginListenerHandle | null = null;
  let cancelled = false;

  SuperExpressAudio.addListener('nativeLocationUpdate', (data) => {
    if (
      data &&
      typeof data.lat === 'number' &&
      typeof data.lng === 'number' &&
      Number.isFinite(data.lat) &&
      Number.isFinite(data.lng) &&
      !(data.lat === 0 && data.lng === 0)
    ) {
      cb({
        lat: data.lat,
        lng: data.lng,
        heading: typeof data.heading === 'number' && Number.isFinite(data.heading) ? data.heading : null,
        speed: typeof data.speed === 'number' && Number.isFinite(data.speed) ? data.speed : null,
        fix_at_ms:
          typeof data.fix_at_ms === 'number' && Number.isFinite(data.fix_at_ms)
            ? data.fix_at_ms
            : null,
        fix_age_ms:
          typeof data.fix_age_ms === 'number' && Number.isFinite(data.fix_age_ms)
            ? data.fix_age_ms
            : null,
      });
    }
  })
    .then((h) => {
      if (cancelled) {
        h.remove().catch(() => {});
      } else {
        handle = h;
      }
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    handle?.remove().catch(() => {});
  };
}

export async function getNativeBatteryStatus(): Promise<{ level: number; isCharging: boolean } | null> {
  if (!isNativeApp() || getNativePlatform() !== 'android') return null;
  try {
    const res = await SuperExpressAudio.getBatteryStatus();
    if (res && typeof res.level === 'number' && Number.isFinite(res.level)) {
      return {
        level: Math.max(0, Math.min(100, Math.round(res.level))),
        isCharging: Boolean(res.isCharging),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function syncNativeTelemetrySession(
  enabled: boolean,
  opts?: { userId?: number; isOnline?: boolean }
): Promise<void> {
  if (!isNativeApp() || getNativePlatform() !== 'android') return;
  const authToken = getStoredToken() || '';
  try {
    await SuperExpressAudio.syncTelemetrySession({
      apiBase: getApiBaseUrl() || DEFAULT_NATIVE_API_BASE,
      authToken: enabled ? authToken : '',
      enabled: Boolean(enabled && authToken),
      ...(opts?.userId ? { userId: opts.userId } : {}),
      ...(typeof opts?.isOnline === 'boolean' ? { isOnline: opts.isOnline } : {}),
    });
  } catch {
    // ignore
  }
}

export function subscribeNativeBatteryChanges(
  cb: (info: { level: number; isCharging: boolean }) => void
): () => void {
  if (!isNativeApp() || getNativePlatform() !== 'android') return () => {};
  let handle: PluginListenerHandle | null = null;
  let cancelled = false;

  SuperExpressAudio.addListener('batteryChanged', (data) => {
    if (data && typeof data.level === 'number' && Number.isFinite(data.level)) {
      cb({
        level: Math.max(0, Math.min(100, Math.round(data.level))),
        isCharging: Boolean(data.isCharging),
      });
    }
  })
    .then((h) => {
      if (cancelled) {
        h.remove().catch(() => {});
      } else {
        handle = h;
      }
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    handle?.remove().catch(() => {});
  };
}

export async function minimizeNativeApp(): Promise<{ ok: boolean; iosHomeHint?: boolean }> {
  if (!isNativeApp()) return { ok: false };
  try {
    return await SuperExpressAudio.minimizeApp();
  } catch {
    return { ok: false };
  }
}

export function getShareableAppUrl(): string {
  if (isNativeApp()) {
    return getApiBaseUrl() || DEFAULT_NATIVE_API_BASE;
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return DEFAULT_NATIVE_API_BASE;
}

export async function shareAppNativeOrWeb(opts: {
  title: string;
  text: string;
  url: string;
}): Promise<'shared' | 'cancelled' | 'unsupported'> {
  if (isNativeApp()) {
    try {
      const res = await SuperExpressAudio.shareApp(opts);
      if (res?.ok) return 'shared';
    } catch {
      // Fall through to Web Share API / manual copy modal if native method unavailable
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: opts.title,
        text: opts.text,
        url: opts.url,
      });
      return 'shared';
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return 'cancelled';
      }
      return 'unsupported';
    }
  }

  return 'unsupported';
}

export async function openNativeBatteryOptimization(): Promise<{
  opened: boolean;
  ignoringBatteryOptimizations: boolean;
}> {
  if (!isNativeApp()) return { opened: false, ignoringBatteryOptimizations: false };
  try {
    return await SuperExpressAudio.requestBatteryOptimizationExemption();
  } catch {
    return { opened: false, ignoringBatteryOptimizations: false };
  }
}

export async function openManufacturerBatterySettings(): Promise<boolean> {
  if (!isNativeApp()) return false;
  try {
    const res = await SuperExpressAudio.openManufacturerBatterySettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function openNativeNotificationSettings(): Promise<boolean> {
  if (!isNativeApp()) return false;
  try {
    const res = await SuperExpressAudio.openNotificationSettings();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function openNativeUrgentChannelSettings(channelId?: string): Promise<boolean> {
  if (!isNativeApp() || getNativePlatform() !== 'android') return false;
  try {
    const res = await SuperExpressAudio.openUrgentChannelSettings(
      channelId ? { channelId } : undefined
    );
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function openNativeExactAlarmSettings(): Promise<{
  opened: boolean;
  exactAlarmsAllowed?: boolean;
}> {
  if (!isNativeApp() || getNativePlatform() !== 'android') {
    return { opened: false, exactAlarmsAllowed: true };
  }
  try {
    return await SuperExpressAudio.openExactAlarmSettings();
  } catch {
    return { opened: false };
  }
}

export async function openFullScreenIntentSettings(): Promise<{
  opened: boolean;
  fullScreenIntentAllowed?: boolean;
}> {
  if (!isNativeApp() || getNativePlatform() !== 'android') {
    return { opened: false, fullScreenIntentAllowed: true };
  }
  try {
    return await SuperExpressAudio.openFullScreenIntentSettings();
  } catch {
    return { opened: false };
  }
}

export async function openOverlayPermissionSettings(): Promise<{
  opened: boolean;
  overlayAllowed?: boolean;
}> {
  if (!isNativeApp() || getNativePlatform() !== 'android') {
    return { opened: false, overlayAllowed: true };
  }
  try {
    return await SuperExpressAudio.openOverlaySettings();
  } catch {
    return { opened: false };
  }
}

export function setupNativeNetworkReconnect(onReconnect: () => void): () => void {
  if (!isNativeApp()) return () => {};
  let handle: PluginListenerHandle | null = null;
  let cancelled = false;

  Network.addListener('networkStatusChange', (status) => {
    if (status.connected) {
      onReconnect();
    }
  })
    .then((h) => {
      if (cancelled) {
        h.remove().catch(() => {});
      } else {
        handle = h;
      }
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    handle?.remove().catch(() => {});
  };
}

export function setupNativeBackButtonHandler(onBack: () => void): () => void {
  if (!isNativeApp()) return () => {};
  let handle: PluginListenerHandle | null = null;
  let cancelled = false;

  CapApp.addListener('backButton', () => {
    onBack();
  })
    .then((h) => {
      if (cancelled) {
        h.remove().catch(() => {});
      } else {
        handle = h;
      }
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    handle?.remove().catch(() => {});
  };
}

export function getManufacturerGuide(manufacturerSlug?: string): {
  title: string;
  steps: string[];
  highlightSamsung: boolean;
} {
  const slug = (manufacturerSlug || '').toLowerCase();
  if (slug === 'samsung') {
    return {
      title: 'Samsung (One UI) — Atenção Especial Anti-Suspensão',
      highlightSamsung: true,
      steps: [
        'Bateria do App em "Irrestrito" (Sem restrições).',
        'Assistência do Aparelho → Bateria → Limites de uso em segundo plano → adicione Super Express Motoboy em "Aplicativos nunca suspensos".',
        'Desative "Suspender aplicativos não usados" para não cortar o canal de corridas após horas parado.',
      ],
    };
  }
  if (slug === 'xiaomi') {
    return {
      title: 'Xiaomi / Redmi / POCO (MIUI / HyperOS)',
      highlightSamsung: false,
      steps: [
        'Segurança / Apps → Super Express Motoboy → ative "Início automático" (Autostart).',
        'Economia de bateria do app → selecione "Sem restrições".',
        'Na tela de Apps Recentes, puxe o card do app para baixo e toque no cadeado (🔒).',
      ],
    };
  }
  if (slug === 'motorola' || slug === 'lg') {
    return {
      title: slug === 'motorola' ? 'Motorola' : 'LG',
      highlightSamsung: false,
      steps: [
        'Configurações → Aplicativos → Super Express Motoboy → Bateria → mude para "Irrestrito / Sem otimização".',
        'Se existir "Bateria adaptável", garanta que o aplicativo tenha permissão irrestrita.',
      ],
    };
  }
  if (slug === 'oppo' || slug === 'realme' || slug === 'asus' || slug === 'huawei') {
    return {
      title: 'Configuração de Bateria & Inicialização',
      highlightSamsung: false,
      steps: [
        'Ative "Executar em segundo plano" e "Inicialização automática" para o Super Express Motoboy.',
        'Desative qualquer otimização de bateria do fabricante.',
      ],
    };
  }
  if (slug === 'apple') {
    return {
      title: 'iPhone (iOS) — Permissões e Limitações do Sistema',
      highlightSamsung: false,
      steps: [
        'Ajustes → Super Express Motoboy → Notificações → Permitir Notificações + Banners + Sons + Tela Bloqueada + Sensível ao Tempo.',
        'Com o Áudio Contínuo ativo (ou app aberto/minimizado), o iOS mantém o AVAudioSession ativo em 2º plano.',
        'Limitação da Apple: com o app totalmente fechado pelo usuário, toques via Push são limitados a até 30s e dependem da chave Silencioso/Foco (exceto se o app possuir aprovação especial da Apple para Critical Alerts).',
      ],
    };
  }
  return {
    title: 'Android — Bateria Sem Restrições',
    highlightSamsung: false,
    steps: [
      'Configurações → Aplicativos → Super Express Motoboy → Bateria → "Sem restrições" / "Não otimizar".',
      'Mantenha Notificações com som e tela de bloqueio liberados.',
    ],
  };
}
