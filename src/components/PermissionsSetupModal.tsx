import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BatteryCharging,
  Bell,
  CheckCircle2,
  Download,
  ExternalLink,
  Lock,
  MapPin,
  RefreshCw,
  Settings,
  ShieldCheck,
  Smartphone,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../utils/api';
import {
  detectDevicePlatform,
  ensureServiceWorkerReady,
  ensureWebPushSubscribedDetailed,
  getAlertAudioConfig,
  getBackgroundKeepaliveEnabled,
  getPermissionMode,
  getSoundEnabled,
  isEmbeddedIframe,
  isStandalonePwa,
  markBackgroundConfirmed,
  markDismissedOnboardingThisSession,
  markPermissionsOnboardingCompleted,
  markSoundConfirmed,
  playNewOrderVoiceAlert,
  playNoticeChime,
  readEffectiveNotificationPermission,
  requestNotificationPermissionDetailed,
  requestScreenWakeLock,
  setBackgroundAudioKeepalive,
  setBackgroundKeepaliveEnabled,
  setPermissionMode,
  setSoundEnabled,
  showPushNotification,
  stopAllAlertSounds,
  unlockAudioContext,
  type AppPermissionMode,
  type NotificationRequestResult,
} from '../utils/audio';
import {
  getManufacturerGuide,
  getNativeDeviceInfo,
  getNativeLocationPermissionStatus,
  getStoredNativePushToken,
  isNativeApp,
  openFullScreenIntentSettings,
  openManufacturerBatterySettings,
  openNativeBatteryOptimization,
  openNativeExactAlarmSettings,
  openNativeNotificationSettings,
  openNativeUrgentChannelSettings,
  openOverlayPermissionSettings,
  requestAndSyncNativePush,
  requestNativeBackgroundLocation,
  requestNativeForegroundLocation,
  subscribeNativeLocationPermissionChanges,
  triggerNativeDelayedTest,
  type NativeDeviceInfo,
} from '../utils/nativeBridge';
import { usePWAInstall } from '../hooks/usePWAInstall';

type NotifHelpReason =
  | 'asking'
  | 'iframe'
  | 'denied'
  | 'suppressed'
  | 'ios_pwa'
  | 'in_app_webview'
  | 'dismissed'
  | 'push_sync_failed'
  | null;

interface PermissionsSetupModalProps {
  open: boolean;
  onClose: () => void;
  onSoundEnabledChange?: (enabled: boolean) => void;
  onBgKeepaliveChange?: (enabled: boolean) => void;
  onPushSyncedChange?: (synced: boolean) => void;
  onNotificationPermissionChange?: (granted: boolean) => void;
  onConfirmedFlagsChange?: () => void;
  onOnboardingComplete?: () => void;
  onOpenAudioCenter?: () => void;
  userRole?: string;
  userId?: number;
}

function ModeSegmentedGroup({
  value,
  disabled,
  onSelect,
}: {
  value: AppPermissionMode | null;
  disabled?: boolean;
  onSelect: (mode: AppPermissionMode) => void;
}) {
  return (
    <div className="grid grid-cols-3 gap-1.5 pt-1">
      <button
        type="button"
        disabled={disabled}
        onClick={() => onSelect('always')}
        className={`min-h-[44px] px-2 py-2 rounded-lg text-[11px] font-bold border transition-colors flex flex-col items-center justify-center gap-0.5 text-center leading-tight disabled:opacity-60 ${
          value === 'always'
            ? 'border-emerald-600 bg-emerald-600 text-white shadow-sm'
            : 'border-emerald-400/80 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 hover:border-emerald-500 hover:bg-emerald-100 dark:hover:bg-emerald-950/50'
        }`}
      >
        <span>Permitir sempre</span>
        <span
          className={`text-[9px] font-semibold uppercase tracking-wide ${
            value === 'always' ? 'text-emerald-100' : 'text-emerald-700 dark:text-emerald-400'
          }`}
        >
          Recomendado
        </span>
      </button>

      <button
        type="button"
        disabled={disabled}
        onClick={() => onSelect('while_using')}
        className={`min-h-[44px] px-2 py-2 rounded-lg text-[11px] font-bold border transition-colors flex flex-col items-center justify-center gap-0.5 text-center leading-tight disabled:opacity-60 ${
          value === 'while_using'
            ? 'border-blue-600 bg-blue-600 text-white shadow-sm'
            : 'border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 hover:border-blue-500 hover:bg-blue-50 dark:hover:bg-blue-950/30'
        }`}
      >
        <span>Enquanto uso o app</span>
      </button>

      <button
        type="button"
        disabled={disabled}
        onClick={() => onSelect('denied')}
        className={`min-h-[44px] px-2 py-2 rounded-lg text-[11px] font-bold border transition-colors flex flex-col items-center justify-center gap-0.5 text-center leading-tight disabled:opacity-60 ${
          value === 'denied'
            ? 'border-red-600 bg-red-600 text-white shadow-sm'
            : 'border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 hover:border-red-500 hover:bg-red-50 dark:hover:bg-red-950/30'
        }`}
      >
        <span>Não permitir</span>
      </button>
    </div>
  );
}

export default function PermissionsSetupModal({
  open,
  onClose,
  onSoundEnabledChange,
  onBgKeepaliveChange,
  onPushSyncedChange,
  onNotificationPermissionChange,
  onConfirmedFlagsChange,
  onOnboardingComplete,
  onOpenAudioCenter,
  userRole,
  userId,
}: PermissionsSetupModalProps) {
  const platform = detectDevicePlatform();
  const { canInstallNatively, promptInstall } = usePWAInstall();

  const notifSupported = typeof window !== 'undefined' && 'Notification' in window;
  const [notifPerm, setNotifPerm] = useState<NotificationPermission>(() =>
    notifSupported ? Notification.permission : 'denied'
  );
  const [notifHelpReason, setNotifHelpReason] = useState<NotifHelpReason>(() =>
    notifSupported && Notification.permission === 'denied' ? 'denied' : null
  );
  const [showManualSettingsGuide, setShowManualSettingsGuide] = useState<boolean>(() =>
    notifSupported && Notification.permission === 'denied'
  );
  const [locPermStatus, setLocPermStatus] = useState<{
    checked: boolean;
    foreground: boolean;
    background: boolean;
    webState: 'granted' | 'prompt' | 'denied' | 'unknown';
  }>({ checked: false, foreground: false, background: false, webState: 'unknown' });
  const [locActionMsg, setLocActionMsg] = useState<string>('');

  const [notifMode, setNotifMode] = useState<AppPermissionMode | null>(() => {
    const stored = getPermissionMode('notifications');
    return stored || 'always';
  });
  const [soundMode, setSoundMode] = useState<AppPermissionMode | null>(() => {
    const stored = getPermissionMode('sound');
    if (stored) return stored;
    return getSoundEnabled() ? 'always' : 'denied';
  });
  const [bgMode, setBgMode] = useState<AppPermissionMode | null>(() => {
    const stored = getPermissionMode('background');
    if (stored) return stored;
    return getBackgroundKeepaliveEnabled() ? 'always' : 'denied';
  });

  const [pushReady, setPushReady] = useState(false);
  const [pushChecked, setPushChecked] = useState(false);
  const [swActive, setSwActive] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [nativeInfo, setNativeInfo] = useState<NativeDeviceInfo | null>(null);
  const [nativeInfoChecked, setNativeInfoChecked] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [testError, setTestError] = useState('');
  const [testStatus, setTestStatus] = useState('');
  const [countdownSec, setCountdownSec] = useState<number | null>(null);

  const countdownTargetAtRef = useRef<number | null>(null);
  const countdownUsesLocalFallbackRef = useRef<boolean>(false);
  const hadUnresolvedOnOpenRef = useRef<boolean>(false);
  const autoCloseTriggeredRef = useRef<boolean>(false);
  const completionNotifiedRef = useRef<boolean>(false);

  const nativeApp = isNativeApp();
  const isAndroidNative = nativeApp && platform === 'android';
  const isClientRole = userRole === 'client';
  const isCourierRole = userRole === 'courier';
  const notifGranted = nativeApp ? notifPerm === 'granted' : notifSupported && notifPerm === 'granted';
  const standalone = nativeApp || isStandalonePwa();
  const inIframe = !nativeApp && isEmbeddedIframe();

  const notifEffectiveMode: AppPermissionMode =
    notifGranted && (!notifMode || notifMode === 'denied')
      ? 'always'
      : notifMode || 'always';

  const soundEffectiveMode: AppPermissionMode =
    soundMode || (getSoundEnabled() ? 'always' : 'denied');

  const bgEffectiveMode: AppPermissionMode =
    bgMode || (getBackgroundKeepaliveEnabled() ? 'always' : 'denied');

  const pushMissingForAlways =
    !nativeApp && notifGranted && notifEffectiveMode === 'always' && pushChecked && !pushReady;

  const notifResolved =
    notifEffectiveMode === 'while_using' ||
    notifEffectiveMode === 'denied' ||
    (notifGranted && (nativeApp || !pushChecked || pushReady));
  const soundResolved = soundEffectiveMode !== null;
  const bgResolved = bgEffectiveMode !== null;

  const locReady = isAndroidNative
    ? locPermStatus.foreground && locPermStatus.background
    : locPermStatus.foreground;
  const batteryReady = isAndroidNative
    ? Boolean(nativeInfo?.ignoringBatteryOptimizations)
    : true;

  const notifStepDone =
    (notifGranted && (nativeApp || !pushChecked || pushReady)) ||
    notifEffectiveMode === 'while_using' ||
    notifEffectiveMode === 'denied';

  const statusReadyChecked =
    locPermStatus.checked && (!isAndroidNative || nativeInfoChecked) && pushChecked;

  const allCourierStepsReady =
    notifGranted &&
    (nativeApp || !pushChecked || pushReady) &&
    (soundEffectiveMode === 'always' || soundEffectiveMode === 'while_using') &&
    bgEffectiveMode === 'always' &&
    locReady &&
    batteryReady;

  const allClientStepsReady =
    notifGranted &&
    (nativeApp || !pushChecked || pushReady) &&
    (soundEffectiveMode === 'always' || soundEffectiveMode === 'while_using') &&
    (bgEffectiveMode === 'always' || bgEffectiveMode === 'while_using') &&
    batteryReady;

  const allRequiredGranted = isCourierRole ? allCourierStepsReady : allClientStepsReady;

  const allResolved = isCourierRole
    ? notifResolved && soundResolved && bgResolved && locReady && batteryReady
    : notifResolved && soundResolved && bgResolved && batteryReady;

  const completedStepsCount = isCourierRole
    ? Number(locReady) +
      Number(notifGranted && (nativeApp || !pushChecked || pushReady)) +
      Number(bgEffectiveMode === 'always') +
      Number(batteryReady)
    : Number(notifGranted && (nativeApp || !pushChecked || pushReady)) +
      Number(soundEffectiveMode !== 'denied') +
      Number(bgEffectiveMode === 'always' || bgEffectiveMode === 'while_using') +
      (isAndroidNative ? Number(batteryReady) : 0);

  const totalStepsCount = isCourierRole ? 4 : isAndroidNative ? 4 : 3;

  const refreshStatuses = useCallback(async () => {
    const currentPerm = await readEffectiveNotificationPermission();
    setNotifPerm(currentPerm);
    onNotificationPermissionChange?.(
      nativeApp ? currentPerm === 'granted' : !notifSupported || currentPerm === 'granted'
    );

    const storedNotif = getPermissionMode('notifications');
    if (currentPerm === 'granted') {
      setNotifHelpReason(null);
      setShowManualSettingsGuide(false);
      if (!storedNotif || storedNotif === 'denied') {
        setPermissionMode('notifications', 'always');
        setNotifMode('always');
      } else {
        setNotifMode(storedNotif);
      }
    } else {
      setNotifMode(storedNotif || 'always');
      if (
        currentPerm === 'denied' &&
        (nativeApp || notifSupported) &&
        storedNotif !== 'while_using' &&
        storedNotif !== 'denied'
      ) {
        setNotifHelpReason((prev) => prev || 'denied');
        setShowManualSettingsGuide(true);
      }
    }

    const storedSound = getPermissionMode('sound');
    setSoundMode(storedSound || (getSoundEnabled() ? 'always' : 'denied'));

    const storedBg = getPermissionMode('background');
    setBgMode(storedBg || (getBackgroundKeepaliveEnabled() ? 'always' : 'denied'));

    if (nativeApp) {
      const [info, nativeLoc] = await Promise.all([
        getNativeDeviceInfo(true),
        getNativeLocationPermissionStatus(),
      ]);
      setNativeInfo(info);
      setNativeInfoChecked(true);
      if (nativeLoc) {
        setLocPermStatus({
          checked: true,
          foreground: Boolean(nativeLoc.foregroundGranted),
          background: Boolean(nativeLoc.backgroundGranted),
          webState: nativeLoc.foregroundGranted ? 'granted' : 'prompt',
        });
      } else if (info) {
        setLocPermStatus({
          checked: true,
          foreground: Boolean(info.locationForegroundGranted),
          background: Boolean(info.locationBackgroundGranted),
          webState: info.locationForegroundGranted ? 'granted' : 'prompt',
        });
      } else {
        setLocPermStatus((prev) => ({ ...prev, checked: true }));
      }
      setSwActive(true);
      const nativeToken = info?.fcmToken || getStoredNativePushToken() || '';
      const statusRes = await apiFetch<{
        activeSubscriptions: number;
        currentDeviceRegistered: boolean;
        nativeDeviceRegistered?: boolean;
        nativePushRegistered?: boolean;
      }>(`/api/push/status${nativeToken ? `?nativeToken=${encodeURIComponent(nativeToken)}` : ''}`).catch(
        () => null
      );
      const synced = Boolean(
        statusRes?.currentDeviceRegistered ||
          statusRes?.nativeDeviceRegistered ||
          statusRes?.nativePushRegistered ||
          (info?.fcmToken && (statusRes?.activeSubscriptions || 0) > 0)
      );
      setPushReady(synced || currentPerm === 'granted');
      setPushChecked(true);
      onPushSyncedChange?.(synced || currentPerm === 'granted');
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      try {
        const res = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
        const st =
          res.state === 'granted' || res.state === 'denied' || res.state === 'prompt'
            ? res.state
            : 'unknown';
        setLocPermStatus({
          checked: true,
          foreground: st === 'granted',
          background: st === 'granted',
          webState: st,
        });
      } catch {
        setLocPermStatus((prev) => ({ ...prev, checked: true }));
      }
    } else {
      setLocPermStatus((prev) => ({ ...prev, checked: true }));
    }

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg =
        (await navigator.serviceWorker.getRegistration('/').catch(() => undefined)) ||
        (await navigator.serviceWorker.getRegistration().catch(() => undefined));
      setSwActive(Boolean(reg?.active));
      const sub =
        'PushManager' in window
          ? await reg?.pushManager?.getSubscription().catch(() => null)
          : null;
      const endpoint = sub?.endpoint ? encodeURIComponent(sub.endpoint) : '';
      const statusRes = await apiFetch<{
        activeSubscriptions: number;
        currentDeviceRegistered: boolean;
      }>(`/api/push/status${endpoint ? `?endpoint=${endpoint}` : ''}`).catch(() => null);
      const synced = Boolean(sub) && Boolean(statusRes?.currentDeviceRegistered);
      setPushReady(synced);
      setPushChecked(true);
      onPushSyncedChange?.(synced);
    } else {
      setPushReady(false);
      setPushChecked(true);
      onPushSyncedChange?.(false);
    }
  }, [nativeApp, notifSupported, onNotificationPermissionChange, onPushSyncedChange]);

  // Reset modal flags when opened and sync real statuses
  useEffect(() => {
    if (!open) {
      autoCloseTriggeredRef.current = false;
      completionNotifiedRef.current = false;
      countdownTargetAtRef.current = null;
      setCountdownSec(null);
      return;
    }
    hadUnresolvedOnOpenRef.current = true;
    autoCloseTriggeredRef.current = false;
    completionNotifiedRef.current = false;
    setFeedback('');
    setTestError('');
    setTestStatus('');
    setLocActionMsg('');
    (async () => {
      if (nativeApp) {
        await requestAndSyncNativePush().catch(() => {});
        await refreshStatuses();
        return;
      }
      const perm = notifSupported ? await readEffectiveNotificationPermission() : 'denied';
      if (perm === 'granted' && getPermissionMode('notifications') !== 'while_using') {
        const subRes = await ensureWebPushSubscribedDetailed();
        if (!subRes.ok && !inIframe) {
          setNotifHelpReason('push_sync_failed');
          setTestError(describePushFailure(subRes.reason));
        }
      }
      await refreshStatuses();
    })().catch(() => {});
  }, [open]);

  // Update hadUnresolvedOnOpenRef once real check completes; if already 100% done at open, don't force-close on manual open
  useEffect(() => {
    if (!open || !statusReadyChecked) return;
    if (allRequiredGranted && !completionNotifiedRef.current) {
      // User already had all required permissions enabled before interacting
      hadUnresolvedOnOpenRef.current = false;
      if (userId) {
        markPermissionsOnboardingCompleted(userId, true);
      }
    }
  }, [open, statusReadyChecked]);

  // Listen to focus / visibility / native permission change events while modal is open
  useEffect(() => {
    if (!open) return;

    const onReturnToApp = async () => {
      if (typeof document !== 'undefined' && document.visibilityState && document.visibilityState !== 'visible') {
        return;
      }
      if (nativeApp) {
        await refreshStatuses();
        onConfirmedFlagsChange?.();
        return;
      }
      const currentPerm = notifSupported ? await readEffectiveNotificationPermission() : 'denied';
      if (currentPerm === 'granted') {
        setNotifPerm('granted');
        onNotificationPermissionChange?.(true);
        setNotifHelpReason(null);
        setShowManualSettingsGuide(false);
        const subRes = await ensureWebPushSubscribedDetailed();
        await refreshStatuses();
        onConfirmedFlagsChange?.();
        if (subRes.ok) {
          setPushReady(true);
          onPushSyncedChange?.(true);
        }
      } else {
        await refreshStatuses();
      }
    };

    const unsubNativeLoc = subscribeNativeLocationPermissionChanges(() => {
      refreshStatuses().catch(() => {});
      onConfirmedFlagsChange?.();
    });

    window.addEventListener('focus', onReturnToApp);
    document.addEventListener('visibilitychange', onReturnToApp);

    const pollTimer = setInterval(() => {
      if (!allRequiredGranted) {
        refreshStatuses().catch(() => {});
      }
    }, 2000);

    let permStatusObj: PermissionStatus | null = null;
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'notifications' as PermissionName })
        .then((status) => {
          permStatusObj = status;
          status.onchange = () => {
            onReturnToApp().catch(() => {});
          };
        })
        .catch(() => {});
    }

    return () => {
      clearInterval(pollTimer);
      unsubNativeLoc();
      window.removeEventListener('focus', onReturnToApp);
      document.removeEventListener('visibilitychange', onReturnToApp);
      if (permStatusObj) {
        permStatusObj.onchange = null;
      }
    };
  }, [
    open,
    nativeApp,
    notifSupported,
    allRequiredGranted,
    refreshStatuses,
    onConfirmedFlagsChange,
    onNotificationPermissionChange,
    onPushSyncedChange,
  ]);

  // Mark completed & auto-close ONCE when user finishes authorizing all required permissions
  useEffect(() => {
    if (!open || !statusReadyChecked) return;
    if (!allRequiredGranted) return;

    if (!completionNotifiedRef.current) {
      completionNotifiedRef.current = true;
      if (userId) {
        markPermissionsOnboardingCompleted(userId, true);
      }
      onOnboardingComplete?.();
    }

    if (!hadUnresolvedOnOpenRef.current) return;
    if (countdownSec !== null || busyAction !== null) return;
    if (autoCloseTriggeredRef.current) return;

    autoCloseTriggeredRef.current = true;
    setFeedback('Todas as autorizações foram liberadas! Entrando no aplicativo...');
    const timer = setTimeout(() => {
      onClose();
    }, 1100);
    return () => clearTimeout(timer);
  }, [
    open,
    statusReadyChecked,
    allRequiredGranted,
    userId,
    countdownSec,
    busyAction,
    onOnboardingComplete,
    onClose,
  ]);

  // Timestamp-accurate 10s countdown timer
  useEffect(() => {
    if (countdownSec === null || countdownSec <= 0) return;

    const tick = () => {
      const target = countdownTargetAtRef.current;
      if (!target) return;
      const remaining = Math.ceil((target - Date.now()) / 1000);
      if (remaining <= 0) {
        countdownTargetAtRef.current = null;
        setCountdownSec(0);
        if (!nativeApp) {
          unlockAudioContext();
          if (isClientRole) {
            playNoticeChime(true);
          } else {
            playNewOrderVoiceAlert(true);
          }
        }
        if (countdownUsesLocalFallbackRef.current) {
          showPushNotification(
            isClientRole ? 'Super Express — Teste (10s)' : 'Nova Corrida — Teste (10s)',
            'Teste de 10 segundos disparado neste navegador.',
            undefined,
            undefined,
            { soundMode: isClientRole ? 'soft' : 'loud', urgent: true, tag: 'test-10s-local' }
          ).catch(() => {});
          setTestStatus('Contagem de 10s concluída! Aviso local e som disparados.');
        } else {
          setTestStatus('Contagem de 10s concluída! Notificação de alta prioridade disparada.');
        }
      } else {
        setCountdownSec(remaining);
      }
    };

    const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [countdownSec, isClientRole, nativeApp]);

  if (!open) return null;

  function handleDismissOrFinish() {
    if (userId) {
      markDismissedOnboardingThisSession(userId);
      // Mark onboarding completed if all required permissions are granted,
      // OR if a client intentionally chose their preferred notification mode and tapped Continue
      if (allRequiredGranted || (isClientRole && notifResolved && soundResolved && bgResolved)) {
        markPermissionsOnboardingCompleted(userId, true);
        onOnboardingComplete?.();
      }
    }
    onClose();
  }

  function classifyNotifOutcome(res: NotificationRequestResult): NotifHelpReason {
    if (res.permission === 'granted') return null;
    if (res.inIframe) return 'iframe';
    if (res.isIosNeedsPwa) return 'ios_pwa';
    if (res.isInAppWebView) return 'in_app_webview';
    if (!res.supported || res.wasAlreadyDenied || res.permission === 'denied') return 'denied';
    if (!res.promptShownLikely) return 'suppressed';
    return 'dismissed';
  }

  function describePushFailure(reason?: string): string {
    switch (reason) {
      case 'iframe_permission_blocked':
        return 'O navegador bloqueia notificações em 2º plano dentro do preview incorporado. Abra o App em Nova Aba (ou instale na Tela Inicial).';
      case 'permission_denied':
        return 'As notificações estão bloqueadas no navegador. Libere acima para receber com a tela desligada.';
      case 'permission_default':
        return 'Toque em "Permitir sempre" nas Notificações e confirme Permitir quando o celular perguntar.';
      case 'sw_not_ready':
        return 'O serviço de segundo plano ainda está iniciando. Recarregue a página ou abra pelo ícone instalado.';
      case 'no_push_manager':
      case 'no_service_worker':
        return 'Este navegador não suporta Push com a tela desligada. Use o Chrome no Android ou Safari (Tela Inicial) no iPhone.';
      case 'server_sync_failed':
        return 'Não foi possível salvar a inscrição Push deste celular no servidor. Verifique a conexão e tente novamente.';
      case 'missing_vapid_key':
        return 'Chave de notificações Push do servidor indisponível no momento. Tente novamente em instantes.';
      default:
        return 'Não foi possível conectar ao servidor de Push em 2º plano agora (verifique a internet ou abra pelo app instalado).';
    }
  }

  const scheduleFollowUpChecks = () => {
    window.setTimeout(() => refreshStatuses().catch(() => {}), 700);
    window.setTimeout(() => refreshStatuses().catch(() => {}), 1800);
    window.setTimeout(() => refreshStatuses().catch(() => {}), 3500);
  };

  async function handleRequestLocationForeground() {
    setBusyAction('loc_fg');
    setLocActionMsg('');
    setFeedback('');
    try {
      if (isAndroidNative) {
        const res = await requestNativeForegroundLocation();
        if (res.foregroundGranted && !res.backgroundGranted) {
          setLocActionMsg('1º plano liberado! Agora toque em "Permitir o Tempo Todo (2º Plano)".');
        } else if (!res.foregroundGranted) {
          setLocActionMsg('Na janela do celular, selecione "Durante o uso do app" (ou "Permitir").');
        } else {
          setLocActionMsg('Localização sempre liberada com sucesso!');
        }
        await refreshStatuses();
        scheduleFollowUpChecks();
      } else {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
          setLocActionMsg('Seu navegador não suporta localização GPS.');
          return;
        }
        await new Promise<void>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            () => {
              setLocPermStatus({
                checked: true,
                foreground: true,
                background: true,
                webState: 'granted',
              });
              setLocActionMsg('Localização GPS ativada com sucesso!');
              resolve();
            },
            (err) => {
              if (err.code === 1) {
                setLocPermStatus({
                  checked: true,
                  foreground: false,
                  background: false,
                  webState: 'denied',
                });
                setLocActionMsg(
                  'Permissão bloqueada no navegador. Libere a Localização no cadeado ao lado do endereço do site.'
                );
              } else {
                setLocActionMsg('Ligue o GPS nas configurações rápidas do aparelho e tente novamente.');
              }
              resolve();
            },
            { enableHighAccuracy: true, timeout: 10000 }
          );
        });
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRequestLocationBackground() {
    setBusyAction('loc_bg');
    setLocActionMsg('');
    setFeedback('');
    try {
      const res = await requestNativeBackgroundLocation();
      if (res.backgroundGranted) {
        setLocActionMsg('Localização em 2º plano ("Permitir o tempo todo") liberada!');
      } else if (res.requestedForegroundFirst) {
        setLocActionMsg('Primeiro permita a localização em 1º plano e depois toque novamente neste botão.');
      } else if (res.openedSettings) {
        setLocActionMsg(
          'Nas configurações abertas: toque em Permissões → Localização → selecione "Permitir o tempo todo" e volte.'
        );
      } else {
        setLocActionMsg('Selecione "Permitir o tempo todo" para rastreamento com a tela desligada.');
      }
      await refreshStatuses();
      scheduleFollowUpChecks();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRequestBatteryExemption() {
    setBusyAction('battery');
    setFeedback('');
    try {
      const res = await openNativeBatteryOptimization();
      if (res.ignoringBatteryOptimizations) {
        setFeedback('Otimização de bateria desativada (App sem restrições)!');
      } else {
        setFeedback(
          'Selecione "Permitir" ou "Sem restrições" para que o Android não interrompa notificações nem GPS com a tela apagada.'
        );
      }
      await refreshStatuses();
      scheduleFollowUpChecks();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSelectNotificationMode(mode: AppPermissionMode) {
    setFeedback('');
    setTestError('');

    if (mode === 'denied') {
      setPermissionMode('notifications', 'denied');
      setNotifMode('denied');
      setNotifHelpReason(null);
      setShowManualSettingsGuide(false);
      onConfirmedFlagsChange?.();
      setFeedback('Notificações marcadas como "Não permitir".');
      return;
    }

    if (mode === 'while_using') {
      setPermissionMode('notifications', 'while_using');
      setNotifMode('while_using');
      setNotifHelpReason(null);
      setShowManualSettingsGuide(false);
      if (!nativeApp && notifSupported && Notification.permission === 'default') {
        const reqRes = await requestNotificationPermissionDetailed();
        setNotifPerm(reqRes.permission);
        onNotificationPermissionChange?.(reqRes.permission === 'granted');
      }
      onConfirmedFlagsChange?.();
      setFeedback('Notificações ativas enquanto você usa o aplicativo.');
      return;
    }

    setBusyAction('notif');
    setNotifHelpReason('asking');
    setPermissionMode('notifications', 'always');
    setNotifMode('always');
    if (getPermissionMode('sound') !== 'denied') {
      setSoundEnabled(true);
      onSoundEnabledChange?.(true);
      markSoundConfirmed(true);
      setPermissionMode('sound', 'always');
      setSoundMode('always');
    }
    if (getPermissionMode('background') !== 'denied') {
      setBackgroundKeepaliveEnabled(true);
      onBgKeepaliveChange?.(true);
      markBackgroundConfirmed(true);
      setPermissionMode('background', 'always');
      setBgMode('always');
    }
    onConfirmedFlagsChange?.();

    try {
      if (nativeApp) {
        const nativeRes = await requestAndSyncNativePush();
        setNotifPerm(nativeRes.granted ? 'granted' : 'denied');
        onNotificationPermissionChange?.(nativeRes.granted);
        if (nativeRes.granted) {
          setNotifHelpReason(null);
          setShowManualSettingsGuide(false);
          onConfirmedFlagsChange?.();
          await refreshStatuses();
          setFeedback('Notificações de alta prioridade liberadas sempre (inclusive com a tela apagada)!');
        } else {
          setNotifHelpReason('denied');
          setShowManualSettingsGuide(true);
          await refreshStatuses();
        }
        return;
      }

      const reqRes = await requestNotificationPermissionDetailed();
      setNotifPerm(reqRes.permission);
      onNotificationPermissionChange?.(reqRes.permission === 'granted');

      if (reqRes.permission === 'granted') {
        setNotifHelpReason(null);
        setShowManualSettingsGuide(false);
        onConfirmedFlagsChange?.();
        const subRes = await ensureWebPushSubscribedDetailed();
        await refreshStatuses();
        if (subRes.ok) {
          setPushReady(true);
          onPushSyncedChange?.(true);
          setFeedback('Notificações de alta prioridade liberadas sempre!');
        } else {
          setNotifHelpReason('push_sync_failed');
          setTestError(describePushFailure(subRes.reason));
        }
      } else {
        await refreshStatuses();
        const reason = classifyNotifOutcome(reqRes);
        setNotifHelpReason(reason);
        if (reason === 'denied' || reason === 'suppressed') {
          setShowManualSettingsGuide(true);
        }
      }
    } finally {
      setBusyAction(null);
    }
  }

  function handleSelectSoundMode(mode: AppPermissionMode) {
    setFeedback('');
    setTestError('');
    setPermissionMode('sound', mode);
    setSoundMode(mode);

    if (mode === 'denied') {
      setSoundEnabled(false);
      onSoundEnabledChange?.(false);
      stopAllAlertSounds();
      markSoundConfirmed(true);
      onConfirmedFlagsChange?.();
      setFeedback('Som desativado.');
      return;
    }

    setSoundEnabled(true);
    onSoundEnabledChange?.(true);
    unlockAudioContext();
    markSoundConfirmed(true);
    onConfirmedFlagsChange?.();

    if (isClientRole || mode === 'while_using') {
      playNoticeChime(true);
    } else {
      playNewOrderVoiceAlert(true);
    }
    setFeedback(
      mode === 'always'
        ? 'Som e vibração ativos sempre!'
        : 'Som ativo enquanto você usa o aplicativo.'
    );
  }

  async function handleSelectBgMode(mode: AppPermissionMode) {
    setFeedback('');
    setTestError('');
    setPermissionMode('background', mode);
    setBgMode(mode);

    if (mode === 'denied' || mode === 'while_using') {
      setBackgroundKeepaliveEnabled(false);
      onBgKeepaliveChange?.(false);
      setBackgroundAudioKeepalive(false);
      markBackgroundConfirmed(true);
      onConfirmedFlagsChange?.();
      setFeedback(
        mode === 'while_using'
          ? 'Funcionamento apenas enquanto o app estiver aberto.'
          : 'Execução em segundo plano desativada.'
      );
      return;
    }

    setBusyAction('bg');
    try {
      setBackgroundKeepaliveEnabled(true);
      onBgKeepaliveChange?.(true);
      unlockAudioContext();
      setBackgroundAudioKeepalive(true);
      markBackgroundConfirmed(true);
      onConfirmedFlagsChange?.();

      const [reg, wl] = await Promise.all([
        ensureServiceWorkerReady(4000),
        requestScreenWakeLock(),
      ]);
      setSwActive(Boolean(reg?.active));
      setWakeLockActive(wl);
      await refreshStatuses();
      setFeedback('Segundo plano ativado para tocar e manter GPS mesmo com a tela apagada!');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRecheckPermission() {
    setBusyAction('recheck');
    setFeedback('');
    setTestError('');
    try {
      if (nativeApp) {
        const nativeRes = await requestAndSyncNativePush();
        setNotifPerm(nativeRes.granted ? 'granted' : 'denied');
        onNotificationPermissionChange?.(nativeRes.granted);
        await refreshStatuses();
        onConfirmedFlagsChange?.();
        if (nativeRes.granted) {
          setPermissionMode('notifications', 'always');
          setNotifMode('always');
          setNotifHelpReason(null);
          setShowManualSettingsGuide(false);
          setFeedback('Notificações liberadas e verificadas!');
        } else {
          setNotifHelpReason('denied');
          setShowManualSettingsGuide(true);
          setTestError('As notificações do app continuam bloqueadas nas configurações do celular.');
        }
        return;
      }
      const currentPerm = notifSupported ? await readEffectiveNotificationPermission() : 'denied';
      setNotifPerm(currentPerm);
      onNotificationPermissionChange?.(!notifSupported || currentPerm === 'granted');

      if (currentPerm === 'granted') {
        setPermissionMode('notifications', 'always');
        setNotifMode('always');
        setNotifHelpReason(null);
        setShowManualSettingsGuide(false);
        onConfirmedFlagsChange?.();
        const subRes = await ensureWebPushSubscribedDetailed();
        await refreshStatuses();
        if (subRes.ok) {
          setPushReady(true);
          onPushSyncedChange?.(true);
          setFeedback('Notificações na tela bloqueada liberadas!');
        } else {
          setNotifHelpReason('push_sync_failed');
          setTestError(describePushFailure(subRes.reason));
        }
      } else if (currentPerm === 'default') {
        await handleSelectNotificationMode('always');
      } else {
        setNotifHelpReason(inIframe ? 'iframe' : 'denied');
        setShowManualSettingsGuide(true);
        setTestError(
          'O navegador ainda informa que as notificações estão bloqueadas. Siga o passo a passo abaixo e toque em "Já liberei, verificar agora".'
        );
      }
    } finally {
      setBusyAction(null);
    }
  }

  // Smart Guided Master CTA — activates audio/background and walks through the exact next pending OS prompt without colliding dialogs
  async function handleGuidedAllowAll() {
    setBusyAction('all');
    setFeedback('');
    setTestError('');
    try {
      // 1. Always enable sound & background keepalive preferences
      setSoundEnabled(true);
      onSoundEnabledChange?.(true);
      unlockAudioContext();
      markSoundConfirmed(true);
      setPermissionMode('sound', 'always');
      setSoundMode('always');

      setBackgroundKeepaliveEnabled(true);
      onBgKeepaliveChange?.(true);
      setBackgroundAudioKeepalive(true);
      markBackgroundConfirmed(true);
      setPermissionMode('background', 'always');
      setBgMode('always');
      setPermissionMode('notifications', 'always');
      setNotifMode('always');
      onConfirmedFlagsChange?.();

      if (isClientRole) {
        playNoticeChime(true);
      } else {
        playNewOrderVoiceAlert(true);
      }

      // 2. Notification permission + Push sync
      if (nativeApp) {
        if (!notifGranted) {
          setNotifHelpReason('asking');
          const nativeRes = await requestAndSyncNativePush();
          setNotifPerm(nativeRes.granted ? 'granted' : 'denied');
          onNotificationPermissionChange?.(nativeRes.granted);
          if (!nativeRes.granted) {
            setNotifHelpReason('denied');
            setShowManualSettingsGuide(true);
            await refreshStatuses();
            setFeedback('Libere as Notificações do app nas configurações do celular para continuar.');
            return;
          }
          setNotifHelpReason(null);
          setShowManualSettingsGuide(false);
        } else {
          await requestAndSyncNativePush().catch(() => {});
        }
      } else {
        if (!notifGranted) {
          setNotifHelpReason('asking');
          const reqRes = await requestNotificationPermissionDetailed();
          setNotifPerm(reqRes.permission);
          onNotificationPermissionChange?.(reqRes.permission === 'granted');
          const [reg, wl, subRes] = await Promise.all([
            ensureServiceWorkerReady(5000),
            requestScreenWakeLock(),
            reqRes.permission === 'granted'
              ? ensureWebPushSubscribedDetailed()
              : Promise.resolve({
                  ok: false,
                  reason: inIframe ? 'iframe_permission_blocked' : `permission_${reqRes.permission}`,
                }),
          ]);
          setSwActive(Boolean(reg?.active));
          setWakeLockActive(wl);
          if (subRes.ok) {
            setPushReady(true);
            onPushSyncedChange?.(true);
          }
          if (reqRes.permission !== 'granted') {
            await refreshStatuses();
            const reason = classifyNotifOutcome(reqRes);
            setNotifHelpReason(reason);
            if (reason === 'denied' || reason === 'suppressed') {
              setShowManualSettingsGuide(true);
            }
            setFeedback('Confirme "Permitir" nas Notificações para receber avisos com a tela apagada.');
            return;
          }
        } else {
          const [reg, wl, subRes] = await Promise.all([
            ensureServiceWorkerReady(4000),
            requestScreenWakeLock(),
            ensureWebPushSubscribedDetailed(),
          ]);
          setSwActive(Boolean(reg?.active));
          setWakeLockActive(wl);
          if (subRes.ok) {
            setPushReady(true);
            onPushSyncedChange?.(true);
          }
        }
      }

      // 3. Courier Location (FG -> BG) or Web Geolocation
      if (isCourierRole) {
        if (isAndroidNative) {
          if (!locPermStatus.foreground) {
            const fgRes = await requestNativeForegroundLocation();
            await refreshStatuses();
            if (!fgRes.foregroundGranted) {
              setLocActionMsg('Toque em "Durante o uso do app" para liberar o GPS.');
              return;
            }
          }
          const latestLoc = await getNativeLocationPermissionStatus();
          if (!latestLoc?.backgroundGranted) {
            const bgRes = await requestNativeBackgroundLocation();
            await refreshStatuses();
            if (!bgRes.backgroundGranted) {
              setLocActionMsg(
                bgRes.openedSettings
                  ? 'Em Permissões → Localização, escolha "Permitir o tempo todo" e volte ao app.'
                  : 'Selecione "Permitir o tempo todo" para enviar sua posição com a tela apagada.'
              );
              return;
            }
          }
        } else if (!locPermStatus.foreground && typeof navigator !== 'undefined' && navigator.geolocation) {
          await new Promise<void>((resolve) => {
            navigator.geolocation.getCurrentPosition(
              () => {
                setLocPermStatus({
                  checked: true,
                  foreground: true,
                  background: true,
                  webState: 'granted',
                });
                resolve();
              },
              () => resolve(),
              { enableHighAccuracy: true, timeout: 8000 }
            );
          });
        }
      }

      // 4. Android Battery Optimization Exemption
      if (isAndroidNative) {
        const dev = await getNativeDeviceInfo(true);
        if (!dev?.ignoringBatteryOptimizations) {
          await openNativeBatteryOptimization().catch(() => {});
          await refreshStatuses();
          scheduleFollowUpChecks();
          setFeedback('Confirme "Permitir" ou "Sem restrições" na janela de Bateria para finalizar!');
          return;
        }
      }

      await refreshStatuses();
      onConfirmedFlagsChange?.();
      setFeedback('Todas as permissões foram liberadas sempre!');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleTestForeground() {
    setTestError('');
    setTestStatus('');
    setSoundEnabled(true);
    onSoundEnabledChange?.(true);
    unlockAudioContext();
    markSoundConfirmed(true);
    setPermissionMode('sound', soundEffectiveMode || 'always');
    setSoundMode(soundEffectiveMode || 'always');
    onConfirmedFlagsChange?.();

    if (isClientRole) {
      playNoticeChime(true);
    } else {
      playNewOrderVoiceAlert(true);
    }

    if (nativeApp) {
      await refreshStatuses();
      setTestStatus('Teste nativo disparado com som personalizado e voz!');
    } else if (notifSupported && Notification.permission === 'granted') {
      await showPushNotification(
        isClientRole ? 'Super Express — Motoboy a caminho' : 'Nova Corrida — Super Express',
        isClientRole
          ? 'Seu motoboy aceitou a corrida (Aviso em 1º plano).'
          : 'Destino: Centro · Valor: R$ 25,00 (Som e vibração em 1º plano)',
        undefined,
        undefined,
        { soundMode: isClientRole ? 'soft' : 'loud', tag: 'test-foreground' }
      );
      setTestStatus('Teste de 1º plano enviado com som e notificação!');
    } else {
      setTestStatus('Som testado! Para mostrar na tela, libere as Notificações acima.');
    }
  }

  async function handleTestLockedScreenPush() {
    setTestError('');
    setTestStatus('');
    setFeedback('');

    if (countdownSec !== null && countdownSec > 0) {
      countdownTargetAtRef.current = null;
      setCountdownSec(null);
      setTestStatus('Contagem cancelada.');
      return;
    }

    setBusyAction('testPush');
    unlockAudioContext();

    try {
      if (nativeApp) {
        const nativeRes = await requestAndSyncNativePush();
        setNotifPerm(nativeRes.granted ? 'granted' : 'denied');
        onNotificationPermissionChange?.(nativeRes.granted);
        if (!nativeRes.granted) {
          setTestError('Libere as notificações antes de testar com a tela desligada.');
          return;
        }
        const cfg = getAlertAudioConfig();
        await triggerNativeDelayedTest({
          title: isClientRole ? 'Super Express — Teste (10s)' : 'Nova Corrida — Super Express!',
          body: isClientRole
            ? 'Teste nativo com a tela desligada.'
            : 'Super Express! Nova corrida! Teste nativo com tela bloqueada.',
          isSiren: false,
          delaySeconds: 10,
          volume: cfg.volume,
          alertType: cfg.alertType,
          vibrationEnabled: cfg.vibrationEnabled,
          maxRepeats: 1,
          repeatIntervalSec: cfg.repeatIntervalSec,
        });
        countdownUsesLocalFallbackRef.current = false;
        countdownTargetAtRef.current = Date.now() + 10000;
        setCountdownSec(10);
        setTestStatus(
          platform === 'ios'
            ? 'Contagem de 10s iniciada! Bloqueie a tela do iPhone agora.'
            : 'Contagem de 10s iniciada! Desligue a tela AGORA e aguarde tocar e falar.'
        );
        return;
      }

      if (inIframe) {
        setTestError(
          'Não é possível testar com a tela desligada dentro do preview incorporado. Abra o app direto em Nova Aba ou instale na Tela Inicial.'
        );
        return;
      }

      if (!notifSupported) {
        setTestError('Este navegador não suporta notificações em segundo plano.');
        return;
      }

      let currentPerm: NotificationPermission = await readEffectiveNotificationPermission();
      if (currentPerm !== 'granted') {
        if (currentPerm === 'denied') {
          setNotifPerm('denied');
          setNotifHelpReason('denied');
          setShowManualSettingsGuide(true);
          setTestError(
            'As Notificações estão bloqueadas no navegador. Libere no item acima primeiro.'
          );
          return;
        }
        const reqRes = await requestNotificationPermissionDetailed();
        currentPerm = reqRes.permission;
        setNotifPerm(currentPerm);
        onNotificationPermissionChange?.(currentPerm === 'granted');
        if (currentPerm !== 'granted') {
          const reason = classifyNotifOutcome(reqRes);
          setNotifHelpReason(reason);
          if (reason === 'denied' || reason === 'suppressed') {
            setShowManualSettingsGuide(true);
          }
          setTestError('Permita as notificações antes de testar com a tela desligada.');
          return;
        }
      }

      const subRes = await ensureWebPushSubscribedDetailed();
      await refreshStatuses();

      if (subRes.ok) {
        const res = await apiFetch<{ ok?: boolean; scheduled?: boolean; error?: string }>(
          '/api/push/test',
          {
            method: 'POST',
            body: JSON.stringify({ delay_seconds: 10 }),
          }
        );
        if (!res?.ok) {
          throw new Error(res?.error || 'Falha ao agendar envio em segundo plano.');
        }
        countdownUsesLocalFallbackRef.current = false;
        countdownTargetAtRef.current = Date.now() + 10000;
        setCountdownSec(10);
        setTestStatus('Contagem de 10s iniciada! Apague/bloqueie a tela AGORA e aguarde tocar.');
      } else {
        countdownUsesLocalFallbackRef.current = true;
        countdownTargetAtRef.current = Date.now() + 10000;
        setCountdownSec(10);
        setTestError(
          `${describePushFailure(subRes.reason)} Iniciando teste local de 10s com o navegador aberto.`
        );
        setTestStatus('Contagem local de 10s iniciada.');
      }
    } catch (err: any) {
      countdownTargetAtRef.current = null;
      setCountdownSec(null);
      setTestError(
        err?.message ||
          'Não foi possível iniciar o teste com a tela desligada. Verifique sua conexão e permissões acima.'
      );
    } finally {
      setBusyAction(null);
    }
  }

  const directAppUrl = typeof window !== 'undefined' ? window.location.href : '/';
  const isNotifBlocked =
    !notifGranted &&
    (notifPerm === 'denied' ||
      notifHelpReason === 'denied' ||
      notifHelpReason === 'suppressed' ||
      notifHelpReason === 'ios_pwa' ||
      notifHelpReason === 'in_app_webview' ||
      notifHelpReason === 'iframe');
  const needsManualHelp = isNotifBlocked || (!notifGranted && notifHelpReason === 'dismissed');

  const guidedButtonLabel = (() => {
    if (busyAction === 'all') return 'Aguardando confirmação do aparelho...';
    if (allRequiredGranted) return 'Tudo Liberado e Configurado!';
    if (!notifGranted) return 'Liberar Notificações, Som e 2º Plano';
    if (isCourierRole && !locPermStatus.foreground) return 'Liberar Localização (1º Plano)';
    if (isCourierRole && isAndroidNative && !locPermStatus.background) {
      return 'Liberar Localização Sempre ("Permitir o tempo todo")';
    }
    if (isAndroidNative && !batteryReady) return 'Liberar Bateria Sem Restrições';
    if (bgEffectiveMode !== 'always') return 'Ativar Execução em Segundo Plano';
    return 'Liberar Tudo Agora (Recomendado)';
  })();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2 sm:p-4">
      <div className="w-full max-w-xl rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden shadow-2xl">
        {/* Clean Editorial Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-orange-600 text-white shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display font-bold text-base sm:text-lg leading-tight text-balance">
                {isClientRole
                  ? 'Autorizações de Notificação e Aviso'
                  : 'Autorizações Essenciais do Motoboy'}
              </h2>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5 leading-relaxed">
                {isClientRole
                  ? 'Libere os alertas uma única vez para receber avisos do motoboy e do chat mesmo com a tela bloqueada.'
                  : 'Libere todas as permissões abaixo para receber corridas com a tela apagada e enviar sua localização ao vivo em repouso.'}
              </p>
              <div className="mt-1.5 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 tabular-nums">
                Progresso: {completedStepsCount} de {totalStepsCount} liberadas
                {allRequiredGranted ? ' · Pronto para operar' : ' · Configuração inicial'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDismissOrFinish}
            aria-label="Fechar permissões"
            className="p-2 rounded-lg hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-6 space-y-4 flex-1 min-h-0 overflow-y-auto overscroll-contain">
          {inIframe && !notifGranted && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs text-amber-950 dark:text-amber-200 space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Preview incorporado:</strong> o navegador bloqueia notificações aqui dentro. Abra direto em nova aba:
                </div>
              </div>
              <a
                href={directAppUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Abrir App em Nova Aba
              </a>
            </div>
          )}

          {/* Dominant Single Primary CTA */}
          <button
            type="button"
            onClick={handleGuidedAllowAll}
            disabled={busyAction === 'all'}
            className={`w-full min-h-[48px] py-3 px-4 rounded-xl text-white font-bold text-sm shadow-sm transition-colors disabled:opacity-60 flex items-center justify-center gap-2 ${
              allRequiredGranted
                ? 'bg-emerald-600 hover:bg-emerald-700'
                : 'bg-orange-600 hover:bg-orange-700'
            }`}
          >
            {allRequiredGranted ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <ShieldCheck className="w-4 h-4 shrink-0" />
            )}
            <span>{guidedButtonLabel}</span>
          </button>

          {/* 01. Localização Sempre (shown first for couriers; optional last for clients) */}
          {isCourierRole && (
            <div
              className={`rounded-xl border p-4 space-y-2.5 ${
                locReady
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/15'
                  : 'border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/20'
              }`}
            >
              <div className="flex items-start gap-3">
                <MapPin
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    locReady
                      ? 'text-emerald-600'
                      : locPermStatus.foreground
                      ? 'text-blue-600'
                      : 'text-orange-600'
                  }`}
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-xs sm:text-sm font-bold flex flex-wrap items-center gap-2">
                    <span>01. Localização Sempre (Em Segundo Plano)</span>
                    <span
                      className={`text-[11px] font-semibold ${
                        locReady
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : locPermStatus.foreground
                          ? 'text-blue-700 dark:text-blue-400'
                          : locPermStatus.webState === 'denied'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {locReady
                        ? 'Permitida o tempo todo'
                        : locPermStatus.foreground
                        ? 'Só em 1º plano · falta "Permitir o tempo todo"'
                        : locPermStatus.webState === 'denied'
                        ? 'Bloqueada no navegador'
                        : 'Obrigatória'}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                    Permite atualizar sua moto no mapa da Central e dos clientes mesmo com o celular bloqueado ou usando Waze/Maps.
                  </p>
                </div>
              </div>

              {isAndroidNative ? (
                <div className="flex flex-wrap gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={busyAction === 'loc_fg' || busyAction === 'all'}
                    onClick={handleRequestLocationForeground}
                    className={`flex-1 min-w-[140px] min-h-[42px] px-3 py-2 rounded-lg text-xs font-bold transition-colors disabled:opacity-60 ${
                      locPermStatus.foreground
                        ? 'bg-emerald-600 text-white'
                        : 'bg-blue-600 hover:bg-blue-700 text-white'
                    }`}
                  >
                    {locPermStatus.foreground ? '1º Plano Liberado' : '1. Permitir GPS (1º Plano)'}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === 'loc_bg' || busyAction === 'all'}
                    onClick={handleRequestLocationBackground}
                    className={`flex-1 min-w-[170px] min-h-[42px] px-3 py-2 rounded-lg text-xs font-bold transition-colors disabled:opacity-60 ${
                      locPermStatus.background
                        ? 'bg-emerald-600 text-white'
                        : 'bg-orange-600 hover:bg-orange-700 text-white'
                    }`}
                  >
                    {locPermStatus.background
                      ? '2º Plano "O Tempo Todo" OK'
                      : '2. Permitir o Tempo Todo (2º Plano)'}
                  </button>
                </div>
              ) : (
                <div className="pt-0.5">
                  <button
                    type="button"
                    disabled={busyAction === 'loc_fg' || busyAction === 'all'}
                    onClick={handleRequestLocationForeground}
                    className={`min-h-[42px] px-4 py-2 rounded-lg text-xs font-bold transition-colors disabled:opacity-60 ${
                      locPermStatus.foreground
                        ? 'bg-emerald-600 text-white'
                        : 'bg-blue-600 hover:bg-blue-700 text-white'
                    }`}
                  >
                    {locPermStatus.foreground ? 'Localização GPS Ativa' : 'Permitir Localização Agora'}
                  </button>
                </div>
              )}

              {locActionMsg && (
                <p className="text-xs font-medium text-blue-700 dark:text-blue-300">
                  {locActionMsg}
                </p>
              )}
            </div>
          )}

          {/* 02 (or 01 for client). Notificações de Alta Prioridade + Som & Vibração */}
          <div
            className={`rounded-xl border p-4 space-y-3 ${
              (notifGranted && !pushMissingForAlways) || notifEffectiveMode === 'while_using'
                ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/15'
                : notifEffectiveMode === 'denied'
                ? 'border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950'
                : 'border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/20'
            }`}
          >
            <div className="flex items-start gap-3">
              <Bell
                className={`w-4 h-4 mt-0.5 shrink-0 ${
                  notifGranted && !pushMissingForAlways
                    ? 'text-emerald-600'
                    : notifEffectiveMode === 'while_using'
                    ? 'text-blue-600'
                    : notifEffectiveMode === 'denied'
                    ? 'text-zinc-500'
                    : 'text-orange-600'
                }`}
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="text-xs sm:text-sm font-bold flex flex-wrap items-center gap-2">
                  <span>
                    {isCourierRole ? '02.' : '01.'} Notificações de Alta Prioridade
                  </span>
                  <span
                    className={`text-[11px] font-semibold ${
                      notifGranted && !pushMissingForAlways
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : notifEffectiveMode === 'while_using'
                        ? 'text-blue-700 dark:text-blue-400'
                        : notifEffectiveMode === 'denied'
                        ? 'text-zinc-500'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {notifGranted
                      ? pushMissingForAlways
                        ? 'Push em 2º plano pendente'
                        : pushReady
                        ? 'Permitido sempre · Push ativo'
                        : 'Permitido sempre'
                      : notifEffectiveMode === 'while_using'
                      ? 'Enquanto uso o app'
                      : notifEffectiveMode === 'denied'
                      ? 'Não permitido'
                      : notifPerm === 'denied'
                      ? 'Bloqueado no sistema · veja abaixo'
                      : 'Pendente · padrão recomendado: Permitir sempre'}
                  </span>
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {isClientRole
                    ? 'Avisa na hora quando o motoboy aceitar sua corrida, chegar no local ou enviar mensagem.'
                    : 'Acorda a tela apagada e toca forte ao chegar corrida, igual aos aplicativos de entrega.'}
                </p>
              </div>
            </div>

            <ModeSegmentedGroup
              value={notifEffectiveMode}
              disabled={busyAction === 'notif' || busyAction === 'all'}
              onSelect={handleSelectNotificationMode}
            />

            {!notifGranted && notifHelpReason === 'asking' && (
              <div className="rounded-lg border border-amber-400 bg-amber-100 dark:bg-amber-950/70 px-3 py-2 text-xs font-semibold text-amber-950 dark:text-amber-100">
                Toque em <strong>Permitir</strong> na janela que o celular mostrar.
              </div>
            )}

            {!notifGranted &&
              notifHelpReason !== 'asking' &&
              notifEffectiveMode !== 'denied' &&
              notifEffectiveMode !== 'while_using' &&
              needsManualHelp && (
                <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/50 p-3 text-xs space-y-2 text-red-950 dark:text-red-100">
                  <div className="font-bold">
                    {notifHelpReason === 'iframe' &&
                      'A solicitação não abre dentro do preview incorporado.'}
                    {notifHelpReason === 'ios_pwa' &&
                      'No iPhone, adicione o app na Tela de Início para ativar notificações sempre.'}
                    {notifHelpReason === 'in_app_webview' &&
                      'Este navegador interno (WhatsApp/Instagram) bloqueia notificações.'}
                    {(notifHelpReason === 'denied' || (!notifHelpReason && notifPerm === 'denied')) &&
                      'O sistema bloqueou o pedido antes — libere abaixo para receber com a tela apagada:'}
                    {notifHelpReason === 'suppressed' &&
                      'O navegador não abriu a solicitação automaticamente. Veja como liberar:'}
                    {notifHelpReason === 'dismissed' &&
                      'Você fechou a solicitação sem permitir. Toque em "Permitir sempre" ou libere abaixo:'}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {notifHelpReason === 'iframe' ? (
                      <a
                        href={directAppUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Abrir App em Nova Aba
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setShowManualSettingsGuide((v) => !v)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 font-bold text-xs"
                      >
                        <Settings className="w-3.5 h-3.5" />
                        {showManualSettingsGuide ? 'Ocultar instruções' : 'Ver instruções'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleRecheckPermission}
                      disabled={busyAction === 'recheck'}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${busyAction === 'recheck' ? 'animate-spin' : ''}`}
                      />
                      {busyAction === 'recheck' ? 'Verificando...' : 'Já liberei, verificar agora'}
                    </button>

                    {nativeApp && (
                      <button
                        type="button"
                        onClick={() => openNativeNotificationSettings().catch(() => {})}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs"
                      >
                        <Settings className="w-3.5 h-3.5" />
                        Configurações do Celular
                      </button>
                    )}
                  </div>

                  {(showManualSettingsGuide ||
                    notifHelpReason === 'ios_pwa' ||
                    notifHelpReason === 'in_app_webview') &&
                    notifHelpReason !== 'iframe' && (
                      <div className="rounded-md bg-white/95 dark:bg-zinc-900/95 border border-red-200 dark:border-red-900 p-2.5 space-y-1 text-[11px] text-zinc-800 dark:text-zinc-200">
                        {notifHelpReason === 'ios_pwa' ? (
                          <ol className="list-decimal pl-4 space-y-1">
                            <li>
                              Toque em <strong>Compartilhar</strong> no Safari →{' '}
                              <strong>Adicionar à Tela de Início</strong>.
                            </li>
                            <li>
                              Abra o app na Tela Inicial e toque em <strong>Permitir sempre</strong>.
                            </li>
                          </ol>
                        ) : notifHelpReason === 'in_app_webview' ? (
                          <ol className="list-decimal pl-4 space-y-1">
                            <li>
                              Toque nos <strong>3 pontinhos (⋮)</strong> →{' '}
                              <strong>Abrir no Chrome / Safari</strong>.
                            </li>
                            <li>Escolha <strong>Permitir sempre</strong>.</li>
                          </ol>
                        ) : platform === 'android' ? (
                          <ol className="list-decimal pl-4 space-y-1">
                            <li>
                              Toque em <strong>Configurações do aparelho → Aplicativos → Motoboy → Notificações</strong> e ative <strong>Permitir notificações</strong>.
                            </li>
                            <li>
                              No navegador, toque no ícone de <strong>cadeado / ajustes</strong> ao lado do endereço → <strong>Permissões → Notificações → Permitir</strong>.
                            </li>
                            <li>
                              Volte aqui e toque em <strong>&ldquo;Já liberei, verificar agora&rdquo;</strong>.
                            </li>
                          </ol>
                        ) : (
                          <ol className="list-decimal pl-4 space-y-1">
                            <li>
                              Clique no <strong>cadeado</strong> ao lado do endereço e mude{' '}
                              <strong>Notificações → Permitir</strong>.
                            </li>
                            <li>
                              Clique em <strong>&ldquo;Já liberei, verificar agora&rdquo;</strong>.
                            </li>
                          </ol>
                        )}
                      </div>
                    )}
                </div>
              )}

            {/* Sound & Vibration Sub-control */}
            <div className="pt-2.5 border-t border-zinc-200/80 dark:border-zinc-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold">
                  <Volume2
                    className={`w-4 h-4 shrink-0 ${
                      soundEffectiveMode === 'always'
                        ? 'text-emerald-600'
                        : soundEffectiveMode === 'while_using'
                        ? 'text-blue-600'
                        : 'text-zinc-500'
                    }`}
                  />
                  <span>Som e Vibração</span>
                </div>
                <span className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                  {soundEffectiveMode === 'always'
                    ? 'Ativo sempre'
                    : soundEffectiveMode === 'while_using'
                    ? 'Só com o app aberto'
                    : 'Silenciado'}
                </span>
              </div>
              <ModeSegmentedGroup value={soundEffectiveMode} onSelect={handleSelectSoundMode} />
            </div>

            {isAndroidNative &&
              nativeInfo &&
              (nativeInfo.urgentChannelSoundOk === false ||
                (nativeInfo.sdkInt >= 34 && nativeInfo.fullScreenIntentAllowed === false) ||
                (nativeInfo.sdkInt >= 29 && nativeInfo.overlayAllowed === false)) && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {nativeInfo.urgentChannelSoundOk === false && (
                    <button
                      type="button"
                      onClick={async () => {
                        await openNativeUrgentChannelSettings();
                        await refreshStatuses();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-xs"
                    >
                      <Bell className="w-3.5 h-3.5" />
                      Ativar Som no Canal de Corridas
                    </button>
                  )}
                  {nativeInfo.sdkInt >= 34 && nativeInfo.fullScreenIntentAllowed === false && (
                    <button
                      type="button"
                      onClick={async () => {
                        await openFullScreenIntentSettings();
                        await refreshStatuses();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs"
                    >
                      <Bell className="w-3.5 h-3.5" />
                      Liberar Alerta na Tela Bloqueada
                    </button>
                  )}
                  {nativeInfo.sdkInt >= 29 && nativeInfo.overlayAllowed === false && (
                    <button
                      type="button"
                      onClick={async () => {
                        await openOverlayPermissionSettings();
                        await refreshStatuses();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs"
                    >
                      <Smartphone className="w-3.5 h-3.5" />
                      Aparecer Sobre Outros Apps
                    </button>
                  )}
                </div>
              )}
          </div>

          {/* 03 (or 02 for client). Executar em Segundo Plano */}
          <div
            className={`rounded-xl border p-4 space-y-2.5 ${
              bgEffectiveMode === 'always'
                ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/15'
                : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950'
            }`}
          >
            <div className="flex items-start gap-3">
              <Lock
                className={`w-4 h-4 mt-0.5 shrink-0 ${
                  bgEffectiveMode === 'always'
                    ? 'text-emerald-600'
                    : bgEffectiveMode === 'while_using'
                    ? 'text-blue-600'
                    : 'text-zinc-500'
                }`}
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="text-xs sm:text-sm font-bold flex flex-wrap items-center gap-2">
                  <span>{isCourierRole ? '03.' : '02.'} Executar em Segundo Plano</span>
                  <span
                    className={`text-[11px] font-semibold ${
                      bgEffectiveMode === 'always'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : bgEffectiveMode === 'while_using'
                        ? 'text-blue-700 dark:text-blue-400'
                        : 'text-zinc-500'
                    }`}
                  >
                    {bgEffectiveMode === 'always'
                      ? swActive
                        ? 'Permitido sempre · Serviço ativo'
                        : 'Permitido sempre'
                      : bgEffectiveMode === 'while_using'
                      ? 'Só com o app aberto'
                      : 'Desativado'}
                  </span>
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  {isClientRole
                    ? 'Mantém o recebimento de avisos ativo quando você minimiza o app ou apaga a tela.'
                    : 'Mantém a escuta de novas corridas e o rastreamento em repouso ativos mesmo com a tela apagada.'}
                </p>
              </div>
            </div>

            <ModeSegmentedGroup
              value={bgEffectiveMode}
              disabled={busyAction === 'bg' || busyAction === 'all'}
              onSelect={handleSelectBgMode}
            />
          </div>

          {/* 04 (or 03 on native Android for client). Liberação da Otimização de Bateria */}
          {(isCourierRole || isAndroidNative) && (
            <div
              className={`rounded-xl border p-4 space-y-2.5 ${
                batteryReady
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/15'
                  : 'border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/20'
              }`}
            >
              <div className="flex items-start gap-3">
                <BatteryCharging
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    batteryReady ? 'text-emerald-600' : 'text-red-600'
                  }`}
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-xs sm:text-sm font-bold flex flex-wrap items-center gap-2">
                    <span>
                      {isCourierRole ? '04.' : '03.'} Bateria Sem Restrições (Não Restringir o App)
                    </span>
                    <span
                      className={`text-[11px] font-semibold ${
                        batteryReady
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {isAndroidNative
                        ? batteryReady
                          ? 'Liberado · Sem otimização'
                          : 'Otimização de bateria ativa'
                        : 'Recomendação do navegador'}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
                    {isAndroidNative
                      ? 'Evita que Motorola, Samsung ou Xiaomi coloque o app em modo soneca e corte o toque ou o GPS com a tela apagada.'
                      : platform === 'android'
                      ? 'Nas configurações do celular → Aplicativos → Chrome (ou Motoboy) → Bateria, deixe em "Sem restrições".'
                      : platform === 'ios'
                      ? 'No iPhone, ative Notificações "Sensível ao Tempo" e instale o app na Tela Inicial.'
                      : 'Evite ativar economia extrema de energia no navegador para manter o recebimento instantâneo.'}
                  </p>
                </div>
              </div>

              {isAndroidNative ? (
                <>
                  <div className="flex flex-wrap gap-2 pt-0.5">
                    <button
                      type="button"
                      disabled={busyAction === 'battery' || busyAction === 'all'}
                      onClick={handleRequestBatteryExemption}
                      className={`flex-1 min-w-[180px] min-h-[42px] px-3 py-2 rounded-lg text-xs font-bold transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-1.5 ${
                        batteryReady
                          ? 'bg-emerald-600 text-white'
                          : 'bg-orange-600 hover:bg-orange-700 text-white'
                      }`}
                    >
                      <BatteryCharging className="w-3.5 h-3.5" />
                      {batteryReady
                        ? 'Bateria Sem Restrições OK'
                        : 'Desativar Otimização de Bateria'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        openManufacturerBatterySettings().catch(() => {});
                        scheduleFollowUpChecks();
                      }}
                      className="min-h-[42px] px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      Ajuste {nativeInfo?.rawManufacturer || 'Aparelho'}
                    </button>
                    {nativeInfo && nativeInfo.sdkInt >= 31 && nativeInfo.exactAlarmsAllowed === false && (
                      <button
                        type="button"
                        onClick={async () => {
                          await openNativeExactAlarmSettings();
                          await refreshStatuses();
                        }}
                        className="min-h-[42px] px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                      >
                        <Bell className="w-3.5 h-3.5" />
                        Liberar Alarmes Exatos
                      </button>
                    )}
                  </div>

                  {nativeInfo?.backgroundRestricted && (
                    <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 p-2.5 text-[11px] font-semibold text-red-900 dark:text-red-200">
                      ⚠️ Este aparelho está com restrição de execução em 2º plano ativa para o app. Toque em &ldquo;Ajuste {nativeInfo.rawManufacturer || 'Aparelho'}&rdquo; e mude Bateria para <strong>Irrestrito</strong>.
                    </div>
                  )}

                  {(() => {
                    const guide = getManufacturerGuide(
                      nativeInfo?.manufacturer || 'generic'
                    );
                    return (
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white/90 dark:bg-zinc-900/80 p-2.5 text-[11px] space-y-1 text-zinc-700 dark:text-zinc-300">
                        <div className="font-bold">{guide.title}</div>
                        <ul className="list-disc pl-4 space-y-0.5">
                          {guide.steps.map((s) => (
                            <li key={s}>{s}</li>
                          ))}
                        </ul>
                      </div>
                    );
                  })()}
                </>
              ) : (
                !standalone &&
                canInstallNatively && (
                  <button
                    type="button"
                    onClick={() => promptInstall()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Instalar App na Tela Inicial
                  </button>
                )
              )}
            </div>
          )}

          {/* Optional GPS card for Clients */}
          {isClientRole && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4 space-y-2">
              <div className="flex items-start gap-3">
                <MapPin
                  className={`w-4 h-4 mt-0.5 shrink-0 ${
                    locPermStatus.foreground ? 'text-emerald-600' : 'text-blue-600'
                  }`}
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-xs sm:text-sm font-bold flex flex-wrap items-center gap-2">
                    <span>{isAndroidNative ? '04.' : '03.'} Localização GPS (Opcional)</span>
                    <span className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                      {locPermStatus.foreground ? 'Ativa' : 'Opcional para preencher endereço'}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400">
                    Ajuda a preencher seu ponto de coleta rapidamente ao pedir corridas.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyAction === 'loc_fg'}
                  onClick={handleRequestLocationForeground}
                  className={`px-3 py-2 rounded-lg text-xs font-bold shrink-0 transition-colors ${
                    locPermStatus.foreground
                      ? 'bg-emerald-600 text-white'
                      : 'bg-blue-600 hover:bg-blue-700 text-white'
                  }`}
                >
                  {locPermStatus.foreground ? 'Ativa' : 'Ativar'}
                </button>
              </div>
              {locActionMsg && (
                <p className="text-xs font-medium text-blue-700 dark:text-blue-300">{locActionMsg}</p>
              )}
            </div>
          )}

          {feedback && (
            <div className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-3.5 py-2.5 text-xs font-medium text-emerald-900 dark:text-emerald-200">
              {feedback}
            </div>
          )}

          {/* Foreground + Locked-Screen Test Section */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-zinc-900 dark:text-zinc-100">
              <Smartphone className="w-4 h-4 text-orange-600 shrink-0" />
              <span>Testar Notificação e Som (Tela Ligada e Tela Apagada)</span>
            </div>

            {testStatus && (
              <div className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-3 py-2 text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                {testStatus}
              </div>
            )}

            {testError && (
              <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-3 py-2 text-xs font-medium text-red-900 dark:text-red-200 flex items-start gap-2">
                <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{testError}</span>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleTestForeground}
                className="flex-1 min-w-[140px] min-h-[40px] px-3 py-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 hover:bg-zinc-800 dark:hover:bg-zinc-200 text-white dark:text-zinc-900 text-xs font-bold transition-colors"
              >
                Testar Agora (1º Plano)
              </button>
              <button
                type="button"
                onClick={handleTestLockedScreenPush}
                disabled={busyAction === 'testPush'}
                className={`flex-1 min-w-[180px] min-h-[40px] px-3 py-2 rounded-lg text-white text-xs font-bold transition-colors disabled:opacity-60 ${
                  countdownSec && countdownSec > 0
                    ? 'bg-red-600 hover:bg-red-700 animate-pulse'
                    : 'bg-orange-600 hover:bg-orange-700'
                }`}
              >
                {busyAction === 'testPush'
                  ? 'Preparando...'
                  : countdownSec && countdownSec > 0
                  ? `Bloqueie a tela! Tocando em ${countdownSec}s...`
                  : countdownSec === 0
                  ? 'Disparado! Testar de novo (10s)'
                  : 'Testar com Tela Desligada (10s)'}
              </button>
            </div>

            {onOpenAudioCenter && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenAudioCenter();
                }}
                className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 text-xs font-bold hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                Configurar Volume, Repetições e Áudio em 2º Plano
              </button>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
            {allRequiredGranted
              ? 'Todas as autorizações liberadas!'
              : allResolved
              ? 'Preferências salvas!'
              : 'Libere os itens acima para operar sem falhas'}
          </span>
          <button
            type="button"
            onClick={handleDismissOrFinish}
            className={`min-h-[40px] px-4 py-2 rounded-lg text-xs font-bold transition-colors ${
              allRequiredGranted || allResolved
                ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-300 dark:hover:bg-zinc-700'
            }`}
          >
            {allRequiredGranted || allResolved ? 'Concluir e Ir para o App' : 'Fechar por enquanto'}
          </button>
        </div>
      </div>
    </div>
  );
}
