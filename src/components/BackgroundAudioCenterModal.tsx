import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  Bell,
  CheckCircle2,
  Headphones,
  Pause,
  Play,
  Radio,
  RefreshCw,
  ShieldCheck,
  Siren,
  Smartphone,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../utils/api';
import SearchableSelect from './SearchableSelect';
import {
  ensureWebPushSubscribedDetailed,
  getAlertAudioConfig,
  getSoundEnabled,
  playNewRideAlert,
  playNoticeChime,
  playPrioritySirenAlert,
  stopAllAlertSounds,
  subscribeAlertConfigChanges,
  unlockAudioContext,
  updateAlertAudioConfig,
  type AlertAudioConfig,
  type AlertTypeSetting,
} from '../utils/audio';
import {
  clearContinuousAudioFile,
  getContinuousAudioState,
  pauseContinuousAudio,
  setContinuousAudioSource,
  setContinuousAudioVolume,
  startContinuousAudio,
  stopContinuousAudio,
  subscribeContinuousAudioState,
  uploadContinuousAudioFile,
  type ContinuousAudioState,
  type ContinuousSourceType,
} from '../utils/continuousAudio';
import {
  isNativeApp,
  getNativeBatteryStatus,
  getNativeDeviceInfo,
  getManufacturerGuide,
  openFullScreenIntentSettings,
  openManufacturerBatterySettings,
  openNativeBatteryOptimization,
  openNativeExactAlarmSettings,
  openNativeNotificationSettings,
  openNativeUrgentChannelSettings,
  openOverlayPermissionSettings,
  requestAndSyncNativePush,
  triggerNativeDelayedTest,
  getStoredNativePushToken,
  type NativeDeviceInfo,
} from '../utils/nativeBridge';
import AudioFilePicker from './AudioFilePicker';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

type AudioModalTab = 'alerts' | 'continuous' | 'tests';

interface PushDiagnosticsResponse {
  vapidConfigured: boolean;
  fcmConfigured?: boolean;
  fcmProjectId?: string | null;
  androidProjectId?: string | null;
  fcmProjectMismatch?: boolean;
  fcmLastError?: string | null;
  activeSubscriptions: number;
  webSubscriptions?: number;
  nativePushTokens?: number;
  currentDeviceRegistered: boolean;
  nativeDeviceRegistered?: boolean;
  endpoints?: Array<{ host: string; isFcm: boolean; createdAt: string }>;
}

interface BackgroundAudioCenterModalProps {
  open: boolean;
  initialTab?: AudioModalTab;
  onClose: () => void;
  onOpenPermissions: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  realtimeConnected: { sse: boolean; ws: boolean };
  activeRepeatOrderId?: number | null;
  activeRepeatCount?: number;
  onAcknowledgeActiveAlert?: () => void;
  userRole?: string;
}

const SCENARIO_CHECKS_KEY = 'se_android_8_scenarios_v1';

const SCENARIO_LIST: Array<{ id: string; label: string; target: string }> = [
  { id: '1_open', label: '1. Aplicativo aberto', target: 'Sistemas 1 e 2' },
  { id: '2_minimized', label: '2. Aplicativo minimizado', target: 'Sistemas 1 e 2' },
  { id: '3_locked', label: '3. Celular bloqueado', target: 'Sistemas 1 e 2' },
  { id: '4_screen_off', label: '4. Tela apagada', target: 'Sistemas 1 e 2' },
  { id: '5_battery_saver', label: '5. Economia de bateria ativada', target: 'Sistemas 1 e 2' },
  { id: '6_other_app', label: '6. Outro aplicativo aberto', target: 'Sistemas 1 e 2' },
  { id: '7_reconnect', label: '7. Internet desconectada e reconectada', target: 'Recuperação' },
  { id: '8_killed', label: '8. Aplicativo encerrado pelo sistema', target: 'Push FCM (Sist. 1)' },
];

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export default function BackgroundAudioCenterModal({
  open,
  initialTab = 'alerts',
  onClose,
  onOpenPermissions,
  soundEnabled,
  onToggleSound,
  realtimeConnected,
  activeRepeatOrderId,
  activeRepeatCount = 0,
  onAcknowledgeActiveAlert,
  userRole,
}: BackgroundAudioCenterModalProps) {
  const isOnline = useOnlineStatus();
  const [tab, setTab] = useState<AudioModalTab>(initialTab);
  const [alertCfg, setAlertCfg] = useState<AlertAudioConfig>(() => getAlertAudioConfig());
  const [contState, setContState] = useState<ContinuousAudioState>(() => getContinuousAudioState());
  const [uploadingTrack, setUploadingTrack] = useState(false);
  const [trackMsg, setTrackMsg] = useState('');
  const [trackErr, setTrackErr] = useState('');

  const [diagLoading, setDiagLoading] = useState(false);
  const [pushDiag, setPushDiag] = useState<PushDiagnosticsResponse | null>(null);
  const [swActive, setSwActive] = useState(false);
  const [notifPerm, setNotifPerm] = useState<NotificationPermission>('default');
  const [nativeInfo, setNativeInfo] = useState<NativeDeviceInfo | null>(null);
  const [batteryInfo, setBatteryInfo] = useState<{ level: number; charging: boolean } | null>(null);

  const [pushCountdown, setPushCountdown] = useState<number | null>(null);
  const pushTargetAtRef = useRef<number | null>(null);
  const [testMsg, setTestMsg] = useState('');
  const [testErr, setTestErr] = useState('');
  const [repeatTestCount, setRepeatTestCount] = useState<number>(0);
  const repeatTestTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const nativeApp = isNativeApp();

  const [checkedScenarios, setCheckedScenarios] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(SCENARIO_CHECKS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setAlertCfg(getAlertAudioConfig());
      setContState(getContinuousAudioState());
    } else {
      if (repeatTestTimerRef.current) {
        clearInterval(repeatTestTimerRef.current);
        repeatTestTimerRef.current = null;
        setRepeatTestCount(0);
      }
      pushTargetAtRef.current = null;
      setPushCountdown(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    const unsubAlert = subscribeAlertConfigChanges((cfg) => setAlertCfg(cfg));
    const unsubCont = subscribeContinuousAudioState((s) => setContState(s));
    return () => {
      unsubAlert();
      unsubCont();
    };
  }, []);

  const refreshDiagnostics = useCallback(async () => {
    setDiagLoading(true);
    try {
      if (nativeApp) {
        const info = await getNativeDeviceInfo(true);
        setNativeInfo(info);
        setSwActive(true);
        setNotifPerm(info?.notificationsEnabled ? 'granted' : 'denied');
        const nt = info?.fcmToken || getStoredNativePushToken() || '';
        const res = await apiFetch<PushDiagnosticsResponse>(
          `/api/push/diagnostics${nt ? `?nativeToken=${encodeURIComponent(nt)}` : ''}`
        ).catch(() => null);
        if (res) setPushDiag(res);
      } else {
        if (typeof window !== 'undefined' && 'Notification' in window) {
          setNotifPerm(Notification.permission);
        }
        let endpoint = '';
        if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
          const reg =
            (await navigator.serviceWorker.getRegistration('/').catch(() => undefined)) ||
            (await navigator.serviceWorker.getRegistration().catch(() => undefined));
          setSwActive(Boolean(reg?.active));
          if ('PushManager' in window && reg?.pushManager) {
            const sub = await reg.pushManager.getSubscription().catch(() => null);
            endpoint = sub?.endpoint ? encodeURIComponent(sub.endpoint) : '';
          }
        }
        const res = await apiFetch<PushDiagnosticsResponse>(
          `/api/push/diagnostics${endpoint ? `?endpoint=${endpoint}` : ''}`
        ).catch(() => null);
        if (res) setPushDiag(res);
      }

      const nativeBat = await getNativeBatteryStatus().catch(() => null);
      if (nativeBat) {
        setBatteryInfo({
          level: nativeBat.level,
          charging: nativeBat.isCharging,
        });
      } else {
        const navAny = navigator as any;
        if (typeof navAny?.getBattery === 'function') {
          const bat = await navAny.getBattery().catch(() => null);
          if (bat) {
            setBatteryInfo({
              level: Math.round(Number(bat.level || 0) * 100),
              charging: Boolean(bat.charging),
            });
          }
        }
      }
    } finally {
      setDiagLoading(false);
    }
  }, [nativeApp]);

  useEffect(() => {
    if (!open) return;
    refreshDiagnostics().catch(() => {});
  }, [open, refreshDiagnostics]);

  useEffect(() => {
    if (pushCountdown === null || pushCountdown <= 0) return;
    const t = setInterval(() => {
      const target = pushTargetAtRef.current;
      if (!target) return;
      const rem = Math.ceil((target - Date.now()) / 1000);
      if (rem <= 0) {
        pushTargetAtRef.current = null;
        setPushCountdown(0);
        if (!nativeApp) {
          unlockAudioContext();
          playNewRideAlert(true);
        }
        setTestMsg('✅ Contagem concluída! Alerta de alta prioridade disparado no dispositivo.');
      } else {
        setPushCountdown(rem);
      }
    }, 250);
    return () => clearInterval(t);
  }, [pushCountdown, nativeApp]);

  if (!open) return null;

  const isClient = userRole === 'client';

  function stopRepeatTest() {
    if (repeatTestTimerRef.current) {
      clearInterval(repeatTestTimerRef.current);
      repeatTestTimerRef.current = null;
    }
    setRepeatTestCount(0);
    stopAllAlertSounds();
    setTestMsg('⏹ Teste de repetição encerrado (simulando visualização/aceite).');
  }

  function handleStartControlledRepeatTest() {
    setTestErr('');
    if (repeatTestTimerRef.current) {
      stopRepeatTest();
      return;
    }
    unlockAudioContext();
    const limit = alertCfg.maxRepeats;
    let fired = 1;
    setRepeatTestCount(1);
    setTestMsg(`🔁 Repetição 1/${limit} iniciada (intervalo ${alertCfg.repeatIntervalSec}s)...`);
    playNewRideAlert(true);

    if (limit <= 1) {
      setTimeout(() => {
        setRepeatTestCount(0);
        setTestMsg(`✅ Limite de 1 repetição atingido e parado automaticamente.`);
      }, 2600);
      return;
    }

    repeatTestTimerRef.current = setInterval(() => {
      fired += 1;
      if (fired > limit) {
        if (repeatTestTimerRef.current) {
          clearInterval(repeatTestTimerRef.current);
          repeatTestTimerRef.current = null;
        }
        setRepeatTestCount(0);
        setTestMsg(`✅ Limite configurado de ${limit} repetições atingido e encerrado automaticamente.`);
        return;
      }
      setRepeatTestCount(fired);
      setTestMsg(`🔁 Repetição ${fired}/${limit} disparada...`);
      playNewRideAlert(true);
    }, alertCfg.repeatIntervalSec * 1000);
  }

  async function handleStartDelayedPushTest() {
    setTestErr('');
    setTestMsg('');
    if (pushCountdown !== null && pushCountdown > 0) {
      pushTargetAtRef.current = null;
      setPushCountdown(null);
      setTestMsg('Contagem cancelada.');
      return;
    }

    unlockAudioContext();
    if (nativeApp) {
      const nativeRes = await requestAndSyncNativePush();
      if (!nativeRes.granted) {
        setTestErr('Notificações desativadas no celular. Toque em "Abrir Configuração de Permissões" e libere primeiro.');
        return;
      }
      try {
        await triggerNativeDelayedTest({
          title: isClient ? '🔔 Super Express — Teste (10s)' : '🔔 Nova Corrida — Super Express!',
          body: isClient
            ? 'Teste nativo com tela apagada/minimizado.'
            : 'Super Express! Nova corrida! Teste com tela desligada.',
          isSiren: false,
          delaySeconds: 10,
          volume: alertCfg.volume,
          alertType: alertCfg.alertType,
          vibrationEnabled: alertCfg.vibrationEnabled,
          maxRepeats: 1,
          repeatIntervalSec: alertCfg.repeatIntervalSec,
        });
        if (nativeRes.fcmConfigured) {
          apiFetch('/api/push/test', {
            method: 'POST',
            body: JSON.stringify({ delay_seconds: 10, nativeOnly: true }),
          }).catch(() => {});
        }
        pushTargetAtRef.current = Date.now() + 10000;
        setPushCountdown(10);
        setTestMsg(
          nativeRes.platform === 'ios'
            ? '⏳ Teste nativo agendado para 10s no iPhone! Bloqueie a tela ou minimize agora.'
            : '⏳ Alerta nativo agendado para 10s! Minimize o app, abra outro app, bloqueie ou apague a tela agora.'
        );
      } catch (e: any) {
        setTestErr(e?.message || 'Erro ao agendar teste nativo.');
      }
      return;
    }

    const sub = await ensureWebPushSubscribedDetailed();
    if (!sub.ok) {
      setTestErr(
        'Notificações Push ainda não sincronizadas neste navegador. Toque em "Gerenciar Permissões" e libere as notificações primeiro.'
      );
      return;
    }
    try {
      const res = await apiFetch<{ ok?: boolean; error?: string }>('/api/push/test', {
        method: 'POST',
        body: JSON.stringify({ delay_seconds: 10 }),
      });
      if (!res?.ok) {
        throw new Error(res?.error || 'Falha ao agendar push.');
      }
      pushTargetAtRef.current = Date.now() + 10000;
      setPushCountdown(10);
      setTestMsg(
        '⏳ Push agendado para 10s! Minimize o app, abra outro aplicativo, bloqueie ou apague a tela agora.'
      );
    } catch (e: any) {
      setTestErr(e?.message || 'Erro ao agendar Push de teste.');
    }
  }

  async function handleUploadContinuousFile(file: File) {
    setUploadingTrack(true);
    setTrackMsg('');
    setTrackErr('');
    try {
      const { name } = await uploadContinuousAudioFile(file);
      setTrackMsg(`🎵 Faixa "${name}" carregada para reprodução contínua!`);
    } catch (err: any) {
      setTrackErr(err?.message || 'Erro ao carregar arquivo MP3.');
    } finally {
      setUploadingTrack(false);
    }
  }

  function toggleScenarioCheck(id: string) {
    setCheckedScenarios((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem(SCENARIO_CHECKS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }

  const alertTypes: Array<{ id: AlertTypeSetting; title: string; desc: string }> = [
    {
      id: 'standard',
      title: 'Padrão (Toque / MP3 + Voz)',
      desc: 'Usa o toque padrão ou MP3 escolhido; corridas Full/Agendadas tocam Sirene.',
    },
    {
      id: 'siren_all',
      title: 'Sirene Máxima + Voz em Todas',
      desc: 'Toca sirene alta em qualquer nova corrida.',
    },
    {
      id: 'chime',
      title: 'Toque Discreto + Voz',
      desc: 'Som curto e limpo antes da fala "Super Express".',
    },
    {
      id: 'tone_only',
      title: 'Somente Toque (Sem Voz)',
      desc: 'Dispara apenas o toque ou sirene, sem síntese de voz.',
    },
    {
      id: 'vibration_only',
      title: 'Somente Vibração',
      desc: 'Silencia o áudio e mantém apenas vibração forte.',
    },
  ];

  const continuousSources: Array<{ id: ContinuousSourceType; label: string; desc: string }> = [
    {
      id: 'ambient',
      label: 'Áudio Ambiente Contínuo',
      desc: 'Harmonia suave contínua (funciona offline sem interrupções)',
    },
    {
      id: 'pulse',
      label: 'Sinal Operacional Contínuo',
      desc: 'Pulso sonoro discreto a cada 4s indicando canal ativo',
    },
    {
      id: 'custom',
      label: contState.customTrackName ? `MP3: ${contState.customTrackName}` : 'MP3 / Áudio do Celular',
      desc: 'Qualquer arquivo MP3/WAV selecionado do celular em loop contínuo',
    },
  ];

  const checkedCount = SCENARIO_LIST.filter((s) => checkedScenarios[s.id]).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2 sm:p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3 shrink-0 bg-zinc-50 dark:bg-zinc-950">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-purple-700 text-white shrink-0">
              <Headphones className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display font-extrabold text-sm sm:text-base truncate">
                Central de Áudio em Segundo Plano
              </h2>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                Alertas Automáticos + Reprodução Contínua + Testes Reais
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar central de áudio"
            className="p-1.5 rounded-lg hover:bg-zinc-200 dark:hover:bg-zinc-800 text-zinc-500 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 sm:px-5 pt-2.5 border-b border-zinc-200 dark:border-zinc-800 flex gap-1.5 overflow-x-auto shrink-0">
          <button
            type="button"
            onClick={() => setTab('alerts')}
            className={`px-3 py-2 text-xs font-bold rounded-t-lg border-b-2 transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              tab === 'alerts'
                ? 'border-orange-600 text-orange-600 dark:text-orange-400 bg-orange-50/60 dark:bg-orange-950/20'
                : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            1. Alertas Automáticos
          </button>
          <button
            type="button"
            onClick={() => setTab('continuous')}
            className={`px-3 py-2 text-xs font-bold rounded-t-lg border-b-2 transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              tab === 'continuous'
                ? 'border-emerald-600 text-emerald-600 dark:text-emerald-400 bg-emerald-50/60 dark:bg-emerald-950/20'
                : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            <span>2. Áudio Contínuo</span>
            {contState.status === 'playing' && (
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('tests')}
            className={`px-3 py-2 text-xs font-bold rounded-t-lg border-b-2 transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              tab === 'tests'
                ? 'border-purple-600 text-purple-600 dark:text-purple-400 bg-purple-50/60 dark:bg-purple-950/20'
                : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            3. Testes & Android/iOS ({checkedCount}/8)
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 sm:p-5 space-y-4 flex-1 min-h-0 overflow-y-auto overscroll-contain">
          {/* TAB 1: SYSTEM 1 — AUTOMATIC SOUND ALERTS */}
          {tab === 'alerts' && (
            <div className="space-y-4">
              {/* Master Mute & Live Active Repeat Alert */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs sm:text-sm font-bold">
                    Alertas Sonoros Automáticos
                  </div>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {soundEnabled
                      ? 'Ativos — disparam automaticamente quando chegar corrida, evento ou mensagem.'
                      : 'Silenciados pelo usuário.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onToggleSound}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors ${
                    soundEnabled
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-red-600 hover:bg-red-700 text-white'
                  }`}
                >
                  {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                  {soundEnabled ? 'Som Ativado' : 'Som Desligado'}
                </button>
              </div>

              {activeRepeatOrderId && (
                <div className="rounded-xl border border-orange-400 bg-orange-50 dark:bg-orange-950/40 p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-orange-950 dark:text-orange-100">
                    🔔 Repetição ativa (Corrida #{activeRepeatOrderId} · Alerta {activeRepeatCount}/
                    {alertCfg.maxRepeats})
                  </div>
                  {onAcknowledgeActiveAlert && (
                    <button
                      type="button"
                      onClick={onAcknowledgeActiveAlert}
                      className="px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                    >
                      Visualizar e Parar Repetição
                    </button>
                  )}
                </div>
              )}

              {/* Volume Control */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span>Volume dos Alertas e Voz</span>
                  <span className="font-mono text-orange-600 dark:text-orange-400">
                    {Math.round(alertCfg.volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(alertCfg.volume * 100)}
                  onChange={(e) =>
                    setAlertCfg(updateAlertAudioConfig({ volume: Number(e.target.value) / 100 }))
                  }
                  className="w-full accent-orange-600 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-zinc-400">
                  <span>0% (Mudo)</span>
                  <span>50%</span>
                  <span>100% (Máximo)</span>
                </div>
              </div>

              {/* Alert Type Selection */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2">
                <div className="text-xs font-bold">Tipo de Alerta</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {alertTypes.map((t) => {
                    const selected = alertCfg.alertType === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setAlertCfg(updateAlertAudioConfig({ alertType: t.id }))}
                        className={`text-left p-2.5 rounded-lg border transition-colors ${
                          selected
                            ? 'border-orange-600 bg-orange-50 dark:bg-orange-950/30 ring-1 ring-orange-500'
                            : 'border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
                        }`}
                      >
                        <div className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                          {t.title}
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                          {t.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Vibration & Repeat Limits */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-1.5">
                  <div className="text-xs font-bold">Vibração no Celular</div>
                  <button
                    type="button"
                    onClick={() =>
                      setAlertCfg(
                        updateAlertAudioConfig({ vibrationEnabled: !alertCfg.vibrationEnabled })
                      )
                    }
                    className={`w-full py-2 px-3 rounded-lg text-xs font-bold transition-colors ${
                      alertCfg.vibrationEnabled
                        ? 'bg-emerald-600 text-white'
                        : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300'
                    }`}
                  >
                    {alertCfg.vibrationEnabled ? '📳 Vibração Ativada' : '🔕 Vibração Desativada'}
                  </button>
                </div>

                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-1.5">
                  <label className="block text-xs font-bold">Limite de Repetições</label>
                  <SearchableSelect
                    value={String(alertCfg.maxRepeats)}
                    onChange={(val) =>
                      setAlertCfg(updateAlertAudioConfig({ maxRepeats: Number(val) }))
                    }
                    compact
                    allowClear={false}
                    placeholder="Buscar limite..."
                    options={[
                      { value: '1', label: '1x (Tocar só uma vez)' },
                      { value: '3', label: 'Até 3 repetições' },
                      { value: '5', label: 'Até 5 repetições' },
                      { value: '8', label: 'Até 8 repetições (Padrão)' },
                      { value: '15', label: 'Até 15 repetições' },
                      { value: '30', label: 'Até 30 repetições (Máx.)' },
                    ]}
                  />
                </div>

                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-1.5">
                  <label className="block text-xs font-bold">Intervalo entre Repetições</label>
                  <SearchableSelect
                    value={String(alertCfg.repeatIntervalSec)}
                    onChange={(val) =>
                      setAlertCfg(
                        updateAlertAudioConfig({ repeatIntervalSec: Number(val) })
                      )
                    }
                    compact
                    allowClear={false}
                    placeholder="Buscar intervalo..."
                    options={[
                      { value: '4', label: 'A cada 4 segundos' },
                      { value: '6', label: 'A cada 6 segundos (Padrão)' },
                      { value: '10', label: 'A cada 10 segundos' },
                      { value: '15', label: 'A cada 15 segundos' },
                    ]}
                  />
                </div>
              </div>

              {/* Quick Alert Sounds Test */}
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    unlockAudioContext();
                    if (isClient) {
                      playNoticeChime(true);
                    } else {
                      playNewRideAlert(true);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  {isClient ? 'Testar Aviso com Volume Atual' : 'Testar Alerta Atual'}
                </button>
                {!isClient && (
                  <button
                    type="button"
                    onClick={() => {
                      unlockAudioContext();
                      playPrioritySirenAlert(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold"
                  >
                    <Siren className="w-3.5 h-3.5" />
                    Testar Sirene Full
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => stopAllAlertSounds()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
                >
                  <Square className="w-3.5 h-3.5" />
                  Silenciar Agora
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: SYSTEM 2 — CONTINUOUS BACKGROUND AUDIO PLAYBACK */}
          {tab === 'continuous' && (
            <div className="space-y-4">
              {/* Live Playback Status Banner */}
              <div
                className={`rounded-xl border p-4 space-y-3 ${
                  contState.status === 'playing'
                    ? 'border-emerald-400 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/25'
                    : contState.status === 'paused'
                    ? 'border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/25'
                    : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <Radio
                      className={`w-5 h-5 shrink-0 ${
                        contState.status === 'playing'
                          ? 'text-emerald-600 animate-pulse'
                          : contState.status === 'paused'
                          ? 'text-amber-600'
                          : 'text-zinc-400'
                      }`}
                    />
                    <div>
                      <div className="text-xs sm:text-sm font-extrabold">
                        {contState.status === 'playing'
                          ? '▶ Reprodução Contínua ATIVA'
                          : contState.status === 'paused'
                          ? '⏸ Reprodução Pausada'
                          : '⏹ Reprodução Parada'}
                      </div>
                      <div className="text-[11px] text-zinc-600 dark:text-zinc-400 flex flex-wrap gap-x-2">
                        <span>
                          Tempo ativo:{' '}
                          <strong className="font-mono">{formatClock(contState.totalElapsedSec)}</strong>
                        </span>
                        <span>·</span>
                        <span>
                          MediaSession:{' '}
                          <strong>
                            {contState.mediaSessionActive ? 'Ativo na tela de bloqueio' : 'Inativo'}
                          </strong>
                        </span>
                        <span>·</span>
                        <span>
                          Foco de Áudio:{' '}
                          <strong>
                            {contState.audioFocusStatus === 'ducked_for_alert'
                              ? 'Atenuado p/ Alerta'
                              : contState.audioFocusStatus === 'interrupted_external'
                              ? 'Interrompido por outro app/chamada'
                              : contState.audioFocusStatus === 'active'
                              ? 'Ativo'
                              : 'Livre'}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Main Transport Controls: Start / Pause / Stop */}
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      startContinuousAudio().catch(() => {});
                    }}
                    disabled={contState.status === 'playing'}
                    className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 shadow-sm"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    {contState.status === 'paused' ? 'Retomar' : 'Iniciar'}
                  </button>

                  <button
                    type="button"
                    onClick={() => pauseContinuousAudio()}
                    disabled={contState.status !== 'playing'}
                    className="py-2.5 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 shadow-sm"
                  >
                    <Pause className="w-4 h-4" />
                    Pausar
                  </button>

                  <button
                    type="button"
                    onClick={() => stopContinuousAudio()}
                    disabled={contState.status === 'stopped'}
                    className="py-2.5 px-3 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 shadow-sm"
                  >
                    <Square className="w-4 h-4 fill-current" />
                    Parar
                  </button>
                </div>

                {contState.lastError && (
                  <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/50 px-3 py-2 text-xs text-red-800 dark:text-red-200">
                    {contState.lastError}
                  </div>
                )}
              </div>

              {/* Continuous Audio Volume */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span>Volume da Reprodução Contínua</span>
                  <span className="font-mono text-emerald-600 dark:text-emerald-400">
                    {Math.round(contState.volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(contState.volume * 100)}
                  onChange={(e) => setContinuousAudioVolume(Number(e.target.value) / 100)}
                  className="w-full accent-emerald-600 cursor-pointer"
                />
              </div>

              {/* Continuous Audio Source Selector */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2.5">
                <div className="text-xs font-bold">Fonte do Áudio Contínuo</div>
                <div className="grid grid-cols-1 gap-2">
                  {continuousSources.map((src) => {
                    const selected = contState.sourceType === src.id;
                    const customUnavailable = src.id === 'custom' && !contState.customTrackName;
                    return (
                      <button
                        key={src.id}
                        type="button"
                        disabled={customUnavailable}
                        onClick={() => {
                          setContinuousAudioSource(src.id).catch(() => {});
                        }}
                        className={`text-left p-2.5 rounded-lg border transition-colors disabled:opacity-60 ${
                          selected
                            ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/30 ring-1 ring-emerald-500'
                            : 'border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
                        }`}
                      >
                        <div className="text-xs font-bold">{src.label}</div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          {customUnavailable
                            ? 'Selecione ou cole um arquivo MP3/WAV abaixo para usar esta opção.'
                            : src.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Upload / Paste Custom Continuous MP3 */}
                <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-purple-900 dark:text-purple-200">
                      Carregar Áudio Contínuo Personalizado (MP3/WAV/OGG)
                    </span>
                    {contState.customTrackName && (
                      <button
                        type="button"
                        onClick={() => clearContinuousAudioFile().catch(() => {})}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600 hover:underline"
                      >
                        <Trash2 className="w-3 h-3" />
                        Remover faixa
                      </button>
                    )}
                  </div>
                  <AudioFilePicker
                    compact
                    disabled={uploadingTrack}
                    buttonLabel="Escolher MP3 para Áudio Contínuo"
                    onFileSelected={handleUploadContinuousFile}
                    onFeedbackError={(msg) => {
                      setTrackMsg('');
                      setTrackErr(msg);
                    }}
                  />
                  {trackMsg && (
                    <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                      {trackMsg}
                    </div>
                  )}
                  {trackErr && (
                    <div className="text-xs font-semibold text-red-600 dark:text-red-400">
                      {trackErr}
                    </div>
                  )}
                </div>
              </div>

              {/* Audio Focus Ducking Live Test */}
              <div className="rounded-xl border border-purple-200 dark:border-purple-800 bg-purple-50/70 dark:bg-purple-950/30 p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-purple-950 dark:text-purple-100">
                    Gerenciamento de Foco de Áudio (Ducking Automático)
                  </div>
                  <p className="text-[11px] text-zinc-600 dark:text-zinc-300 mt-0.5">
                    Quando chega uma corrida ou alerta, o áudio contínuo reduz automaticamente o volume e volta ao normal quando a fala termina.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    unlockAudioContext();
                    if (contState.status !== 'playing') {
                      await startContinuousAudio();
                    }
                    setTimeout(() => {
                      if (isClient) {
                        playNoticeChime(true);
                      } else {
                        playNewRideAlert(true);
                      }
                    }, 900);
                  }}
                  className="px-3 py-2 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold shrink-0"
                >
                  Testar Alerta sobre Áudio Contínuo
                </button>
              </div>
            </div>
          )}

          {/* TAB 3: DIAGNOSTICS, REAL SCENARIO TESTS & ANDROID COMPATIBILITY */}
          {tab === 'tests' && (
            <div className="space-y-4">
              {/* Live Technical Status Grid */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold">Diagnóstico Real do Sistema</span>
                  <button
                    type="button"
                    onClick={() => refreshDiagnostics()}
                    disabled={diagLoading}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-zinc-700 text-[11px] font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <RefreshCw className={`w-3 h-3 ${diagLoading ? 'animate-spin' : ''}`} />
                    Atualizar
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2">
                    <div className="text-zinc-500">Notificações</div>
                    <div className="font-bold mt-0.5">
                      {notifPerm === 'granted' ? '✅ Permitido' : notifPerm === 'denied' ? '❌ Bloqueado' : '⚠️ Pendente'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2">
                    <div className="text-zinc-500">{nativeApp ? 'Motor Nativo' : 'Service Worker'}</div>
                    <div className="font-bold mt-0.5">
                      {nativeApp
                        ? nativeInfo?.platform === 'ios'
                          ? '✅ Swift / AVAudioSession'
                          : '✅ Kotlin / Media3'
                        : swActive
                        ? '✅ Ativo'
                        : '⚠️ Inativo'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2">
                    <div className="text-zinc-500">Push Alta Prioridade (FCM)</div>
                    <div className="font-bold mt-0.5">
                      {pushDiag?.fcmConfigured === false
                        ? '⚠️ Servidor FCM pendente'
                        : pushDiag?.fcmProjectMismatch
                        ? '❌ Projeto FCM divergente'
                        : pushDiag?.currentDeviceRegistered || pushDiag?.nativeDeviceRegistered
                        ? `✅ Ativo (${pushDiag.activeSubscriptions})`
                        : '⚠️ Não sincronizado'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2">
                    <div className="text-zinc-500">Conexão / Tempo Real</div>
                    <div className="font-bold mt-0.5 flex items-center gap-1">
                      {isOnline ? (
                        <>
                          <Wifi className="w-3 h-3 text-emerald-600" />
                          <span>
                            Online ({realtimeConnected.sse || realtimeConnected.ws ? 'SSE/WS OK' : 'Sincronizando'})
                          </span>
                        </>
                      ) : (
                        <>
                          <WifiOff className="w-3 h-3 text-red-600" />
                          <span className="text-red-600">Offline</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2">
                    <div className="text-zinc-500">Áudio Contínuo</div>
                    <div className="font-bold mt-0.5">
                      {contState.status === 'playing' ? '▶ Tocando' : contState.status === 'paused' ? '⏸ Pausado' : '⏹ Parado'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2">
                    <div className="text-zinc-500">Bateria</div>
                    <div className="font-bold mt-0.5 flex items-center gap-1">
                      <BatteryCharging className="w-3 h-3 text-orange-500" />
                      <span>
                        {batteryInfo
                          ? `${batteryInfo.level}%${batteryInfo.charging ? ' (Carregando)' : ''}`
                          : 'Não informado pelo navegador'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* FCM Backend Config & Project Audit Banner */}
                {pushDiag && (!pushDiag.fcmConfigured || pushDiag.fcmProjectMismatch || pushDiag.fcmLastError) && (
                  <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/50 p-3 text-[11px] space-y-1 text-red-950 dark:text-red-100">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                      <span>Atenção no Servidor FCM HTTP v1 (Push Android em 2º Plano)</span>
                    </div>
                    {!pushDiag.fcmConfigured && (
                      <p>
                        • Credencial <strong>FCM_SERVICE_ACCOUNT_JSON</strong> ainda não configurada no servidor
                        {pushDiag.androidProjectId ? ` (projeto do APK Android: ${pushDiag.androidProjectId})` : ''}.
                      </p>
                    )}
                    {pushDiag.fcmProjectMismatch && (
                      <p>
                        • Projeto divergente: servidor usa <strong>{pushDiag.fcmProjectId || 'desconhecido'}</strong>, mas o app Android usa <strong>{pushDiag.androidProjectId || 'desconhecido'}</strong>.
                      </p>
                    )}
                    {pushDiag.fcmLastError && (
                      <p>
                        • Último retorno FCM: <strong>{pushDiag.fcmLastError}</strong>
                      </p>
                    )}
                  </div>
                )}

                {nativeApp && nativeInfo?.platform === 'android' && (
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3 text-[11px] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-bold text-zinc-900 dark:text-zinc-100">
                        Diagnóstico Completo Android (SDK {nativeInfo.sdkInt} · {nativeInfo.rawManufacturer} {nativeInfo.model})
                      </div>
                      <span className="text-[10px] font-semibold text-zinc-500">
                        FCM App: {nativeInfo.fcmConfigured ? '✅ OK' : '⚠️ Sem token'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {/* 1. POST_NOTIFICATIONS */}
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold">1. Notificações (Android 13+)</div>
                          <div className="text-zinc-500">
                            {nativeInfo.postNotificationsGranted ?? nativeInfo.notificationsEnabled
                              ? '✅ Habilitada'
                              : '❌ Precisa autorizar'}
                          </div>
                        </div>
                        {!(nativeInfo.postNotificationsGranted ?? nativeInfo.notificationsEnabled) && (
                          <button
                            type="button"
                            onClick={async () => {
                              await openNativeNotificationSettings();
                              await refreshDiagnostics();
                            }}
                            className="px-2 py-1 rounded bg-orange-600 text-white font-bold shrink-0"
                          >
                            Autorizar
                          </button>
                        )}
                      </div>

                      {/* 2. NotificationChannel Urgente */}
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold">2. Canal de Corridas (IMPORTANCE_HIGH)</div>
                          <div className="text-zinc-500">
                            {nativeInfo.urgentChannelSoundOk !== false && nativeInfo.urgentChannelVibrationOk !== false
                              ? `✅ Som + Vibração ativos (Imp ${nativeInfo.urgentChannelImportance ?? 4})`
                              : '⚠️ Som/Importância reduzida no canal'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await openNativeUrgentChannelSettings();
                            await refreshDiagnostics();
                          }}
                          className="px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 font-bold shrink-0 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          Canal
                        </button>
                      </div>

                      {/* 3. Vibração, Ringer & Volumes */}
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-2.5 space-y-0.5">
                        <div className="font-bold">3. Vibração, Campainha & Volumes</div>
                        <div className="text-zinc-500">
                          Vibração: <strong>{nativeInfo.vibratePermissionGranted !== false ? '✅ Liberada' : '❌ Negada'}</strong> · Modo:{' '}
                          <strong>
                            {nativeInfo.ringerMode === 'silent'
                              ? '🔇 Silencioso'
                              : nativeInfo.ringerMode === 'vibrate'
                              ? '📳 Só Vibração'
                              : '🔊 Normal'}
                          </strong>
                        </div>
                        <div className="text-zinc-500">
                          Alarme: <strong>{nativeInfo.alarmVolumePct ?? 0}%</strong> · Mídia:{' '}
                          <strong>{nativeInfo.musicVolumePct ?? 0}%</strong> · Toque:{' '}
                          <strong>{nativeInfo.ringVolumePct ?? 0}%</strong>
                        </div>
                      </div>

                      {/* 4. Bateria & Segundo Plano */}
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold">4. Bateria & 2º Plano</div>
                          <div className="text-zinc-500">
                            {nativeInfo.ignoringBatteryOptimizations && !nativeInfo.backgroundRestricted
                              ? '✅ Irrestrita e sem bloqueio em 2º plano'
                              : nativeInfo.backgroundRestricted
                              ? '❌ App restringido em 2º plano'
                              : '⚠️ Otimização de bateria ativa'}
                          </div>
                        </div>
                        {(!nativeInfo.ignoringBatteryOptimizations || nativeInfo.backgroundRestricted) && (
                          <button
                            type="button"
                            onClick={async () => {
                              await openNativeBatteryOptimization();
                              await refreshDiagnostics();
                            }}
                            className="px-2 py-1 rounded bg-orange-600 text-white font-bold shrink-0"
                          >
                            Liberar
                          </button>
                        )}
                      </div>

                      {/* 5. Tela Bloqueada & Alarmes Exatos */}
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold">5. Tela Bloqueada & Despertar</div>
                          <div className="text-zinc-500">
                            Full-Screen: <strong>{nativeInfo.fullScreenIntentAllowed !== false ? '✅ OK' : '⚠️ Pendente'}</strong> · Exato:{' '}
                            <strong>{nativeInfo.exactAlarmsAllowed !== false ? '✅ OK' : '⚠️ Pendente'}</strong>
                          </div>
                        </div>
                        <div className="flex gap-1 shrink-0">
                          {nativeInfo.fullScreenIntentAllowed === false && (
                            <button
                              type="button"
                              onClick={async () => {
                                await openFullScreenIntentSettings();
                                await refreshDiagnostics();
                              }}
                              className="px-2 py-1 rounded bg-amber-600 text-white font-bold"
                            >
                              Tela
                            </button>
                          )}
                          {nativeInfo.exactAlarmsAllowed === false && (
                            <button
                              type="button"
                              onClick={async () => {
                                await openNativeExactAlarmSettings();
                                await refreshDiagnostics();
                              }}
                              className="px-2 py-1 rounded bg-orange-600 text-white font-bold"
                            >
                              Alarme
                            </button>
                          )}
                        </div>
                      </div>

                      {/* 6. Sobreposição & Registro FCM */}
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold">6. Sobreposição & Token FCM</div>
                          <div className="text-zinc-500 truncate">
                            Overlay: <strong>{nativeInfo.overlayAllowed !== false ? '✅ OK' : '⚠️ Pendente'}</strong> · Token:{' '}
                            <strong>{nativeInfo.fcmToken ? '✅ Presente' : '❌ Ausente'}</strong>
                          </div>
                        </div>
                        {nativeInfo.overlayAllowed === false && (
                          <button
                            type="button"
                            onClick={async () => {
                              await openOverlayPermissionSettings();
                              await refreshDiagnostics();
                            }}
                            className="px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 font-bold shrink-0"
                          >
                            Overlay
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-zinc-600 dark:text-zinc-400">
                      <span>
                        Standby 2º Plano: <strong>{nativeInfo.standbyActive ? '✅ Ativo' : '⚠️ Inativo'}</strong>
                      </span>
                      <span>
                        Último som: <strong>{nativeInfo.lastAlertSource || 'nenhum'}</strong>
                      </span>
                      <span>
                        Voz TTS: <strong>{nativeInfo.lastTtsStatus || 'uninitialized'}</strong>
                      </span>
                      {nativeInfo.customAlertSaved && (
                        <span>
                          MP3 Nativo: <strong>✅ {nativeInfo.customAlertRingtoneName || 'salvo'}</strong>
                        </span>
                      )}
                    </div>
                    {nativeInfo.lastAlertError && (
                      <div className="text-red-600 dark:text-red-400 font-semibold">
                        Último erro nativo: {nativeInfo.lastAlertError}
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={onOpenPermissions}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-800 hover:bg-zinc-800 text-white text-xs font-bold"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  Abrir Configuração de Permissões
                </button>
              </div>

              {/* Separate Real Tests for System 1 & System 2 */}
              <div className="rounded-xl border border-purple-200 dark:border-purple-800 bg-purple-50/70 dark:bg-purple-950/30 p-3.5 space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-bold text-purple-950 dark:text-purple-100">
                  <Smartphone className="w-4 h-4 text-orange-600 shrink-0" />
                  <span>Executar Testes Separados (Sistema 1 e Sistema 2)</span>
                </div>

                {testMsg && (
                  <div className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-3 py-2 text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                    {testMsg}
                  </div>
                )}

                {testErr && (
                  <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-3 py-2 text-xs font-semibold text-red-900 dark:text-red-200 flex items-start gap-2">
                    <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <span>{testErr}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTestErr('');
                      unlockAudioContext();
                      if (isClient) {
                        playNoticeChime(true);
                      } else {
                        playNewRideAlert(true);
                      }
                      setTestMsg('✅ Teste Sistema 1 (App Aberto) executado com volume e tipo atuais.');
                    }}
                    className="px-3 py-2 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold text-left"
                  >
                    1A. Testar Alerta Agora (App Aberto)
                  </button>

                  <button
                    type="button"
                    onClick={handleStartDelayedPushTest}
                    className={`px-3 py-2 rounded-lg text-white text-xs font-bold text-left ${
                      pushCountdown && pushCountdown > 0
                        ? 'bg-red-600 hover:bg-red-700 animate-pulse'
                        : 'bg-orange-600 hover:bg-orange-700'
                    }`}
                  >
                    {pushCountdown && pushCountdown > 0
                      ? `⏳ Bloqueie/Minimize! Push em ${pushCountdown}s...`
                      : '1B. Testar Push 10s (Tela Apagada / Outro App / Fechado)'}
                  </button>

                  <button
                    type="button"
                    onClick={handleStartControlledRepeatTest}
                    className={`px-3 py-2 rounded-lg text-white text-xs font-bold text-left ${
                      repeatTestCount > 0
                        ? 'bg-red-600 hover:bg-red-700'
                        : 'bg-blue-600 hover:bg-blue-700'
                    }`}
                  >
                    {repeatTestCount > 0
                      ? `⏹ Parar Repetição (${repeatTestCount}/${alertCfg.maxRepeats}) — Clique p/ Visualizar`
                      : `1C. Testar Repetição (Máx ${alertCfg.maxRepeats}x até Visualizar)`}
                  </button>

                  <button
                    type="button"
                    onClick={async () => {
                      setTestErr('');
                      const ok = await startContinuousAudio();
                      if (ok) {
                        setTestMsg(
                          '▶ Teste Sistema 2 iniciado! Minimize o app, abra outro aplicativo ou bloqueie a tela e confira que o áudio continua tocando.'
                        );
                      }
                    }}
                    className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold text-left"
                  >
                    2. Iniciar Áudio Contínuo (Minimizado / Tela Bloqueada)
                  </button>
                </div>
              </div>

              {/* 8 Real-Device Scenarios Verification Checklist */}
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold">
                    Checklist dos 8 Cenários Obrigatórios no Aparelho Real
                  </span>
                  <span className="text-[11px] font-bold text-emerald-600">
                    {checkedCount}/8 verificados
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {SCENARIO_LIST.map((sc) => {
                    const done = Boolean(checkedScenarios[sc.id]);
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        onClick={() => toggleScenarioCheck(sc.id)}
                        className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left text-xs transition-colors ${
                          done
                            ? 'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-950 dark:text-emerald-100'
                            : 'border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 font-medium truncate">
                          <CheckCircle2
                            className={`w-3.5 h-3.5 shrink-0 ${
                              done ? 'text-emerald-600' : 'text-zinc-300 dark:text-zinc-600'
                            }`}
                          />
                          <span className="truncate">{sc.label}</span>
                        </span>
                        <span className="text-[10px] font-semibold text-zinc-500 shrink-0">
                          {sc.target}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Platform-specific Battery & iOS Limitations Card */}
              {nativeApp && nativeInfo?.platform === 'android' ? (() => {
                const guide = getManufacturerGuide(nativeInfo.manufacturer);
                return (
                  <div className={`rounded-xl border p-3.5 space-y-2 text-[11px] ${guide.highlightSamsung ? 'border-amber-400 bg-amber-50/80 dark:bg-amber-950/30 text-amber-950 dark:text-amber-100' : 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/20 text-zinc-800 dark:text-zinc-100'}`}>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-bold flex items-center gap-1.5">
                        <BatteryCharging className="w-4 h-4 text-orange-600 shrink-0" />
                        {guide.title} ({nativeInfo.rawManufacturer} {nativeInfo.model})
                      </span>
                      <span className="font-bold">
                        {nativeInfo.ignoringBatteryOptimizations ? '✅ Sem restrições' : '⚠️ Otimizado'}
                      </span>
                    </div>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {guide.steps.map((s) => (
                        <li key={s}>{s}</li>
                      ))}
                    </ul>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={async () => {
                          await openNativeBatteryOptimization();
                          await refreshDiagnostics();
                        }}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
                      >
                        Liberar Bateria Irrestrita
                      </button>
                      <button
                        type="button"
                        onClick={() => openManufacturerBatterySettings().catch(() => {})}
                        className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 font-bold text-xs"
                      >
                        Abrir Ajuste {nativeInfo.rawManufacturer || 'do Aparelho'}
                      </button>
                    </div>
                  </div>
                );
              })() : nativeApp && nativeInfo?.platform === 'ios' ? (
                <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 space-y-1.5 text-[11px] text-amber-950 dark:text-amber-100">
                  <div className="flex items-center gap-1.5 font-bold">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>iPhone (iOS) — Recursos Ativos e Limitações Conhecidas da Apple</span>
                  </div>
                  <p>
                    • <strong>Áudio Contínuo (Sistema 2):</strong> funciona com a tela apagada/app minimizado via <strong>AVAudioSession (.playback)</strong> + controles na tela de bloqueio.
                  </p>
                  <p>
                    • <strong>Notificações Urgentes (Sistema 1):</strong> enviadas como <strong>Time-Sensitive (Sensível ao Tempo)</strong> com som exclusivo embutido (<code>ride_alert.wav</code> / <code>ride_siren.wav</code>).
                  </p>
                  <p>
                    • <strong>Limitações conhecidas do iOS:</strong> com o app totalmente fechado pelo usuário, a Apple limita sons de notificação a no máximo 30s, obedece à chave lateral Silencioso/Foco (salvo aprovação Apple para Critical Alerts) e não permite manter síntese de voz contínua sem o app aberto/minimizado.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/25 p-3.5 space-y-1.5 text-[11px] text-amber-950 dark:text-amber-100">
                  <div className="flex items-center gap-1.5 font-bold">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Compatibilidade Android (Todas as Marcas), iOS (iPhone) e Web/PWA</span>
                  </div>
                  <p>
                    • No <strong>App Android (APK)</strong>, o sistema utiliza <strong>Kotlin ForegroundService + Media3/ExoPlayer + FCM Data Alta Prioridade</strong> com suporte especial para Samsung, Xiaomi, Motorola, LG e demais marcas.
                  </p>
                  <p>
                    • No <strong>iPhone (iOS)</strong>, o app utiliza <strong>Swift AVAudioSession + Time-Sensitive Push + sons WAV até 30s</strong> (sujeito às políticas da Apple quando fechado).
                  </p>
                  <p>
                    • No navegador Web/PWA, utiliza <strong>HTML5 Audio + MediaSession + Web Push</strong>. Em celulares Android, configure <strong>Bateria → Sem restrições</strong>.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 flex items-center justify-between gap-2">
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Configurações salvas automaticamente neste dispositivo.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-zinc-900 dark:bg-zinc-800 hover:bg-zinc-800 text-white text-xs font-bold"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
