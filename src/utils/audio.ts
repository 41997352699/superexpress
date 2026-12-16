import { registerSW } from 'virtual:pwa-register';
import { apiFetch, getStoredToken } from './api';
import {
  checkNativeNotificationGranted,
  clearNativeCustomAlertRingtone,
  getNativePlatform,
  isNativeApp,
  resolveApiUrl,
  saveNativeCustomAlertRingtone,
  startNativeStandbyService,
  stopNativeRideAlert,
  stopNativeStandbyService,
  SuperExpressAudio,
  syncNativeAlertConfig,
} from './nativeBridge';

const SOUND_STORAGE_KEY = 'se_sound_enabled';
const BG_KEEPALIVE_STORAGE_KEY = 'se_bg_keepalive_enabled';
export const SOUND_CONFIRMED_KEY = 'se_sound_confirmed';
export const BG_CONFIRMED_KEY = 'se_bg_confirmed';
const PERMISSION_MODE_PREFIX = 'se_perm_mode_';
const PERMISSION_CHANGED_EVENT = 'se-permissions-changed';
const ALERT_CONFIG_STORAGE_KEY = 'se_alert_config_v1';
const ALERT_CONFIG_CHANGED_EVENT = 'se-alert-config-changed';

export type AppPermissionMode = 'always' | 'while_using' | 'denied';
export type AppPermissionKind = 'notifications' | 'sound' | 'background';
export type AlertTypeSetting =
  | 'standard'
  | 'siren_all'
  | 'chime'
  | 'tone_only'
  | 'vibration_only';

export interface AlertAudioConfig {
  volume: number; // 0.0 to 1.0
  alertType: AlertTypeSetting;
  vibrationEnabled: boolean;
  maxRepeats: number; // 1 to 30
  repeatIntervalSec: number; // 4 to 20
}

const DEFAULT_ALERT_AUDIO_CONFIG: AlertAudioConfig = {
  volume: 1.0,
  alertType: 'standard',
  vibrationEnabled: true,
  maxRepeats: 8,
  repeatIntervalSec: 6,
};

function clampAlertConfig(raw: Partial<AlertAudioConfig> | null | undefined): AlertAudioConfig {
  const volumeNum = Number(raw?.volume);
  const volume = Number.isFinite(volumeNum) ? Math.max(0, Math.min(1, volumeNum)) : 1.0;
  const alertType: AlertTypeSetting =
    raw?.alertType === 'siren_all' ||
    raw?.alertType === 'chime' ||
    raw?.alertType === 'tone_only' ||
    raw?.alertType === 'vibration_only' ||
    raw?.alertType === 'standard'
      ? raw.alertType
      : 'standard';
  const vibrationEnabled =
    typeof raw?.vibrationEnabled === 'boolean' ? raw.vibrationEnabled : true;
  const maxRepeatsNum = Math.round(Number(raw?.maxRepeats));
  const maxRepeats = Number.isFinite(maxRepeatsNum)
    ? Math.max(1, Math.min(30, maxRepeatsNum))
    : 8;
  const intervalNum = Math.round(Number(raw?.repeatIntervalSec));
  const repeatIntervalSec = Number.isFinite(intervalNum)
    ? Math.max(4, Math.min(20, intervalNum))
    : 6;

  return {
    volume,
    alertType,
    vibrationEnabled,
    maxRepeats,
    repeatIntervalSec,
  };
}

export function getAlertAudioConfig(): AlertAudioConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_ALERT_AUDIO_CONFIG };
  try {
    const raw = localStorage.getItem(ALERT_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ALERT_AUDIO_CONFIG };
    return clampAlertConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_ALERT_AUDIO_CONFIG };
  }
}

export function updateAlertAudioConfig(patch: Partial<AlertAudioConfig>): AlertAudioConfig {
  const next = clampAlertConfig({ ...getAlertAudioConfig(), ...patch });
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(ALERT_CONFIG_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(ALERT_CONFIG_CHANGED_EVENT, { detail: next }));
    } catch {
      // ignore storage errors
    }
    syncNativeAlertConfig(next).catch(() => {});
  }
  return next;
}

export function subscribeAlertConfigChanges(
  callback: (cfg: AlertAudioConfig) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback(getAlertAudioConfig());
  window.addEventListener(ALERT_CONFIG_CHANGED_EVENT, handler);
  return () => window.removeEventListener(ALERT_CONFIG_CHANGED_EVENT, handler);
}

export function emitPermissionsChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(PERMISSION_CHANGED_EVENT));
  } catch {
    // ignore
  }
}

export function subscribePermissionChanges(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback();
  window.addEventListener(PERMISSION_CHANGED_EVENT, handler);
  return () => window.removeEventListener(PERMISSION_CHANGED_EVENT, handler);
}

export function getPermissionMode(kind: AppPermissionKind): AppPermissionMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const val = localStorage.getItem(`${PERMISSION_MODE_PREFIX}${kind}`);
    if (val === 'always' || val === 'while_using' || val === 'denied') {
      return val;
    }
    return null;
  } catch {
    return null;
  }
}

export function setPermissionMode(
  kind: AppPermissionKind,
  mode: AppPermissionMode | null
): void {
  if (typeof window === 'undefined') return;
  try {
    if (mode) {
      localStorage.setItem(`${PERMISSION_MODE_PREFIX}${kind}`, mode);
    } else {
      localStorage.removeItem(`${PERMISSION_MODE_PREFIX}${kind}`);
    }
  } catch {
    // ignore
  }
  emitPermissionsChanged();
}

export function isSoundConfirmed(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return (
      localStorage.getItem(SOUND_CONFIRMED_KEY) === '1' ||
      getPermissionMode('sound') !== null
    );
  } catch {
    return false;
  }
}

export function markSoundConfirmed(confirmed = true): void {
  if (typeof window === 'undefined') return;
  try {
    if (confirmed) {
      localStorage.setItem(SOUND_CONFIRMED_KEY, '1');
    } else {
      localStorage.removeItem(SOUND_CONFIRMED_KEY);
    }
  } catch {
    // ignore
  }
  emitPermissionsChanged();
}

export function isBackgroundConfirmed(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return (
      localStorage.getItem(BG_CONFIRMED_KEY) === '1' ||
      getPermissionMode('background') !== null
    );
  } catch {
    return false;
  }
}

export function markBackgroundConfirmed(confirmed = true): void {
  if (typeof window === 'undefined') return;
  try {
    if (confirmed) {
      localStorage.setItem(BG_CONFIRMED_KEY, '1');
    } else {
      localStorage.removeItem(BG_CONFIRMED_KEY);
    }
  } catch {
    // ignore
  }
  emitPermissionsChanged();
}

const ONBOARDING_DONE_PREFIX = 'se_onboarding_perms_done_v1_';
const ONBOARDING_SESSION_DISMISS_PREFIX = 'se_onboarding_perms_session_dismiss_';

export function isPermissionsOnboardingCompleted(userId?: number | null): boolean {
  if (typeof window === 'undefined' || !userId) return false;
  try {
    return localStorage.getItem(`${ONBOARDING_DONE_PREFIX}${userId}`) === '1';
  } catch {
    return false;
  }
}

export function markPermissionsOnboardingCompleted(
  userId?: number | null,
  completed = true
): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    if (completed) {
      localStorage.setItem(`${ONBOARDING_DONE_PREFIX}${userId}`, '1');
    } else {
      localStorage.removeItem(`${ONBOARDING_DONE_PREFIX}${userId}`);
    }
  } catch {
    // ignore
  }
  emitPermissionsChanged();
}

export function hasDismissedOnboardingThisSession(userId?: number | null): boolean {
  if (typeof window === 'undefined' || !userId) return false;
  try {
    return sessionStorage.getItem(`${ONBOARDING_SESSION_DISMISS_PREFIX}${userId}`) === '1';
  } catch {
    return false;
  }
}

export function markDismissedOnboardingThisSession(userId?: number | null): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    sessionStorage.setItem(`${ONBOARDING_SESSION_DISMISS_PREFIX}${userId}`, '1');
  } catch {
    // ignore
  }
}

export async function readEffectiveNotificationPermission(): Promise<NotificationPermission> {
  if (isNativeApp()) {
    const granted = await checkNativeNotificationGranted();
    if (granted) return 'granted';
  }
  if (typeof window === 'undefined' || !('Notification' in window)) return 'granted';
  let perm: NotificationPermission = Notification.permission;
  if (perm !== 'granted' && typeof navigator !== 'undefined' && navigator.permissions?.query) {
    try {
      const status = await navigator.permissions.query({ name: 'notifications' as PermissionName });
      if (status.state === 'granted') {
        perm = 'granted';
      } else if (status.state === 'denied' && perm !== 'denied') {
        perm = 'denied';
      }
    } catch {
      // ignore unsupported permissions query
    }
  }
  return perm;
}

export interface RingtonePulse {
  start: number;
  freq: number;
  freqEnd?: number;
  dur: number;
  wave?: OscillatorType;
  amp?: number;
}

export const MAIN_RINGTONE_ID = 'rammmm_tatata';
export const MAIN_RINGTONE_NAME = 'Rammmm-tatata!';

// Energetic ~2.4s signature sound ("Rammmm-tatata!") used ONLY for new available/assigned rides
const RAMMMM_TATATA_PULSES: RingtonePulse[] = [
  // "Rammmm" — strong energetic rising rev (0.00s -> 1.10s)
  { start: 0.0, dur: 1.1, freq: 150, freqEnd: 340, wave: 'sawtooth', amp: 0.85 },
  { start: 0.0, dur: 1.1, freq: 300, freqEnd: 680, wave: 'triangle', amp: 0.45 },
  // "ta-ta-ta!" — 3 punchy staccato accents (1.22s -> 2.34s)
  { start: 1.22, dur: 0.16, freq: 880, freqEnd: 932, wave: 'square', amp: 0.82 },
  { start: 1.22, dur: 0.16, freq: 440, wave: 'triangle', amp: 0.42 },
  { start: 1.46, dur: 0.16, freq: 987.77, freqEnd: 1046.5, wave: 'square', amp: 0.85 },
  { start: 1.46, dur: 0.16, freq: 493.88, wave: 'triangle', amp: 0.42 },
  { start: 1.72, dur: 0.62, freq: 1174.66, freqEnd: 1318.51, wave: 'sawtooth', amp: 0.92 },
  { start: 1.72, dur: 0.62, freq: 587.33, wave: 'triangle', amp: 0.48 },
];

// Loud, distinct sweeping siren (~2.65s) used ONLY for Full & Scheduled rides
const PRIORITY_SIREN_PULSES: RingtonePulse[] = [
  { start: 0.0, dur: 0.55, freq: 540, freqEnd: 1520, wave: 'sawtooth', amp: 0.96 },
  { start: 0.0, dur: 0.55, freq: 270, freqEnd: 760, wave: 'triangle', amp: 0.55 },
  { start: 0.55, dur: 0.5, freq: 1520, freqEnd: 600, wave: 'sawtooth', amp: 0.96 },
  { start: 0.55, dur: 0.5, freq: 760, freqEnd: 300, wave: 'triangle', amp: 0.55 },
  { start: 1.06, dur: 0.55, freq: 580, freqEnd: 1600, wave: 'sawtooth', amp: 0.98 },
  { start: 1.06, dur: 0.55, freq: 290, freqEnd: 800, wave: 'triangle', amp: 0.58 },
  { start: 1.61, dur: 0.5, freq: 1600, freqEnd: 640, wave: 'sawtooth', amp: 0.96 },
  { start: 1.61, dur: 0.5, freq: 800, freqEnd: 320, wave: 'triangle', amp: 0.55 },
  { start: 2.12, dur: 0.52, freq: 920, freqEnd: 1720, wave: 'sawtooth', amp: 1.0 },
  { start: 2.12, dur: 0.52, freq: 460, freqEnd: 860, wave: 'square', amp: 0.45 },
];

export function getSoundEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const val = localStorage.getItem(SOUND_STORAGE_KEY);
    return val !== 'false';
  } catch {
    return true;
  }
}

export function setSoundEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SOUND_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
  syncNativeAlertConfig({ soundEnabled: enabled }).catch(() => {});
  emitPermissionsChanged();
}

export function getBackgroundKeepaliveEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return localStorage.getItem(BG_KEEPALIVE_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setBackgroundKeepaliveEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(BG_KEEPALIVE_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
  emitPermissionsChanged();
}

// ==================== PCM WAV GENERATOR (LOCK-SCREEN RESILIENT) ====================
let mainRingtoneWavUrl: string | null = null;
let silentKeepaliveUrl: string | null = null;
let noticeChimeWavUrl: string | null = null;
let chatPingWavUrl: string | null = null;
let emergencySirenWavUrl: string | null = null;
let prioritySirenWavUrl: string | null = null;

function encodePcmWavUrl(samples: Float32Array, sampleRate = 22050): string {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

function synthesizePulsesWavUrl(
  pulses: RingtonePulse[],
  defaultWave: OscillatorType,
  gain: number
): string {
  const sampleRate = 22050;
  const totalSec = Math.max(
    0.55,
    pulses.reduce((m, p) => Math.max(m, p.start + p.dur), 0) + 0.08
  );
  const samples = new Float32Array(Math.ceil(totalSec * sampleRate));

  for (const p of pulses) {
    const startIdx = Math.floor(p.start * sampleRate);
    const lenIdx = Math.floor(p.dur * sampleRate);
    const wave = p.wave || defaultWave;
    const pulseGain = Math.min(0.95, gain * (p.amp ?? 1) * 1.15);
    let phase = 0;

    for (let i = 0; i < lenIdx && startIdx + i < samples.length; i++) {
      const t = i / sampleRate;
      const progress = lenIdx > 1 ? i / (lenIdx - 1) : 0;
      const currentFreq =
        p.freqEnd && p.freqEnd > 0 && p.freq > 0
          ? p.freq * Math.pow(p.freqEnd / p.freq, progress)
          : p.freq;

      phase += currentFreq / sampleRate;
      if (phase >= 1) phase -= Math.floor(phase);

      let val = 0;
      if (wave === 'square') {
        val = phase < 0.5 ? 1 : -1;
      } else if (wave === 'sawtooth') {
        val = 2 * phase - 1;
      } else if (wave === 'triangle') {
        val = 1 - 4 * Math.abs(Math.round(phase - 0.25) - (phase - 0.25));
      } else {
        val = Math.sin(2 * Math.PI * phase);
      }

      const envIn = Math.min(1, t / 0.014);
      const envOut = Math.min(1, (p.dur - t) / 0.025);
      const env = Math.max(0, Math.min(envIn, envOut));
      samples[startIdx + i] = Math.max(
        -0.98,
        Math.min(0.98, samples[startIdx + i] + val * pulseGain * env)
      );
    }
  }

  return encodePcmWavUrl(samples, sampleRate);
}

function getSilentKeepaliveWavUrl(): string {
  if (silentKeepaliveUrl) return silentKeepaliveUrl;
  const sampleRate = 8000;
  const samples = new Float32Array(sampleRate * 2);
  samples[0] = 0.00005;
  samples[sampleRate] = -0.00005;
  silentKeepaliveUrl = encodePcmWavUrl(samples, sampleRate);
  return silentKeepaliveUrl;
}

function getMainRingtoneWavUrl(): string {
  if (mainRingtoneWavUrl) return mainRingtoneWavUrl;
  mainRingtoneWavUrl = synthesizePulsesWavUrl(RAMMMM_TATATA_PULSES, 'sawtooth', 0.58);
  return mainRingtoneWavUrl;
}

function getNoticeChimeWavUrl(): string {
  if (noticeChimeWavUrl) return noticeChimeWavUrl;
  noticeChimeWavUrl = synthesizePulsesWavUrl(
    [
      { start: 0, freq: 659.25, dur: 0.16 },
      { start: 0.18, freq: 880, dur: 0.28 },
    ],
    'triangle',
    0.45
  );
  return noticeChimeWavUrl;
}

function getChatPingWavUrl(): string {
  if (chatPingWavUrl) return chatPingWavUrl;
  chatPingWavUrl = synthesizePulsesWavUrl(
    [
      { start: 0, freq: 783.99, dur: 0.085, wave: 'sine', amp: 0.72 },
      { start: 0.1, freq: 1046.5, dur: 0.16, wave: 'sine', amp: 0.8 },
    ],
    'sine',
    0.28
  );
  return chatPingWavUrl;
}

function getEmergencySirenWavUrl(): string {
  if (emergencySirenWavUrl) return emergencySirenWavUrl;
  emergencySirenWavUrl = synthesizePulsesWavUrl(
    [
      { start: 0, dur: 0.25, freq: 880 },
      { start: 0.26, dur: 0.25, freq: 620 },
      { start: 0.52, dur: 0.25, freq: 880 },
      { start: 0.78, dur: 0.25, freq: 620 },
      { start: 1.04, dur: 0.3, freq: 920 },
    ],
    'sawtooth',
    0.65
  );
  return emergencySirenWavUrl;
}

function getPrioritySirenWavUrl(): string {
  if (prioritySirenWavUrl) return prioritySirenWavUrl;
  prioritySirenWavUrl = synthesizePulsesWavUrl(PRIORITY_SIREN_PULSES, 'sawtooth', 0.78);
  return prioritySirenWavUrl;
}

const CUSTOM_AUDIO_DB_NAME = 'se_custom_ringtones_db';
const CUSTOM_AUDIO_STORE = 'ringtones';
const MAX_CUSTOM_AUDIO_BYTES = 3 * 1024 * 1024;

interface CustomAudioEntry {
  name: string;
  updatedAt: string;
  blob: Blob;
}

let personalCustomAudio: { name: string; url: string } | null = null;
let appCustomAudio: { name: string; updatedAt: string; url: string } | null = null;
const ringtoneChangeListeners = new Set<() => void>();

function emitRingtoneChanged() {
  for (const cb of Array.from(ringtoneChangeListeners)) {
    try {
      cb();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeRingtoneChanges(cb: () => void): () => void {
  ringtoneChangeListeners.add(cb);
  return () => {
    ringtoneChangeListeners.delete(cb);
  };
}

function openCustomAudioDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(CUSTOM_AUDIO_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CUSTOM_AUDIO_STORE)) {
          db.createObjectStore(CUSTOM_AUDIO_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

type AudioStoreSlot = 'personal' | 'app' | 'continuous';

async function idbGetRingtone(key: AudioStoreSlot): Promise<CustomAudioEntry | null> {
  const db = await openCustomAudioDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_AUDIO_STORE, 'readonly');
      const store = tx.objectStore(CUSTOM_AUDIO_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result;
        if (val && val.blob instanceof Blob && typeof val.name === 'string') {
          resolve({
            name: val.name,
            updatedAt: String(val.updatedAt || ''),
            blob: val.blob,
          });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSetRingtone(key: AudioStoreSlot, entry: CustomAudioEntry): Promise<void> {
  const db = await openCustomAudioDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_AUDIO_STORE, 'readwrite');
      const store = tx.objectStore(CUSTOM_AUDIO_STORE);
      store.put(entry, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDeleteRingtone(key: AudioStoreSlot): Promise<void> {
  const db = await openCustomAudioDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CUSTOM_AUDIO_STORE, 'readwrite');
      const store = tx.objectStore(CUSTOM_AUDIO_STORE);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getStoredContinuousAudioEntry(): Promise<{
  name: string;
  updatedAt: string;
  blob: Blob;
} | null> {
  return idbGetRingtone('continuous');
}

export async function saveStoredContinuousAudioEntry(
  name: string,
  blob: Blob
): Promise<void> {
  await idbSetRingtone('continuous', {
    name,
    updatedAt: new Date().toISOString(),
    blob,
  });
}

export async function deleteStoredContinuousAudioEntry(): Promise<void> {
  await idbDeleteRingtone('continuous');
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Falha ao converter áudio para base64.'));
      }
    };
    reader.onerror = () => reject(new Error('Falha ao ler arquivo de áudio.'));
    reader.readAsDataURL(blob);
  });
}

async function syncEffectiveCustomAlertRingtoneToNative(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const personal = await idbGetRingtone('personal');
    if (personal?.blob && personal.blob.size >= 128) {
      const dataUrl = await blobToDataUrl(personal.blob);
      await saveNativeCustomAlertRingtone(dataUrl, personal.name);
      return;
    }
    const appEntry = await idbGetRingtone('app');
    if (appEntry?.blob && appEntry.blob.size >= 128) {
      const dataUrl = await blobToDataUrl(appEntry.blob);
      await saveNativeCustomAlertRingtone(dataUrl, appEntry.name);
      return;
    }
    await clearNativeCustomAlertRingtone();
  } catch {
    // ignore native sync error
  }
}

async function initCustomRingtonesFromStorage(): Promise<void> {
  if (typeof window === 'undefined') return;
  const [personal, appEntry] = await Promise.all([
    idbGetRingtone('personal'),
    idbGetRingtone('app'),
  ]);
  if (personal && !personalCustomAudio) {
    personalCustomAudio = {
      name: personal.name,
      url: URL.createObjectURL(personal.blob),
    };
  }
  if (appEntry && !appCustomAudio) {
    appCustomAudio = {
      name: appEntry.name,
      updatedAt: appEntry.updatedAt,
      url: URL.createObjectURL(appEntry.blob),
    };
  }
  if (isNativeApp()) {
    syncEffectiveCustomAlertRingtoneToNative().catch(() => {});
  }
  if (personal || appEntry) {
    emitRingtoneChanged();
  }
}

if (typeof window !== 'undefined') {
  initCustomRingtonesFromStorage().catch(() => {});
}

function inferAudioMimeFromExtension(name: string): string | null {
  const lower = (name || '').toLowerCase();
  if (/\.(mp3|mpeg|mpga)$/i.test(lower)) return 'audio/mpeg';
  if (/\.wav$/i.test(lower)) return 'audio/wav';
  if (/\.(ogg|opus)$/i.test(lower)) return 'audio/ogg';
  if (/\.m4a$/i.test(lower)) return 'audio/mp4';
  if (/\.aac$/i.test(lower)) return 'audio/aac';
  if (/\.webm$/i.test(lower)) return 'audio/webm';
  if (/\.flac$/i.test(lower)) return 'audio/flac';
  return null;
}

async function detectAudioMimeFromHeader(file: Blob): Promise<string | null> {
  try {
    const buf = await file.slice(0, 16).arrayBuffer();
    const b = new Uint8Array(buf);
    if (b.length < 4) return null;
    // ID3 tag (MP3)
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return 'audio/mpeg';
    // MPEG ADTS/MP3 frame sync
    if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) {
      return b[1] === 0xf1 || b[1] === 0xf9 ? 'audio/aac' : 'audio/mpeg';
    }
    // RIFF....WAVE
    if (
      b.length >= 12 &&
      b[0] === 0x52 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x46 &&
      b[8] === 0x57 &&
      b[9] === 0x41 &&
      b[10] === 0x56 &&
      b[11] === 0x45
    ) {
      return 'audio/wav';
    }
    // OggS
    if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return 'audio/ogg';
    // fLaC
    if (b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43) return 'audio/flac';
    // MP4/M4A ftyp
    if (b.length >= 8 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
      return 'audio/mp4';
    }
    // EBML / WebM
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm';
    return null;
  } catch {
    return null;
  }
}

export async function validateAndReadAudioFile(
  file: File
): Promise<{ name: string; dataUrl: string; blob: Blob }> {
  if (file.size < 128) {
    throw new Error('O arquivo de áudio está vazio ou inválido.');
  }
  if (file.size > MAX_CUSTOM_AUDIO_BYTES) {
    throw new Error('O arquivo de som deve ter no máximo 3 MB.');
  }

  const rawType = (file.type || '').toLowerCase().split(';')[0].trim();
  if (rawType.startsWith('image/') || (rawType.startsWith('video/') && rawType !== 'video/webm')) {
    throw new Error('Esse arquivo é foto/vídeo. Escolha um arquivo de som (MP3, WAV, OGG ou M4A).');
  }

  const extMime = inferAudioMimeFromExtension(file.name || '');
  const mimeOk =
    rawType.startsWith('audio/') ||
    rawType === 'application/ogg' ||
    rawType === 'application/mp3' ||
    rawType === 'application/x-mp3';
  const magicMime = await detectAudioMimeFromHeader(file);

  if (!mimeOk && !extMime && !magicMime) {
    throw new Error('Escolha um arquivo de áudio válido (MP3, WAV, OGG ou M4A).');
  }

  const normalizedMime =
    rawType.startsWith('audio/') || rawType === 'application/ogg'
      ? rawType
      : rawType === 'application/mp3' || rawType === 'application/x-mp3'
      ? 'audio/mpeg'
      : extMime || magicMime || 'audio/mpeg';

  const normalizedBlob =
    file.type === normalizedMime ? file : new Blob([file], { type: normalizedMime });

  // Test that the browser can actually decode this audio file
  const testUrl = URL.createObjectURL(normalizedBlob);
  try {
    await new Promise<void>((resolve, reject) => {
      const probe = new Audio();
      const timeout = setTimeout(() => {
        probe.src = '';
        resolve();
      }, 3000);
      probe.preload = 'metadata';
      probe.onloadedmetadata = () => {
        clearTimeout(timeout);
        resolve();
      };
      probe.onerror = () => {
        clearTimeout(timeout);
        reject(new Error('Não foi possível ler este arquivo de áudio. Tente outro MP3.'));
      };
      probe.src = testUrl;
    });
  } finally {
    URL.revokeObjectURL(testUrl);
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Falha ao ler arquivo de áudio.'));
      }
    };
    reader.onerror = () => reject(new Error('Falha ao ler arquivo de áudio.'));
    reader.readAsDataURL(normalizedBlob);
  });

  return {
    name: file.name || 'som-personalizado.mp3',
    dataUrl,
    blob: normalizedBlob,
  };
}

export async function setAppCustomRingtoneCache(
  name: string,
  updatedAt: string,
  blob: Blob
): Promise<void> {
  const prevUrl = appCustomAudio?.url;
  const nextUrl = URL.createObjectURL(blob);
  appCustomAudio = { name, updatedAt, url: nextUrl };
  if (prevUrl && prevUrl !== nextUrl) {
    URL.revokeObjectURL(prevUrl);
  }
  await idbSetRingtone('app', { name, updatedAt, blob });
  if (isNativeApp()) {
    await syncEffectiveCustomAlertRingtoneToNative();
  }
  emitRingtoneChanged();
}

export async function syncAppCustomRingtone(
  name?: string | null,
  updatedAt?: string | null
): Promise<void> {
  if (typeof window === 'undefined') return;
  if (!name || !updatedAt) {
    if (appCustomAudio) {
      const oldUrl = appCustomAudio.url;
      appCustomAudio = null;
      URL.revokeObjectURL(oldUrl);
      await idbDeleteRingtone('app');
      if (isNativeApp()) {
        await syncEffectiveCustomAlertRingtoneToNative();
      }
      emitRingtoneChanged();
    } else {
      await idbDeleteRingtone('app');
      if (isNativeApp()) {
        await syncEffectiveCustomAlertRingtoneToNative();
      }
    }
    return;
  }
  if (appCustomAudio && appCustomAudio.updatedAt === updatedAt && appCustomAudio.name === name) {
    return;
  }
  try {
    const resp = await fetch(resolveApiUrl(`/api/ringtone/custom?v=${encodeURIComponent(updatedAt)}`), {
      cache: 'no-store',
    });
    if (!resp.ok) return;
    const blob = await resp.blob();
    if (blob.size < 128) return;
    await setAppCustomRingtoneCache(name, updatedAt, blob);
  } catch {
    // Keep existing cached audio on transient network failure
  }
}

export async function savePersonalCustomRingtone(file: File): Promise<{ name: string }> {
  const { name, blob } = await validateAndReadAudioFile(file);
  const updatedAt = new Date().toISOString();
  const prevUrl = personalCustomAudio?.url;
  const nextUrl = URL.createObjectURL(blob);
  personalCustomAudio = { name, url: nextUrl };
  if (prevUrl && prevUrl !== nextUrl) {
    URL.revokeObjectURL(prevUrl);
  }
  await idbSetRingtone('personal', { name, updatedAt, blob });
  if (isNativeApp()) {
    await syncEffectiveCustomAlertRingtoneToNative();
  }
  emitRingtoneChanged();
  return { name };
}

export async function clearPersonalCustomRingtone(): Promise<void> {
  if (personalCustomAudio) {
    const oldUrl = personalCustomAudio.url;
    personalCustomAudio = null;
    URL.revokeObjectURL(oldUrl);
  }
  await idbDeleteRingtone('personal');
  if (isNativeApp()) {
    await syncEffectiveCustomAlertRingtoneToNative();
  }
  emitRingtoneChanged();
}

export function getActiveRingtoneSummary(): {
  source: 'personal' | 'app' | 'default';
  activeName: string;
  personalName: string | null;
  appName: string | null;
} {
  if (personalCustomAudio) {
    return {
      source: 'personal',
      activeName: personalCustomAudio.name,
      personalName: personalCustomAudio.name,
      appName: appCustomAudio?.name || null,
    };
  }
  if (appCustomAudio) {
    return {
      source: 'app',
      activeName: appCustomAudio.name,
      personalName: null,
      appName: appCustomAudio.name,
    };
  }
  return {
    source: 'default',
    activeName: `${MAIN_RINGTONE_NAME} (padrão)`,
    personalName: null,
    appName: null,
  };
}

let audioCtx: AudioContext | null = null;
let keepaliveAudioEl: HTMLAudioElement | null = null;
let alertAudioEl: HTMLAudioElement | null = null;
let chatAudioEl: HTMLAudioElement | null = null;
let wakeLockSentinel: any = null;
let audioUnlockedOnce = false;
let speechPrimedOnce = false;
let keepaliveWanted = false;
let keepaliveSuppressedByContinuousAudio = false;
let alertFocusHandlers: { onStart?: () => void; onEnd?: () => void } | null = null;
let alertFocusReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let centralSecondShotTimer: ReturnType<typeof setTimeout> | null = null;
let afterSoundTimer: ReturnType<typeof setTimeout> | null = null;
let speechSafetyTimer: ReturnType<typeof setTimeout> | null = null;
let activeAlertSeqId = 0;
let rideAlertSequencePlaying = false;
let lastRideAlertFinishedAt = 0;
let activeUtteranceRef: SpeechSynthesisUtterance | null = null;
const activeOscillators = new Set<OscillatorNode>();
const recentOrderAlertAt = new Map<number, number>();

export function registerAlertAudioFocusHandlers(
  handlers: { onStart?: () => void; onEnd?: () => void } | null
): void {
  alertFocusHandlers = handlers;
}

function notifyAlertFocusStart(autoReleaseMs?: number) {
  if (alertFocusReleaseTimer) {
    clearTimeout(alertFocusReleaseTimer);
    alertFocusReleaseTimer = null;
  }
  try {
    alertFocusHandlers?.onStart?.();
  } catch {
    // ignore
  }
  if (autoReleaseMs && autoReleaseMs > 0) {
    alertFocusReleaseTimer = setTimeout(() => {
      alertFocusReleaseTimer = null;
      notifyAlertFocusEnd();
    }, autoReleaseMs);
  }
}

function notifyAlertFocusEnd() {
  if (alertFocusReleaseTimer) {
    clearTimeout(alertFocusReleaseTimer);
    alertFocusReleaseTimer = null;
  }
  try {
    alertFocusHandlers?.onEnd?.();
  } catch {
    // ignore
  }
}

export function setKeepaliveSuppressedByContinuousAudio(suppressed: boolean): void {
  keepaliveSuppressedByContinuousAudio = suppressed;
  if (typeof window === 'undefined') return;
  const el = ensureKeepaliveAudioElement();
  if (el && suppressed) {
    el.pause();
  }
  if (suppressed) {
    if (isNativeApp() && getNativePlatform() === 'android' && currentAudioUserRole !== 'courier') {
      stopNativeStandbyService().catch(() => {});
    }
  } else if (keepaliveWanted && getSoundEnabled() && getBackgroundKeepaliveEnabled()) {
    setBackgroundAudioKeepalive(true);
  }
}

export function isRideAlertPlaying(): boolean {
  return rideAlertSequencePlaying;
}

export function getLastRideAlertFinishedAt(): number {
  return lastRideAlertFinishedAt;
}

export function markOrderAlertTriggered(orderId?: number) {
  if (!orderId) return;
  recentOrderAlertAt.set(orderId, Date.now());
  if (recentOrderAlertAt.size > 100) {
    const firstKey = recentOrderAlertAt.keys().next().value;
    if (firstKey !== undefined) recentOrderAlertAt.delete(firstKey);
  }
}

export function wasOrderAlertTriggeredRecently(orderId?: number, windowMs = 6000): boolean {
  if (!orderId) return false;
  const at = recentOrderAlertAt.get(orderId);
  return typeof at === 'number' && Date.now() - at < windowMs;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function ensureAlertAudioElement(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!alertAudioEl) {
    alertAudioEl = new Audio();
    alertAudioEl.preload = 'auto';
    alertAudioEl.volume = 1.0;
  }
  return alertAudioEl;
}

function ensureChatAudioElement(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!chatAudioEl) {
    chatAudioEl = new Audio();
    chatAudioEl.preload = 'auto';
    chatAudioEl.volume = 0.5;
  }
  return chatAudioEl;
}

function ensureKeepaliveAudioElement(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!keepaliveAudioEl) {
    keepaliveAudioEl = new Audio(getSilentKeepaliveWavUrl());
    keepaliveAudioEl.loop = true;
    keepaliveAudioEl.volume = 0.02;
    keepaliveAudioEl.preload = 'auto';
  }
  return keepaliveAudioEl;
}

function registerMediaSessionMetadata() {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: 'Motoboy — Alerta de Corridas Ativo',
      artist: 'Motoboy',
      album: 'Despacho em Segundo Plano',
      artwork: [
        { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
        { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
      ],
    });
    navigator.mediaSession.playbackState = 'playing';
  } catch {
    // ignore unsupported mediaSession fields
  }
}

export async function requestScreenWakeLock(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return false;
  try {
    if (document.visibilityState !== 'visible') return false;
    if (wakeLockSentinel && !wakeLockSentinel.released) return true;
    wakeLockSentinel = await (navigator as any).wakeLock.request('screen');
    wakeLockSentinel.addEventListener?.('release', () => {
      wakeLockSentinel = null;
    });
    return true;
  } catch {
    return false;
  }
}

export async function releaseScreenWakeLock(): Promise<void> {
  try {
    if (wakeLockSentinel) {
      await wakeLockSentinel.release();
      wakeLockSentinel = null;
    }
  } catch {
    // ignore
  }
}

export function setBackgroundAudioKeepalive(active: boolean) {
  keepaliveWanted = active;
  if (typeof window === 'undefined') return;
  const isAndroidNative = isNativeApp() && getNativePlatform() === 'android';
  const el = ensureKeepaliveAudioElement();

  if (keepaliveSuppressedByContinuousAudio) {
    el?.pause();
    if (isAndroidNative && currentAudioUserRole !== 'courier') {
      stopNativeStandbyService().catch(() => {});
    }
    if (active && getSoundEnabled() && getBackgroundKeepaliveEnabled()) {
      requestScreenWakeLock().catch(() => {});
    } else if (!active) {
      releaseScreenWakeLock().catch(() => {});
    }
    return;
  }

  if (active && getSoundEnabled() && getBackgroundKeepaliveEnabled()) {
    if (isAndroidNative) {
      startNativeStandbyService().catch(() => {});
    }
    registerMediaSessionMetadata();
    el?.play().catch(() => {});
    requestScreenWakeLock().catch(() => {});
  } else {
    if (isAndroidNative && currentAudioUserRole !== 'courier') {
      stopNativeStandbyService().catch(() => {});
    }
    el?.pause();
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
      } catch {
        // ignore
      }
    }
    if (!active) {
      releaseScreenWakeLock().catch(() => {});
    }
  }
}

export function isAudioUnlocked(): boolean {
  return audioUnlockedOnce || audioCtx?.state === 'running';
}

export function unlockAudioContext() {
  audioUnlockedOnce = true;
  const ctx = getAudioContext();
  if (ctx) {
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    try {
      const buffer = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      // ignore unlock buffer errors
    }
  }
  ensureAlertAudioElement();
  ensureChatAudioElement();
  if (
    !speechPrimedOnce &&
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  ) {
    speechPrimedOnce = true;
    try {
      window.speechSynthesis.getVoices();
      const primer = new SpeechSynthesisUtterance('');
      primer.volume = 0;
      primer.lang = 'pt-BR';
      window.speechSynthesis.speak(primer);
    } catch {
      // ignore TTS priming failure
    }
  }
  if (keepaliveWanted && getSoundEnabled() && getBackgroundKeepaliveEnabled()) {
    setBackgroundAudioKeepalive(true);
  }
}

function playWebAudioPulses(
  pulses: RingtonePulse[],
  defaultWave: OscillatorType,
  gainAmount: number
) {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-16, now);
    compressor.knee.setValueAtTime(12, now);
    compressor.ratio.setValueAtTime(8, now);
    compressor.connect(ctx.destination);

    for (const p of pulses) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = p.wave || defaultWave;
      const startTime = now + p.start;
      const endTime = startTime + p.dur;
      osc.frequency.setValueAtTime(Math.max(20, p.freq), startTime);
      if (p.freqEnd && p.freqEnd > 0) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, p.freqEnd), endTime);
      }

      const targetGain = Math.max(0.01, gainAmount * (p.amp ?? 1));
      gain.gain.setValueAtTime(0.001, startTime);
      gain.gain.exponentialRampToValueAtTime(targetGain, startTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, endTime);

      osc.connect(gain);
      gain.connect(compressor);
      activeOscillators.add(osc);
      osc.onended = () => {
        activeOscillators.delete(osc);
      };
      osc.start(startTime);
      osc.stop(endTime + 0.03);
    }
  } catch {
    // Audio playback blocked before user gesture
  }
}

function playWavWithWebAudioFallback(wavUrl: string, fallback: () => void, volume = 1.0) {
  try {
    const el = ensureAlertAudioElement();
    if (el) {
      el.onended = null;
      el.onerror = null;
      el.src = wavUrl;
      el.volume = Math.max(0, Math.min(1, volume));
      el.currentTime = 0;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          fallback();
        });
      }
      return;
    }
  } catch {
    // Fallback below
  }
  fallback();
}

function clearPlaybackOnlyTimersAndSound() {
  if (afterSoundTimer) {
    clearTimeout(afterSoundTimer);
    afterSoundTimer = null;
  }
  if (speechSafetyTimer) {
    clearTimeout(speechSafetyTimer);
    speechSafetyTimer = null;
  }
  try {
    if (alertAudioEl) {
      alertAudioEl.onloadedmetadata = null;
      alertAudioEl.onended = null;
      alertAudioEl.onerror = null;
      alertAudioEl.pause();
      alertAudioEl.currentTime = 0;
    }
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // ignore
    }
  }
  activeUtteranceRef = null;
  for (const osc of Array.from(activeOscillators)) {
    try {
      osc.stop();
      osc.disconnect();
    } catch {
      // ignore
    }
    activeOscillators.delete(osc);
  }
}

function pickPortugueseVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  try {
    const voices = window.speechSynthesis.getVoices() || [];
    if (voices.length === 0) return null;
    return (
      voices.find((v) => v.lang.toLowerCase() === 'pt-br' && /google|microsoft|luciana|natural/i.test(v.name)) ||
      voices.find((v) => v.lang.toLowerCase() === 'pt-br') ||
      voices.find((v) => v.lang.toLowerCase().startsWith('pt')) ||
      null
    );
  } catch {
    return null;
  }
}

function speakSuperExpress(
  seqId: number,
  onDone?: () => void,
  phrase = 'Super Express',
  volume = 1.0
): void {
  if (seqId !== activeAlertSeqId) return;

  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    if (speechSafetyTimer) {
      clearTimeout(speechSafetyTimer);
      speechSafetyTimer = null;
    }
    activeUtteranceRef = null;
    if (seqId === activeAlertSeqId) {
      rideAlertSequencePlaying = false;
      lastRideAlertFinishedAt = Date.now();
      notifyAlertFocusEnd();
      onDone?.();
    }
  };

  if (
    volume <= 0.01 ||
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    finish();
    return;
  }

  try {
    const synth = window.speechSynthesis;
    const wasBusy = synth.speaking || synth.pending;
    if (wasBusy) {
      synth.cancel();
    }

    const startSpeech = () => {
      if (settled || seqId !== activeAlertSeqId) return;
      try {
        synth.resume();
        const utter = new SpeechSynthesisUtterance(phrase);
        utter.lang = 'pt-BR';
        utter.rate = 0.96;
        utter.pitch = 1.04;
        utter.volume = Math.max(0, Math.min(1, volume));
        const ptVoice = pickPortugueseVoice();
        if (ptVoice) {
          utter.voice = ptVoice;
        }
        utter.onend = finish;
        utter.onerror = finish;
        activeUtteranceRef = utter;

        speechSafetyTimer = setTimeout(finish, Math.max(4200, phrase.length * 140));
        synth.speak(utter);
      } catch {
        finish();
      }
    };

    // Chromium/Android silently drops speak() if called synchronously right after cancel()
    if (wasBusy) {
      speechSafetyTimer = setTimeout(startSpeech, 75);
    } else {
      startSpeech();
    }
  } catch {
    finish();
  }
}

export function stopAllAlertSounds(orderId?: number): void {
  activeAlertSeqId += 1;
  rideAlertSequencePlaying = false;
  if (centralSecondShotTimer) {
    clearTimeout(centralSecondShotTimer);
    centralSecondShotTimer = null;
  }
  clearPlaybackOnlyTimersAndSound();
  notifyAlertFocusEnd();
  if (isNativeApp()) {
    stopNativeRideAlert(orderId).catch(() => {});
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(0);
    }
  } catch {
    // ignore
  }
}

function triggerConfiguredVibration(pattern: number[], enabled: boolean) {
  if (!enabled) return;
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore vibrate error
  }
}

export interface NativeRideAlertMeta {
  title?: string;
  body?: string;
  maxRepeats?: number;
  repeatIntervalSec?: number;
}

/**
 * Plays the new-ride sound:
 * - Normal ride: custom MP3 (if configured) or "Rammmm-tatata!", followed by "Super Express! Nova corrida!"
 * - Full / Scheduled ride (isSiren = true): loud sweeping Siren, followed by "Super Express! Nova corrida!"
 * On native Android/iOS apps, delegates directly to the native ForegroundService/AVAudioPlayer so audio & voice work with screen off or minimized.
 */
export function playNewRideAlert(
  force = false,
  orderId?: number,
  onSequenceComplete?: () => void,
  isSiren = false,
  nativeMeta?: NativeRideAlertMeta
): number {
  if (!force && !getSoundEnabled()) {
    onSequenceComplete?.();
    return 0;
  }

  const cfg = getAlertAudioConfig();
  const effectiveVolume = cfg.volume;
  const effectiveSiren = isSiren || cfg.alertType === 'siren_all';
  const vibPattern = effectiveSiren
    ? [500, 100, 500, 100, 650, 120, 650]
    : [700, 120, 180, 90, 180, 90, 450];

  markOrderAlertTriggered(orderId);

  if (isNativeApp()) {
    const defaultDurMs = effectiveSiren ? 2650 : 2350;
    SuperExpressAudio.triggerNativeRideAlert({
      title:
        nativeMeta?.title ||
        (effectiveSiren ? '🚨 SIRENE — Super Express!' : '🔔 Nova Corrida — Super Express!'),
      body:
        nativeMeta?.body ||
        'Super Express! Nova corrida disponível. Toque para visualizar.',
      orderId: orderId ? String(orderId) : '',
      isSiren: effectiveSiren,
      delaySeconds: 0,
      volume: effectiveVolume,
      alertType: cfg.alertType,
      vibrationEnabled: cfg.vibrationEnabled,
      maxRepeats: nativeMeta?.maxRepeats ?? 1,
      repeatIntervalSec: nativeMeta?.repeatIntervalSec ?? cfg.repeatIntervalSec,
    }).catch(() => {});

    if (onSequenceComplete) {
      setTimeout(() => onSequenceComplete(), defaultDurMs + 2500);
    }
    return defaultDurMs;
  }

  activeAlertSeqId += 1;
  const seqId = activeAlertSeqId;
  clearPlaybackOnlyTimersAndSound();

  // Vibration-only mode or muted volume skips audible output cleanly
  if (cfg.alertType === 'vibration_only' || effectiveVolume <= 0.01) {
    triggerConfiguredVibration(vibPattern, cfg.vibrationEnabled || cfg.alertType === 'vibration_only');
    rideAlertSequencePlaying = false;
    lastRideAlertFinishedAt = Date.now();
    onSequenceComplete?.();
    return 0;
  }

  rideAlertSequencePlaying = true;
  notifyAlertFocusStart(12000);

  const customUrl =
    effectiveSiren || cfg.alertType === 'chime'
      ? null
      : personalCustomAudio?.url || appCustomAudio?.url || null;
  const chimePulses: RingtonePulse[] = [
    { start: 0, freq: 659.25, dur: 0.16, wave: 'triangle', amp: 0.8 },
    { start: 0.18, freq: 880, dur: 0.28, wave: 'triangle', amp: 0.85 },
  ];
  const pulsesToUse =
    cfg.alertType === 'chime' && !effectiveSiren
      ? chimePulses
      : effectiveSiren
      ? PRIORITY_SIREN_PULSES
      : RAMMMM_TATATA_PULSES;
  const soundUrl =
    cfg.alertType === 'chime' && !effectiveSiren
      ? getNoticeChimeWavUrl()
      : effectiveSiren
      ? getPrioritySirenWavUrl()
      : customUrl || getMainRingtoneWavUrl();
  const skipVoice = cfg.alertType === 'tone_only';
  const speechPhrase = 'Super Express! Nova corrida!';
  const defaultDurMs = Math.max(
    cfg.alertType === 'chime' && !effectiveSiren ? 550 : effectiveSiren ? 2650 : 2350,
    pulsesToUse.reduce((m, p) => Math.max(m, (p.start + p.dur) * 1000), 0)
  );

  let speechStarted = false;
  const triggerSpeechOnce = () => {
    if (speechStarted || seqId !== activeAlertSeqId) return;
    speechStarted = true;
    if (afterSoundTimer) {
      clearTimeout(afterSoundTimer);
      afterSoundTimer = null;
    }
    if (alertAudioEl) {
      alertAudioEl.onloadedmetadata = null;
      alertAudioEl.onended = null;
      alertAudioEl.onerror = null;
    }
    if (skipVoice) {
      rideAlertSequencePlaying = false;
      lastRideAlertFinishedAt = Date.now();
      notifyAlertFocusEnd();
      onSequenceComplete?.();
      return;
    }
    speakSuperExpress(seqId, onSequenceComplete, speechPhrase, effectiveVolume);
  };

  triggerConfiguredVibration(vibPattern, cfg.vibrationEnabled);

  const el = ensureAlertAudioElement();
  if (el) {
    el.onloadedmetadata = () => {
      if (speechStarted || seqId !== activeAlertSeqId) return;
      if (Number.isFinite(el.duration) && el.duration > 0) {
        if (afterSoundTimer) clearTimeout(afterSoundTimer);
        const safetyMs = Math.min(Math.max(Math.ceil(el.duration * 1000) + 350, 800), 30000);
        afterSoundTimer = setTimeout(triggerSpeechOnce, safetyMs);
      }
    };
    el.onended = triggerSpeechOnce;
    el.onerror = () => {
      if (!customUrl) {
        playWebAudioPulses(
          pulsesToUse,
          cfg.alertType === 'chime' && !effectiveSiren ? 'triangle' : 'sawtooth',
          (effectiveSiren ? 0.72 : 0.55) * effectiveVolume
        );
        afterSoundTimer = setTimeout(triggerSpeechOnce, defaultDurMs + 80);
      } else {
        triggerSpeechOnce();
      }
    };
    el.src = soundUrl;
    el.volume = effectiveVolume;
    el.currentTime = 0;

    // Initial safety timer (updated automatically by onloadedmetadata for custom MP3s)
    afterSoundTimer = setTimeout(triggerSpeechOnce, customUrl ? 14000 : defaultDurMs + 220);

    const playPromise = el.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        if (seqId !== activeAlertSeqId) return;
        if (afterSoundTimer) {
          clearTimeout(afterSoundTimer);
          afterSoundTimer = null;
        }
        if (!customUrl) {
          playWebAudioPulses(
            pulsesToUse,
            cfg.alertType === 'chime' && !effectiveSiren ? 'triangle' : 'sawtooth',
            (effectiveSiren ? 0.72 : 0.55) * effectiveVolume
          );
          afterSoundTimer = setTimeout(triggerSpeechOnce, defaultDurMs + 80);
        } else {
          triggerSpeechOnce();
        }
      });
    }
  } else {
    playWebAudioPulses(
      pulsesToUse,
      cfg.alertType === 'chime' && !effectiveSiren ? 'triangle' : 'sawtooth',
      (effectiveSiren ? 0.72 : 0.55) * effectiveVolume
    );
    afterSoundTimer = setTimeout(triggerSpeechOnce, defaultDurMs + 80);
  }

  return defaultDurMs;
}

export function playPrioritySirenAlert(
  force = false,
  orderId?: number,
  onSequenceComplete?: () => void,
  nativeMeta?: NativeRideAlertMeta
): number {
  return playNewRideAlert(force, orderId, onSequenceComplete, true, nativeMeta);
}

/**
 * Central rule: when a new ride arrives, play [Sound] -> speech ONLY 2 times and stop automatically.
 */
export function playCentralTwoShotAlert(
  force = false,
  orderId?: number,
  isSiren = false,
  nativeMeta?: NativeRideAlertMeta
): void {
  if (!force && !getSoundEnabled()) return;
  if (isNativeApp()) {
    if (getNativePlatform() === 'android') {
      playNewRideAlert(force, orderId, undefined, isSiren, {
        ...nativeMeta,
        maxRepeats: 2,
      });
      return;
    }
    // iOS plays 1 cycle per native trigger, so chain the 2nd shot cleanly
  }
  if (centralSecondShotTimer) {
    clearTimeout(centralSecondShotTimer);
    centralSecondShotTimer = null;
  }

  playNewRideAlert(
    force,
    orderId,
    () => {
      const seqAfterFirst = activeAlertSeqId;
      centralSecondShotTimer = setTimeout(() => {
        centralSecondShotTimer = null;
        if (seqAfterFirst !== activeAlertSeqId) return;
        if (force || getSoundEnabled()) {
          playNewRideAlert(force, orderId, undefined, isSiren, nativeMeta);
        }
      }, 450);
    },
    isSiren,
    nativeMeta
  );
}

export function playNewOrderVoiceAlert(force = false, orderId?: number, isSiren = false): number {
  return playNewRideAlert(force, orderId, undefined, isSiren);
}

export function playEmergencySiren(force = true) {
  if (!force && !getSoundEnabled()) return;
  const cfg = getAlertAudioConfig();
  triggerConfiguredVibration([500, 150, 500, 150, 700], cfg.vibrationEnabled);
  if (cfg.alertType === 'vibration_only' || cfg.volume <= 0.01) return;
  notifyAlertFocusStart(2200);
  const pulses: RingtonePulse[] = [
    { start: 0, dur: 0.25, freq: 880 },
    { start: 0.26, dur: 0.25, freq: 620 },
    { start: 0.52, dur: 0.25, freq: 880 },
    { start: 0.78, dur: 0.25, freq: 620 },
    { start: 1.04, dur: 0.3, freq: 920 },
  ];
  playWavWithWebAudioFallback(
    getEmergencySirenWavUrl(),
    () => {
      playWebAudioPulses(pulses, 'sawtooth', 0.55 * cfg.volume);
    },
    cfg.volume
  );
}

export function playNoticeChime(force = false) {
  if (!force && !getSoundEnabled()) return;
  const cfg = getAlertAudioConfig();
  triggerConfiguredVibration([220, 90, 220], cfg.vibrationEnabled);
  if (cfg.alertType === 'vibration_only' || cfg.volume <= 0.01) return;
  notifyAlertFocusStart(1200);
  const tones: RingtonePulse[] = [
    { start: 0, freq: 659.25, dur: 0.16 },
    { start: 0.18, freq: 880, dur: 0.28 },
  ];
  playWavWithWebAudioFallback(
    getNoticeChimeWavUrl(),
    () => {
      playWebAudioPulses(tones, 'triangle', 0.36 * cfg.volume);
    },
    cfg.volume
  );
}

/**
 * Light, non-intrusive double ping for any new chat message (client, courier, central).
 * Uses a dedicated HTMLAudioElement + WebAudio fallback so it never cuts off ride alerts.
 */
export function playChatMessageSound(force = false): void {
  if (!force && !getSoundEnabled()) return;
  const cfg = getAlertAudioConfig();
  triggerConfiguredVibration([80, 45, 80], cfg.vibrationEnabled);
  if (cfg.alertType === 'vibration_only' || cfg.volume <= 0.01) return;

  const softVolume = Math.min(0.55, Math.max(0.22, cfg.volume * 0.55));
  const softTones: RingtonePulse[] = [
    { start: 0, freq: 783.99, dur: 0.085, wave: 'sine', amp: 0.72 },
    { start: 0.1, freq: 1046.5, dur: 0.16, wave: 'sine', amp: 0.8 },
  ];
  const fallbackPlay = () => {
    playWebAudioPulses(softTones, 'sine', 0.24 * softVolume);
  };

  try {
    const el = ensureChatAudioElement();
    if (el) {
      el.onended = null;
      el.onerror = null;
      el.src = getChatPingWavUrl();
      el.volume = softVolume;
      el.currentTime = 0;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          fallbackPlay();
        });
      }
      return;
    }
  } catch {
    // Fallback below
  }
  fallbackPlay();
}

export function playGentleRepeatChime(force = false) {
  if (!force && !getSoundEnabled()) return;
  const cfg = getAlertAudioConfig();
  triggerConfiguredVibration([260, 100, 260], cfg.vibrationEnabled);
  if (cfg.alertType === 'vibration_only' || cfg.volume <= 0.01) return;
  notifyAlertFocusStart(1200);
  const tones: RingtonePulse[] = [
    { start: 0, freq: 783.99, dur: 0.15 },
    { start: 0.19, freq: 1046.5, dur: 0.26 },
  ];
  playWavWithWebAudioFallback(
    getNoticeChimeWavUrl(),
    () => {
      playWebAudioPulses(tones, 'triangle', 0.4 * cfg.volume);
    },
    cfg.volume
  );
}

// ==================== BACKGROUND WORKER TIMER (UNTHROTTLED IN BACKGROUND) ====================
export function startBackgroundRepeatWorker(intervalMs: number, onTick: () => void): () => void {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    const id = setInterval(onTick, intervalMs);
    return () => clearInterval(id);
  }

  let worker: Worker | null = null;
  let blobUrl: string | null = null;
  let fallbackId: ReturnType<typeof setInterval> | null = null;
  let lastTickAt = 0;

  const fireIfDue = () => {
    const now = Date.now();
    if (now - lastTickAt >= intervalMs - 1000) {
      lastTickAt = now;
      onTick();
    }
  };

  try {
    const code = `
      let timer = null;
      self.onmessage = (e) => {
        if (e.data && e.data.cmd === 'start') {
          if (timer) clearInterval(timer);
          timer = setInterval(() => self.postMessage('tick'), e.data.ms || 9000);
        } else if (e.data && e.data.cmd === 'stop') {
          if (timer) clearInterval(timer);
          timer = null;
        }
      };
    `;
    blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    worker = new Worker(blobUrl);
    worker.onmessage = (e) => {
      if (e.data === 'tick') fireIfDue();
    };
    worker.postMessage({ cmd: 'start', ms: intervalMs });
  } catch {
    // Fallback if CSP blocks Blob Worker
  }

  fallbackId = setInterval(fireIfDue, intervalMs);

  return () => {
    if (fallbackId) clearInterval(fallbackId);
    if (worker) {
      worker.postMessage({ cmd: 'stop' });
      worker.terminate();
    }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
  };
}

// ==================== PWA SERVICE WORKER & WEB PUSH ====================
let swListenerAttached = false;
let swUpdateRunner: ((reloadPage?: boolean) => Promise<void>) | null = null;
let currentAudioUserRole: string | null = null;
let activeSwClickHandler: ((orderId: number) => void) | undefined;
let pendingSwClickOrderId: number | null = null;

export function setCurrentAudioUserRole(role: string | null) {
  currentAudioUserRole = role;
  if (role === null && isNativeApp() && getNativePlatform() === 'android') {
    stopNativeStandbyService().catch(() => {});
  }
}

export function triggerAppUpdateReload() {
  if (swUpdateRunner) {
    swUpdateRunner(true).catch(() => window.location.reload());
  } else {
    window.location.reload();
  }
}

export async function registerServiceWorkerAndNotifications(
  onNotificationClickOrder?: (orderId: number) => void,
  onBackgroundPushAlert?: (payload: {
    orderId?: number;
    eventType?: string;
    urgent?: boolean;
    soundMode?: 'loud' | 'repeat' | 'soft';
    targetRole?: string;
    isSiren?: boolean;
    isFull?: boolean;
    isScheduled?: boolean;
  }) => void,
  onNeedRefresh?: () => void
) {
  if (onNotificationClickOrder) {
    activeSwClickHandler = onNotificationClickOrder;
    if (pendingSwClickOrderId != null) {
      const queuedId = pendingSwClickOrderId;
      pendingSwClickOrderId = null;
      onNotificationClickOrder(queuedId);
    }
  }
  if (typeof window === 'undefined' || isNativeApp() || !('serviceWorker' in navigator)) return;
  try {
    swUpdateRunner = registerSW({
      immediate: true,
      onNeedRefresh() {
        onNeedRefresh?.();
      },
      onRegisteredSW(_swUrl, reg) {
        if (reg) {
          const checkUpdate = () => {
            reg.update().catch(() => {});
          };
          setInterval(checkUpdate, 5 * 60 * 1000);
          window.addEventListener('focus', checkUpdate);
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') checkUpdate();
          });
        }
      },
    });

    if (!swListenerAttached) {
      swListenerAttached = true;
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data?.type === 'NOTIFICATION_CLICK' && event.data?.orderId) {
          const oid = Number(event.data.orderId);
          if (Number.isFinite(oid) && oid > 0) {
            if (activeSwClickHandler) {
              activeSwClickHandler(oid);
            } else {
              pendingSwClickOrderId = oid;
            }
          }
        } else if (event.data?.type === 'PUSH_ORDER_ALERT') {
          const orderId = event.data?.orderId ? Number(event.data.orderId) : undefined;
          const eventType = String(event.data?.eventType || '');
          const soundMode: 'loud' | 'repeat' | 'soft' | undefined =
            event.data?.soundMode === 'loud' ||
            event.data?.soundMode === 'repeat' ||
            event.data?.soundMode === 'soft'
              ? event.data.soundMode
              : undefined;
          const targetRole = event.data?.targetRole ? String(event.data.targetRole) : undefined;
          const isFull = Boolean(event.data?.isFull);
          const isScheduled = Boolean(event.data?.isScheduled);
          const isSiren =
            Boolean(event.data?.isSiren) ||
            isFull ||
            isScheduled ||
            eventType === 'order_scheduled' ||
            eventType === 'scheduled_opened' ||
            eventType === 'scheduled_reminder';

          if (currentAudioUserRole === 'client') {
            const isNonClientRideEvent =
              [
                'order_created',
                'order_assigned',
                'order_alert_repeat',
                'scheduled_opened',
                'order_scheduled',
                'scheduled_reminder',
              ].includes(eventType) ||
              targetRole === 'courier' ||
              targetRole === 'admin' ||
              targetRole === 'staff';
            if (isNonClientRideEvent) {
              return;
            }
            // Client only hears gentle/soft notification on ride accepted or chat message
            playNoticeChime();
          } else if (currentAudioUserRole === 'admin') {
            if (eventType === 'order_alert_repeat') {
              // Central never repeats alert after the 2 initial plays
              return;
            }
            const isNonSirenSoft =
              eventType === 'chat_message' ||
              eventType === 'order_accepted' ||
              eventType === 'order_rated' ||
              eventType === 'notice_created' ||
              (!isSiren && soundMode === 'soft');
            if (isNonSirenSoft) {
              playNoticeChime();
            } else if (!wasOrderAlertTriggeredRecently(orderId, 8000)) {
              playCentralTwoShotAlert(false, orderId, isSiren);
            }
          } else {
            const isRepeat = soundMode === 'repeat' || eventType === 'order_alert_repeat';
            const isNonSirenSoft =
              eventType === 'chat_message' ||
              eventType === 'order_accepted' ||
              eventType === 'order_rated' ||
              eventType === 'notice_created' ||
              (!isSiren && soundMode === 'soft');
            const isLoud =
              !isNonSirenSoft &&
              (isSiren ||
                isRepeat ||
                soundMode === 'loud' ||
                ['order_created', 'order_assigned', 'scheduled_opened', 'push_test'].includes(eventType) ||
                Boolean(event.data?.urgent));

            if (isLoud) {
              if (!wasOrderAlertTriggeredRecently(orderId, 4500)) {
                playNewRideAlert(false, orderId, undefined, isSiren);
              }
            } else {
              playNoticeChime();
            }
          }

          onBackgroundPushAlert?.({
            orderId,
            eventType,
            urgent: Boolean(event.data?.urgent),
            soundMode,
            targetRole,
            isSiren,
            isFull,
            isScheduled,
          });
        } else if (event.data?.type === 'PUSH_SUBSCRIPTION_ROTATED' && event.data?.subscription && getStoredToken()) {
          apiFetch('/api/push/subscribe', {
            method: 'POST',
            body: JSON.stringify({ subscription: event.data.subscription }),
          }).catch(() => {});
        }
      });
    }
  } catch {
    // ignore SW registration failure in restricted environments
  }
}

export async function dismissOrderNotifications(orderId: number): Promise<void> {
  if (isNativeApp()) {
    stopNativeRideAlert(orderId).catch(() => {});
  }
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg || typeof reg.getNotifications !== 'function') return;
    const list = await reg.getNotifications();
    for (const n of list) {
      const dataOrderId = Number((n as any).data?.orderId || 0);
      if (dataOrderId === orderId || (typeof n.tag === 'string' && n.tag.startsWith(`order-${orderId}`))) {
        n.close();
      }
    }
  } catch {
    // ignore
  }
}

export async function unsubscribeWebPush(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = 'PushManager' in window ? await reg?.pushManager?.getSubscription() : null;
    const endpoint = sub?.endpoint;
    if (getStoredToken()) {
      await apiFetch('/api/push/unsubscribe', {
        method: 'POST',
        body: JSON.stringify(endpoint ? { endpoint } : {}),
      }).catch(() => {});
    }
    if (sub) {
      await sub.unsubscribe().catch(() => {});
    }
  } catch {
    // ignore push unsubscribe failure during logout
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function uint8ArraysEqual(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export async function ensureServiceWorkerReady(
  timeoutMs = 5000
): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    let reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) {
      reg = await navigator.serviceWorker.getRegistration();
    }
    if (reg?.active) {
      return reg;
    }

    // Wait briefly for registerSW() (/sw.js or /dev-sw.js) before falling back to /sw-push.js,
    // preventing two Service Worker scripts from racing and dropping Push subscriptions on scope '/'.
    const waitExistingMs = Math.min(2500, timeoutMs);
    const readyFirst = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), waitExistingMs)),
    ]);
    if (readyFirst?.active) return readyFirst;

    reg = (await navigator.serviceWorker.getRegistration('/')) || (await navigator.serviceWorker.getRegistration());
    if (!reg) {
      try {
        reg = await navigator.serviceWorker.register('/sw-push.js', { scope: '/' });
      } catch {
        // continue to navigator.serviceWorker.ready fallback
      }
    }
    if (reg?.active) {
      return reg;
    }

    const readyReg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (readyReg?.active) return readyReg;
    const finalReg =
      (await navigator.serviceWorker.getRegistration('/')) ||
      (await navigator.serviceWorker.getRegistration());
    return finalReg?.active ? finalReg : readyReg;
  } catch {
    return null;
  }
}

export async function ensureWebPushSubscribedDetailed(): Promise<{ ok: boolean; reason?: string }> {
  if (typeof window === 'undefined') return { ok: false, reason: 'no_window' };
  if (!('serviceWorker' in navigator)) return { ok: false, reason: 'no_service_worker' };
  if (!('PushManager' in window)) return { ok: false, reason: 'no_push_manager' };
  if (!('Notification' in window)) return { ok: false, reason: 'no_notification_api' };
  const effectivePerm = await readEffectiveNotificationPermission();
  if (effectivePerm !== 'granted') {
    return {
      ok: false,
      reason: isEmbeddedIframe() ? 'iframe_permission_blocked' : `permission_${effectivePerm}`,
    };
  }
  if (!getStoredToken()) return { ok: false, reason: 'not_logged_in' };

  try {
    const reg = await ensureServiceWorkerReady(5000);
    if (!reg) return { ok: false, reason: 'sw_not_ready' };

    const { publicKey } = await apiFetch<{ publicKey: string }>('/api/push/vapid-public-key');
    if (!publicKey) return { ok: false, reason: 'missing_vapid_key' };
    const expectedKeyBytes = urlBase64ToUint8Array(publicKey);

    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey) {
      const existingKeyBytes = new Uint8Array(sub.options.applicationServerKey);
      if (!uint8ArraysEqual(existingKeyBytes, expectedKeyBytes)) {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }
    }

    if (sub) {
      const existingJson = sub.toJSON();
      if (!existingJson?.endpoint || !existingJson?.keys?.p256dh || !existingJson?.keys?.auth) {
        await sub.unsubscribe().catch(() => {});
        sub = null;
      }
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKeyBytes as unknown as BufferSource,
      });
    }
    const jsonSub = sub.toJSON();
    if (!jsonSub?.endpoint || !jsonSub?.keys?.p256dh || !jsonSub?.keys?.auth) {
      return { ok: false, reason: 'subscribe_error' };
    }
    await apiFetch('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription: jsonSub }),
    });
    emitPermissionsChanged();
    return { ok: true };
  } catch (err: any) {
    if (err?.status === 400 || err?.status === 401 || err?.status === 503) {
      return { ok: false, reason: 'server_sync_failed' };
    }
    return { ok: false, reason: 'subscribe_error' };
  }
}

export async function ensureWebPushSubscribed(): Promise<boolean> {
  const res = await ensureWebPushSubscribedDetailed();
  return res.ok;
}

export async function getPushRegistrationStatus(): Promise<{
  swActive: boolean;
  browserSubscribed: boolean;
  serverSynced: boolean;
  activeSubscriptions: number;
}> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return { swActive: false, browserSubscribed: false, serverSynced: false, activeSubscriptions: 0 };
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const swActive = Boolean(reg?.active);
    const sub = 'PushManager' in window ? await reg?.pushManager?.getSubscription() : null;
    const browserSubscribed = Boolean(sub);

    if (!getStoredToken()) {
      return { swActive, browserSubscribed, serverSynced: false, activeSubscriptions: 0 };
    }

    const endpoint = sub?.endpoint ? encodeURIComponent(sub.endpoint) : '';
    const res = await apiFetch<{ activeSubscriptions: number; currentDeviceRegistered: boolean }>(
      `/api/push/status${endpoint ? `?endpoint=${endpoint}` : ''}`
    );
    return {
      swActive,
      browserSubscribed,
      serverSynced: Boolean(res?.currentDeviceRegistered) && browserSubscribed,
      activeSubscriptions: Number(res?.activeSubscriptions || 0),
    };
  } catch {
    return { swActive: false, browserSubscribed: false, serverSynced: false, activeSubscriptions: 0 };
  }
}

export async function hasActivePushSubscription(): Promise<boolean> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return false;
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    return Boolean(sub);
  } catch {
    return false;
  }
}

export interface NotificationRequestResult {
  permission: NotificationPermission;
  supported: boolean;
  wasAlreadyDenied: boolean;
  promptShownLikely: boolean;
  inIframe: boolean;
  isIosNeedsPwa: boolean;
  isInAppWebView: boolean;
}

export async function requestNotificationPermissionDetailed(): Promise<NotificationRequestResult> {
  const inIframe = isEmbeddedIframe();
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isInAppWebView = /FBAN|FBAV|Instagram|WhatsApp|Line\/|;\s*wv\)/i.test(ua);
  const supported =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    typeof Notification.requestPermission === 'function';
  const isIosNeedsPwa = detectDevicePlatform() === 'ios' && !isStandalonePwa() && !supported;

  if (!supported) {
    return {
      permission: 'denied',
      supported: false,
      wasAlreadyDenied: false,
      promptShownLikely: false,
      inIframe,
      isIosNeedsPwa,
      isInAppWebView,
    };
  }

  const beforePerm: NotificationPermission = Notification.permission;
  if (beforePerm === 'granted') {
    return {
      permission: 'granted',
      supported: true,
      wasAlreadyDenied: false,
      promptShownLikely: true,
      inIframe,
      isIosNeedsPwa: false,
      isInAppWebView,
    };
  }

  if (beforePerm === 'denied') {
    return {
      permission: 'denied',
      supported: true,
      wasAlreadyDenied: true,
      promptShownLikely: false,
      inIframe,
      isIosNeedsPwa: false,
      isInAppWebView,
    };
  }

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const perm = await new Promise<NotificationPermission>((resolve) => {
    let settled = false;
    const finish = (val?: NotificationPermission) => {
      if (settled) return;
      settled = true;
      resolve(val || Notification.permission);
    };
    try {
      const maybePromise = Notification.requestPermission((cbPerm) => finish(cbPerm));
      if (maybePromise && typeof (maybePromise as Promise<NotificationPermission>).then === 'function') {
        (maybePromise as Promise<NotificationPermission>).then(
          (p) => finish(p),
          () => finish(Notification.permission)
        );
      }
      // Safety fallback if a browser hangs callback & promise
      setTimeout(() => finish(Notification.permission), 12000);
    } catch {
      finish(Notification.permission);
    }
  });
  const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  const promptShownLikely = perm === 'granted' || elapsedMs >= 180;

  return {
    permission: perm,
    supported: true,
    wasAlreadyDenied: false,
    promptShownLikely,
    inIframe,
    isIosNeedsPwa: false,
    isInAppWebView,
  };
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  const res = await requestNotificationPermissionDetailed();
  return res.permission;
}

export async function showPushNotification(
  title: string,
  body: string,
  orderId?: number,
  onClickOrder?: (orderId: number) => void,
  options?: { urgent?: boolean; soundMode?: 'loud' | 'repeat' | 'soft'; tag?: string }
) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const cfg = getAlertAudioConfig();
  const soundOff = !getSoundEnabled() || cfg.alertType === 'vibration_only' || cfg.volume <= 0.01;
  const soundMode = options?.soundMode || (options?.urgent === false ? 'soft' : orderId ? 'loud' : 'soft');
  const isLoud = soundMode === 'loud';
  const isRepeat = soundMode === 'repeat';
  const keepVisible = options?.urgent ?? (isLoud || isRepeat);
  const tag = options?.tag || (orderId ? `order-${orderId}` : 'motoboy-notice');
  const vibratePattern = cfg.vibrationEnabled
    ? isLoud
      ? [600, 150, 600, 150, 600, 150, 800]
      : isRepeat
      ? [280, 120, 280]
      : [220, 100, 220]
    : [];

  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg && reg.showNotification) {
      await reg.showNotification(title, {
        body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag,
        renotify: true,
        requireInteraction: keepVisible,
        silent: soundOff,
        timestamp: Date.now(),
        ...(cfg.vibrationEnabled ? { vibrate: vibratePattern } : {}),
        actions: orderId ? [{ action: 'open', title: 'Ver Corrida' }] : [],
        data: { url: orderId ? `/?orderId=${encodeURIComponent(String(orderId))}` : '/', orderId },
      } as any);
      return;
    }
  } catch {
    // Fallback to Notification constructor
  }

  try {
    const n = new Notification(title, {
      body,
      icon: '/pwa-192x192.png',
      tag,
      silent: soundOff,
    });
    n.onclick = () => {
      window.focus();
      if (orderId && onClickOrder) onClickOrder(orderId);
      n.close();
    };
  } catch {
    // ignore
  }
}

export function detectDevicePlatform(): 'ios' | 'android' | 'desktop' {
  const nativeP = getNativePlatform();
  if (nativeP === 'android') return 'android';
  if (nativeP === 'ios') return 'ios';
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/Android/i.test(ua)) {
    return 'android';
  }
  return 'desktop';
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as any).standalone === true
  );
}
