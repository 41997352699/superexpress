import {
  deleteStoredContinuousAudioEntry,
  getStoredContinuousAudioEntry,
  registerAlertAudioFocusHandlers,
  releaseScreenWakeLock,
  requestScreenWakeLock,
  saveStoredContinuousAudioEntry,
  setKeepaliveSuppressedByContinuousAudio,
  unlockAudioContext,
  validateAndReadAudioFile,
} from './audio';
import { isNativeApp, SuperExpressAudio } from './nativeBridge';

export type ContinuousSourceType = 'ambient' | 'pulse' | 'custom';
export type ContinuousPlaybackStatus = 'stopped' | 'playing' | 'paused';
export type AudioFocusStatus =
  | 'idle'
  | 'active'
  | 'ducked_for_alert'
  | 'interrupted_external';

export interface ContinuousAudioState {
  status: ContinuousPlaybackStatus;
  sourceType: ContinuousSourceType;
  customTrackName: string | null;
  volume: number;
  currentTimeSec: number;
  durationSec: number;
  totalElapsedSec: number;
  audioFocusStatus: AudioFocusStatus;
  mediaSessionActive: boolean;
  wakeLockActive: boolean;
  lastError: string | null;
}

const SOURCE_STORAGE_KEY = 'se_continuous_source_v1';
const VOLUME_STORAGE_KEY = 'se_continuous_volume_v1';

let ambientWavUrl: string | null = null;
let pulseWavUrl: string | null = null;
let customTrackUrl: string | null = null;
let audioEl: HTMLAudioElement | null = null;
let initializedFromIdb = false;
let internalControlChange = false;
let intendedPlaying = false;
let isDuckedForAlert = false;
let elapsedTimer: ReturnType<typeof setInterval> | null = null;
let visibilityHookAttached = false;

function readInitialSource(): ContinuousSourceType {
  if (typeof window === 'undefined') return 'ambient';
  try {
    const val = localStorage.getItem(SOURCE_STORAGE_KEY);
    if (val === 'ambient' || val === 'pulse' || val === 'custom') return val;
  } catch {
    // ignore
  }
  return 'ambient';
}

function readInitialVolume(): number {
  if (typeof window === 'undefined') return 0.65;
  try {
    const num = Number(localStorage.getItem(VOLUME_STORAGE_KEY));
    if (Number.isFinite(num) && num >= 0 && num <= 1) return num;
  } catch {
    // ignore
  }
  return 0.65;
}

let state: ContinuousAudioState = {
  status: 'stopped',
  sourceType: readInitialSource(),
  customTrackName: null,
  volume: readInitialVolume(),
  currentTimeSec: 0,
  durationSec: 0,
  totalElapsedSec: 0,
  audioFocusStatus: 'idle',
  mediaSessionActive: false,
  wakeLockActive: false,
  lastError: null,
};

const listeners = new Set<(s: ContinuousAudioState) => void>();

function emitState() {
  const snapshot = { ...state };
  for (const cb of Array.from(listeners)) {
    try {
      cb(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

export function getContinuousAudioState(): ContinuousAudioState {
  return { ...state };
}

export function subscribeContinuousAudioState(
  cb: (s: ContinuousAudioState) => void
): () => void {
  listeners.add(cb);
  cb({ ...state });
  return () => {
    listeners.delete(cb);
  };
}

function encodeMonoWavUrl(samples: Float32Array, sampleRate = 22050): string {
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

  return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
}

// Seamless 8-second loop harmonic ambient track (integer cycles in 8s -> click-free wrap)
function getAmbientWavUrl(): string {
  if (ambientWavUrl) return ambientWavUrl;
  const sr = 22050;
  const durSec = 8;
  const total = sr * durSec;
  const samples = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const t = i / sr;
    const breath = 0.72 + 0.28 * Math.sin(2 * Math.PI * 0.25 * t);
    const fundamental = Math.sin(2 * Math.PI * 131 * t) * 0.22;
    const fifth = Math.sin(2 * Math.PI * 196.5 * t) * 0.14;
    const ninth = Math.sin(2 * Math.PI * 294.75 * t) * 0.09;
    const shimmer = Math.sin(2 * Math.PI * 393 * t) * 0.04 * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.5 * t));
    samples[i] = (fundamental + fifth + ninth + shimmer) * breath;
  }

  ambientWavUrl = encodeMonoWavUrl(samples, sr);
  return ambientWavUrl;
}

// Seamless 4-second operational sonar heartbeat track (audible monitoring in background)
function getPulseWavUrl(): string {
  if (pulseWavUrl) return pulseWavUrl;
  const sr = 22050;
  const durSec = 4;
  const total = sr * durSec;
  const samples = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const t = i / sr;
    // Soft low-level continuous carrier so Android keeps the audio stream active seamlessly
    let val = Math.sin(2 * Math.PI * 110 * t) * 0.045;

    // Gentle operational double-ping at t=0.10..0.28 and t=0.36..0.58
    if (t >= 0.1 && t <= 0.28) {
      const lt = t - 0.1;
      const env = Math.sin((Math.PI * lt) / 0.18);
      val += Math.sin(2 * Math.PI * 523.25 * lt) * 0.34 * env;
    } else if (t >= 0.36 && t <= 0.58) {
      const lt = t - 0.36;
      const env = Math.sin((Math.PI * lt) / 0.22);
      val += Math.sin(2 * Math.PI * 659.25 * lt) * 0.36 * env;
    }

    samples[i] = Math.max(-0.95, Math.min(0.95, val));
  }

  pulseWavUrl = encodeMonoWavUrl(samples, sr);
  return pulseWavUrl;
}

function resolveEffectiveSourceUrl(): { url: string; label: string; sourceUsed: ContinuousSourceType } {
  if (state.sourceType === 'custom' && customTrackUrl && state.customTrackName) {
    return {
      url: customTrackUrl,
      label: state.customTrackName,
      sourceUsed: 'custom',
    };
  }
  if (state.sourceType === 'pulse') {
    return {
      url: getPulseWavUrl(),
      label: 'Sinal Operacional Contínuo',
      sourceUsed: 'pulse',
    };
  }
  return {
    url: getAmbientWavUrl(),
    label: 'Áudio Ambiente Contínuo',
    sourceUsed: 'ambient',
  };
}

function applyEffectiveVolume() {
  if (!audioEl) return;
  const target = isDuckedForAlert ? Math.min(state.volume, 0.12) : state.volume;
  audioEl.volume = Math.max(0, Math.min(1, target));
}

function updateMediaSession(active: boolean, playbackState: 'playing' | 'paused' | 'none') {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    state.mediaSessionActive = false;
    return;
  }
  try {
    const resolved = resolveEffectiveSourceUrl();
    if (active) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: resolved.label,
        artist: 'Motoboy · Reprodução Contínua',
        album: 'Segundo Plano Ativo',
        artwork: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
        ],
      });
      navigator.mediaSession.setActionHandler('play', () => {
        startContinuousAudio().catch(() => {});
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        pauseContinuousAudio();
      });
      navigator.mediaSession.setActionHandler('stop', () => {
        stopContinuousAudio();
      });
    } else {
      navigator.mediaSession.setActionHandler('play', null);
      navigator.mediaSession.setActionHandler('pause', null);
      navigator.mediaSession.setActionHandler('stop', null);
    }
    navigator.mediaSession.playbackState = playbackState;
    state.mediaSessionActive = active;
  } catch {
    state.mediaSessionActive = false;
  }
}

function startElapsedTicker() {
  if (elapsedTimer) clearInterval(elapsedTimer);
  elapsedTimer = setInterval(() => {
    if (state.status !== 'playing' || !audioEl) return;
    state.currentTimeSec = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : state.currentTimeSec;
    state.durationSec = Number.isFinite(audioEl.duration) ? audioEl.duration : state.durationSec;
    if (!audioEl.paused) {
      state.totalElapsedSec += 1;
    }
    emitState();
  }, 1000);
}

function stopElapsedTicker() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function attachVisibilityAndFocusWatchers() {
  if (visibilityHookAttached || typeof document === 'undefined') return;
  visibilityHookAttached = true;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && intendedPlaying && state.status === 'playing') {
      requestScreenWakeLock()
        .then((ok) => {
          state.wakeLockActive = ok;
          emitState();
        })
        .catch(() => {});
      if (audioEl && audioEl.paused && state.audioFocusStatus !== 'interrupted_external') {
        audioEl.play().catch(() => {});
      }
    }
  });
}

function ensureAudioElement(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (audioEl) return audioEl;

  audioEl = new Audio();
  audioEl.loop = true;
  audioEl.preload = 'auto';
  audioEl.setAttribute('playsinline', 'true');

  audioEl.addEventListener('loadedmetadata', () => {
    if (!audioEl) return;
    state.durationSec = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
    emitState();
  });

  audioEl.addEventListener('timeupdate', () => {
    if (!audioEl) return;
    state.currentTimeSec = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
  });

  audioEl.addEventListener('play', () => {
    if (internalControlChange) return;
    intendedPlaying = true;
    state.status = 'playing';
    state.audioFocusStatus = isDuckedForAlert ? 'ducked_for_alert' : 'active';
    state.lastError = null;
    setKeepaliveSuppressedByContinuousAudio(true);
    updateMediaSession(true, 'playing');
    startElapsedTicker();
    emitState();
  });

  audioEl.addEventListener('pause', () => {
    if (internalControlChange) return;
    // External pause (e.g., incoming phone call, headset unplugged, Spotify/YouTube took AudioFocus)
    intendedPlaying = false;
    state.status = 'paused';
    state.audioFocusStatus = 'interrupted_external';
    setKeepaliveSuppressedByContinuousAudio(false);
    updateMediaSession(true, 'paused');
    stopElapsedTicker();
    emitState();
  });

  audioEl.addEventListener('ended', () => {
    // Fallback safeguard if mobile browser ignores loop=true in background
    if (intendedPlaying && audioEl) {
      audioEl.currentTime = 0;
      audioEl.play().catch(() => {});
    }
  });

  audioEl.addEventListener('error', () => {
    state.lastError = 'Falha ao reproduzir a faixa selecionada. Usando áudio contínuo padrão.';
    if (state.sourceType === 'custom') {
      state.sourceType = 'ambient';
      try {
        localStorage.setItem(SOURCE_STORAGE_KEY, 'ambient');
      } catch {
        // ignore
      }
      if (intendedPlaying && audioEl) {
        audioEl.src = getAmbientWavUrl();
        audioEl.play().catch(() => {});
      }
    }
    emitState();
  });

  attachVisibilityAndFocusWatchers();
  return audioEl;
}

// Connect Alert <-> Continuous Audio Focus ducking automatically
if (typeof window !== 'undefined') {
  registerAlertAudioFocusHandlers({
    onStart: () => {
      isDuckedForAlert = true;
      if (state.status === 'playing') {
        state.audioFocusStatus = 'ducked_for_alert';
        applyEffectiveVolume();
        emitState();
      }
    },
    onEnd: () => {
      isDuckedForAlert = false;
      if (state.status === 'playing') {
        state.audioFocusStatus = 'active';
        applyEffectiveVolume();
        emitState();
      }
    },
  });
}

let nativeContinuousListenerBound = false;

function ensureNativeContinuousListener() {
  if (nativeContinuousListenerBound || !isNativeApp()) return;
  nativeContinuousListenerBound = true;
  SuperExpressAudio.addListener('continuousStateChanged', (ev) => {
    state.status = ev.status;
    if (ev.sourceType === 'ambient' || ev.sourceType === 'pulse' || ev.sourceType === 'custom') {
      state.sourceType = ev.sourceType;
    }
    if (Number.isFinite(ev.volume)) {
      state.volume = Math.max(0, Math.min(1, ev.volume));
    }
    state.totalElapsedSec = Number.isFinite(ev.totalElapsedSec) ? ev.totalElapsedSec : state.totalElapsedSec;
    state.mediaSessionActive = ev.status === 'playing' || ev.status === 'paused';
    state.audioFocusStatus = ev.ducked
      ? 'ducked_for_alert'
      : ev.status === 'playing'
      ? 'active'
      : 'idle';
    state.lastError = null;
    emitState();
  }).catch(() => {});
}

export async function initContinuousAudioStorage(): Promise<void> {
  if (initializedFromIdb || typeof window === 'undefined') return;
  initializedFromIdb = true;
  if (isNativeApp()) {
    ensureNativeContinuousListener();
    try {
      const info = await SuperExpressAudio.getDeviceInfo();
      if (info?.customTrackName) {
        state.customTrackName = info.customTrackName;
      }
      if (info?.continuousStatus === 'playing' || info?.continuousStatus === 'paused') {
        state.status = info.continuousStatus;
        state.mediaSessionActive = true;
        state.audioFocusStatus = info.continuousStatus === 'playing' ? 'active' : 'idle';
      }
      emitState();
    } catch {
      // ignore native device info failure
    }
    return;
  }
  try {
    const entry = await getStoredContinuousAudioEntry();
    if (entry) {
      if (customTrackUrl) URL.revokeObjectURL(customTrackUrl);
      customTrackUrl = URL.createObjectURL(entry.blob);
      state.customTrackName = entry.name;
      emitState();
    } else if (state.sourceType === 'custom') {
      state.sourceType = 'ambient';
      emitState();
    }
  } catch {
    // ignore IndexedDB initialization errors
  }
}

if (typeof window !== 'undefined') {
  initContinuousAudioStorage().catch(() => {});
}

export async function startContinuousAudio(
  overrideSource?: ContinuousSourceType
): Promise<boolean> {
  await initContinuousAudioStorage();
  unlockAudioContext();

  if (overrideSource) {
    state.sourceType = overrideSource;
    try {
      localStorage.setItem(SOURCE_STORAGE_KEY, overrideSource);
    } catch {
      // ignore
    }
  }

  if (isNativeApp()) {
    ensureNativeContinuousListener();
    try {
      await SuperExpressAudio.startContinuousAudio({
        sourceType: state.sourceType,
        volume: state.volume,
      });
      intendedPlaying = true;
      state.status = 'playing';
      state.audioFocusStatus = 'active';
      state.mediaSessionActive = true;
      state.lastError = null;
      setKeepaliveSuppressedByContinuousAudio(true);
      emitState();
      return true;
    } catch (e: any) {
      state.lastError = e?.message || 'Não foi possível iniciar o serviço nativo de áudio contínuo.';
      emitState();
      return false;
    }
  }

  const el = ensureAudioElement();
  if (!el) {
    state.lastError = 'Reprodução de áudio HTML5 não suportada neste ambiente.';
    emitState();
    return false;
  }

  const resolved = resolveEffectiveSourceUrl();
  if (resolved.sourceUsed !== state.sourceType && state.sourceType === 'custom') {
    state.sourceType = resolved.sourceUsed;
  }

  internalControlChange = true;
  try {
    const currentSrc = el.getAttribute('data-source-key');
    const nextKey = `${resolved.sourceUsed}:${resolved.label}`;
    if (currentSrc !== nextKey || !el.src) {
      el.src = resolved.url;
      el.setAttribute('data-source-key', nextKey);
      el.currentTime = 0;
    }
    applyEffectiveVolume();
    intendedPlaying = true;
    await el.play();
    state.status = 'playing';
    state.audioFocusStatus = isDuckedForAlert ? 'ducked_for_alert' : 'active';
    state.lastError = null;
    setKeepaliveSuppressedByContinuousAudio(true);
    updateMediaSession(true, 'playing');
    startElapsedTicker();
    requestScreenWakeLock()
      .then((wl) => {
        state.wakeLockActive = wl;
        emitState();
      })
      .catch(() => {});
    emitState();
    return true;
  } catch {
    intendedPlaying = false;
    state.status = 'stopped';
    state.audioFocusStatus = 'idle';
    state.lastError =
      'O navegador bloqueou o início automático. Toque no botão Iniciar novamente.';
    setKeepaliveSuppressedByContinuousAudio(false);
    updateMediaSession(false, 'none');
    emitState();
    return false;
  } finally {
    internalControlChange = false;
  }
}

export function pauseContinuousAudio(): void {
  intendedPlaying = false;
  if (isNativeApp()) {
    SuperExpressAudio.pauseContinuousAudio().catch(() => {});
    state.status = 'paused';
    state.audioFocusStatus = 'idle';
    setKeepaliveSuppressedByContinuousAudio(false);
    emitState();
    return;
  }
  internalControlChange = true;
  try {
    if (audioEl) {
      audioEl.pause();
    }
    state.status = 'paused';
    state.audioFocusStatus = 'idle';
    setKeepaliveSuppressedByContinuousAudio(false);
    updateMediaSession(true, 'paused');
    stopElapsedTicker();
    emitState();
  } finally {
    internalControlChange = false;
  }
}

export function stopContinuousAudio(): void {
  intendedPlaying = false;
  if (isNativeApp()) {
    SuperExpressAudio.stopContinuousAudio().catch(() => {});
    state.status = 'stopped';
    state.currentTimeSec = 0;
    state.totalElapsedSec = 0;
    state.audioFocusStatus = 'idle';
    state.mediaSessionActive = false;
    state.lastError = null;
    setKeepaliveSuppressedByContinuousAudio(false);
    emitState();
    return;
  }
  internalControlChange = true;
  try {
    if (audioEl) {
      audioEl.pause();
      try {
        audioEl.currentTime = 0;
      } catch {
        // ignore
      }
    }
    state.status = 'stopped';
    state.currentTimeSec = 0;
    state.totalElapsedSec = 0;
    state.audioFocusStatus = 'idle';
    state.lastError = null;
    setKeepaliveSuppressedByContinuousAudio(false);
    updateMediaSession(false, 'none');
    stopElapsedTicker();
    releaseScreenWakeLock()
      .then(() => {
        state.wakeLockActive = false;
        emitState();
      })
      .catch(() => {});
    emitState();
  } finally {
    internalControlChange = false;
  }
}

export async function setContinuousAudioSource(
  source: ContinuousSourceType
): Promise<void> {
  const wasPlaying = state.status === 'playing';
  state.sourceType = source;
  state.lastError = null;
  try {
    localStorage.setItem(SOURCE_STORAGE_KEY, source);
  } catch {
    // ignore
  }
  emitState();
  if (wasPlaying) {
    await startContinuousAudio(source);
  }
}

export function setContinuousAudioVolume(vol: number): void {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(vol) ? vol : 0.65));
  state.volume = clamped;
  try {
    localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
  } catch {
    // ignore
  }
  if (isNativeApp()) {
    SuperExpressAudio.setContinuousVolume({ volume: clamped }).catch(() => {});
  } else {
    applyEffectiveVolume();
  }
  emitState();
}

export async function uploadContinuousAudioFile(file: File): Promise<{ name: string }> {
  const { name, dataUrl, blob } = await validateAndReadAudioFile(file);
  if (isNativeApp()) {
    await SuperExpressAudio.saveCustomContinuousTrack({ base64Data: dataUrl, fileName: name });
  } else {
    await saveStoredContinuousAudioEntry(name, blob);
    if (customTrackUrl) URL.revokeObjectURL(customTrackUrl);
    customTrackUrl = URL.createObjectURL(blob);
  }
  state.customTrackName = name;
  state.sourceType = 'custom';
  state.lastError = null;
  try {
    localStorage.setItem(SOURCE_STORAGE_KEY, 'custom');
  } catch {
    // ignore
  }
  const wasPlaying = state.status === 'playing';
  emitState();
  if (wasPlaying) {
    await startContinuousAudio('custom');
  }
  return { name };
}

export async function clearContinuousAudioFile(): Promise<void> {
  if (isNativeApp()) {
    await SuperExpressAudio.clearCustomContinuousTrack().catch(() => {});
  } else {
    if (customTrackUrl) {
      URL.revokeObjectURL(customTrackUrl);
      customTrackUrl = null;
    }
    await deleteStoredContinuousAudioEntry();
  }
  state.customTrackName = null;
  if (state.sourceType === 'custom') {
    state.sourceType = 'ambient';
    try {
      localStorage.setItem(SOURCE_STORAGE_KEY, 'ambient');
    } catch {
      // ignore
    }
    if (state.status === 'playing') {
      await startContinuousAudio('ambient');
    }
  }
  emitState();
}
