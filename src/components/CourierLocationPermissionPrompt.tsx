import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BatteryCharging,
  MapPin,
  Navigation,
  Settings,
} from 'lucide-react';
import { isPermissionsOnboardingCompleted } from '../utils/audio';
import {
  getNativeDeviceInfo,
  getNativeLocationPermissionStatus,
  getNativePlatform,
  isNativeApp,
  openManufacturerBatterySettings,
  openNativeBatteryOptimization,
  requestNativeBackgroundLocation,
  requestNativeForegroundLocation,
  subscribeNativeLocationPermissionChanges,
} from '../utils/nativeBridge';

interface CourierLocationPermissionPromptProps {
  userId: number;
  isOnline?: boolean;
  suppressModal?: boolean;
  onLocationGranted?: () => void;
  onOpenFullPermissions?: () => void;
}

type WebGeoState = 'granted' | 'prompt' | 'denied' | 'unknown';

interface LocationPermState {
  checked: boolean;
  foreground: boolean;
  background: boolean;
  ignoringBattery: boolean;
  rawManufacturer: string;
  webState: WebGeoState;
}

export default function CourierLocationPermissionPrompt({
  userId,
  suppressModal = false,
  onLocationGranted,
  onOpenFullPermissions,
}: CourierLocationPermissionPromptProps) {
  const isAndroidNative = isNativeApp() && getNativePlatform() === 'android';
  const [state, setState] = useState<LocationPermState>({
    checked: false,
    foreground: false,
    background: false,
    ignoringBattery: !isAndroidNative,
    rawManufacturer: '',
    webState: 'unknown',
  });
  const [busy, setBusy] = useState(false);
  const [helperMsg, setHelperMsg] = useState('');
  const grantedNotifiedRef = useRef(false);
  const onLocationGrantedRef = useRef(onLocationGranted);
  onLocationGrantedRef.current = onLocationGranted;

  const isLocationReady = isAndroidNative
    ? state.foreground && state.background
    : state.foreground;
  const isFullyReady = isAndroidNative
    ? state.foreground && state.background && state.ignoringBattery
    : state.foreground;

  const refreshPermissionState = useCallback(async () => {
    if (isAndroidNative) {
      const [nativeStatus, devInfo] = await Promise.all([
        getNativeLocationPermissionStatus(),
        getNativeDeviceInfo(true),
      ]);
      if (nativeStatus || devInfo) {
        const fg = Boolean(
          nativeStatus?.foregroundGranted ?? devInfo?.locationForegroundGranted
        );
        const bg = Boolean(
          nativeStatus?.backgroundGranted ?? devInfo?.locationBackgroundGranted
        );
        const ignoringBatt =
          typeof nativeStatus?.ignoringBatteryOptimizations === 'boolean'
            ? nativeStatus.ignoringBatteryOptimizations
            : Boolean(devInfo?.ignoringBatteryOptimizations);
        setState({
          checked: true,
          foreground: fg,
          background: bg,
          ignoringBattery: ignoringBatt,
          rawManufacturer: devInfo?.rawManufacturer || '',
          webState: fg ? 'granted' : 'prompt',
        });
        return;
      }
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setState({
        checked: true,
        foreground: false,
        background: false,
        ignoringBattery: true,
        rawManufacturer: '',
        webState: 'denied',
      });
      return;
    }

    if (navigator.permissions?.query) {
      try {
        const res = await navigator.permissions.query({
          name: 'geolocation' as PermissionName,
        });
        const st: WebGeoState =
          res.state === 'granted' || res.state === 'denied' || res.state === 'prompt'
            ? res.state
            : 'unknown';
        setState((prev) => ({
          ...prev,
          checked: true,
          foreground: st === 'granted',
          background: st === 'granted',
          ignoringBattery: true,
          webState: st,
        }));
        return;
      } catch {
        // Permissions API not supported for geolocation in some WebViews/Safari
      }
    }

    setState((prev) => ({
      ...prev,
      checked: true,
      ignoringBattery: true,
      webState: prev.foreground ? 'granted' : 'prompt',
    }));
  }, [isAndroidNative]);

  useEffect(() => {
    refreshPermissionState().catch(() => {});

    const unsubNative = subscribeNativeLocationPermissionChanges((nativeStatus) => {
      setState((prev) => ({
        ...prev,
        checked: true,
        foreground: Boolean(nativeStatus.foregroundGranted),
        background: Boolean(nativeStatus.backgroundGranted),
        ...(typeof nativeStatus.ignoringBatteryOptimizations === 'boolean'
          ? { ignoringBattery: nativeStatus.ignoringBatteryOptimizations }
          : {}),
        webState: nativeStatus.foregroundGranted ? 'granted' : 'prompt',
      }));
      if (isAndroidNative) {
        refreshPermissionState().catch(() => {});
      }
    });

    let permStatusObj: PermissionStatus | null = null;
    const handlePermChange = () => {
      if (!permStatusObj) return;
      const st: WebGeoState =
        permStatusObj.state === 'granted' ||
        permStatusObj.state === 'denied' ||
        permStatusObj.state === 'prompt'
          ? permStatusObj.state
          : 'unknown';
      setState((prev) => ({
        ...prev,
        checked: true,
        foreground: st === 'granted',
        background: st === 'granted',
        webState: st,
      }));
    };
    if (!isAndroidNative && typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' as PermissionName })
        .then((ps) => {
          permStatusObj = ps;
          if (typeof ps.addEventListener === 'function') {
            ps.addEventListener('change', handlePermChange);
          } else {
            ps.onchange = handlePermChange;
          }
        })
        .catch(() => {});
    }

    const onFocusOrVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshPermissionState().catch(() => {});
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      unsubNative();
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      if (permStatusObj) {
        if (typeof permStatusObj.removeEventListener === 'function') {
          permStatusObj.removeEventListener('change', handlePermChange);
        } else {
          permStatusObj.onchange = null;
        }
      }
    };
  }, [isAndroidNative, refreshPermissionState]);

  // Trigger fresh GPS push the moment foreground+background are granted
  useEffect(() => {
    if (!state.checked) return;
    if (isLocationReady) {
      if (!grantedNotifiedRef.current) {
        grantedNotifiedRef.current = true;
        onLocationGrantedRef.current?.();
      }
    } else {
      grantedNotifiedRef.current = false;
    }
    if (isFullyReady) {
      setHelperMsg('');
    }
  }, [state.checked, isLocationReady, isFullyReady]);

  const scheduleFollowUpChecks = () => {
    window.setTimeout(() => refreshPermissionState().catch(() => {}), 700);
    window.setTimeout(() => refreshPermissionState().catch(() => {}), 1800);
    window.setTimeout(() => refreshPermissionState().catch(() => {}), 3500);
  };

  const handleRequestForeground = async () => {
    setBusy(true);
    setHelperMsg('');
    try {
      if (isAndroidNative) {
        const res = await requestNativeForegroundLocation();
        setState((prev) => ({
          ...prev,
          foreground: Boolean(res.foregroundGranted),
          background: Boolean(res.backgroundGranted),
        }));
        if (res.foregroundGranted && !res.backgroundGranted) {
          setHelperMsg('1º plano liberado! Agora toque em "2. Permitir o Tempo Todo (2º Plano)".');
        } else if (!res.foregroundGranted) {
          setHelperMsg('Selecione "Durante o uso do app" e depois libere o 2º plano.');
        }
        scheduleFollowUpChecks();
      } else {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
          setHelperMsg('Seu navegador não suporta localização GPS.');
          return;
        }
        await new Promise<void>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            () => {
              setState((prev) => ({
                ...prev,
                checked: true,
                foreground: true,
                background: true,
                webState: 'granted',
              }));
              setHelperMsg('');
              resolve();
            },
            (err) => {
              if (err.code === 1) {
                setState((prev) => ({
                  ...prev,
                  checked: true,
                  foreground: false,
                  background: false,
                  webState: 'denied',
                }));
                setHelperMsg(
                  'A localização está bloqueada no navegador. Libere no cadeado ao lado do endereço do site.'
                );
              } else {
                setHelperMsg('Ligue o GPS nas configurações rápidas do aparelho e toque novamente.');
              }
              resolve();
            },
            { enableHighAccuracy: true, timeout: 10000 }
          );
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRequestBackground = async () => {
    setBusy(true);
    setHelperMsg('');
    try {
      const res = await requestNativeBackgroundLocation();
      setState((prev) => ({
        ...prev,
        foreground: Boolean(res.foregroundGranted),
        background: Boolean(res.backgroundGranted),
      }));
      if (res.backgroundGranted) {
        setHelperMsg(
          !state.ignoringBattery
            ? '2º plano liberado! Agora toque em "3. Bateria Sem Restrições".'
            : ''
        );
      } else if (res.openedSettings) {
        setHelperMsg(
          'Em Permissões → Localização, selecione "Permitir o tempo todo" e volte para o app.'
        );
      }
      scheduleFollowUpChecks();
    } finally {
      setBusy(false);
    }
  };

  const handleRequestBattery = async () => {
    setBusy(true);
    setHelperMsg('');
    try {
      const res = await openNativeBatteryOptimization();
      setState((prev) => ({
        ...prev,
        ignoringBattery: Boolean(res.ignoringBatteryOptimizations),
      }));
      if (!res.ignoringBatteryOptimizations) {
        setHelperMsg('Selecione "Permitir" ou "Sem restrições" para não congelar o GPS.');
      }
      scheduleFollowUpChecks();
    } finally {
      setBusy(false);
    }
  };

  const handlePrimaryAction = async () => {
    if (isAndroidNative) {
      if (!state.foreground) {
        await handleRequestForeground();
      } else if (!state.background) {
        await handleRequestBackground();
      } else if (!state.ignoringBattery) {
        await handleRequestBattery();
      }
    } else {
      await handleRequestForeground();
    }
  };

  // Never show duplicate cards while full onboarding modal is active or before onboarding completed unless OS revoked something
  if (!state.checked || isFullyReady || suppressModal || !isPermissionsOnboardingCompleted(userId)) {
    return null;
  }

  return (
    <div className="rounded-xl border border-amber-400 dark:border-amber-600 bg-amber-50 dark:bg-amber-950/50 p-3.5 sm:p-4 shadow-sm space-y-2.5">
      <div className="flex items-start gap-3">
        <div className="p-2 rounded-xl bg-amber-500 text-white shrink-0">
          <MapPin className="w-5 h-5" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-sm font-extrabold text-amber-950 dark:text-amber-100 leading-snug">
            Localização (1º e 2º Plano){isAndroidNative ? ' e Bateria Sem Restrições' : ''} pendentes
          </div>
          <p className="text-xs text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
            Para sua moto atualizar em tempo real no mapa com a tela apagada, mantenha{' '}
            <strong>Localização &ldquo;Permitir o tempo todo&rdquo;</strong>
            {isAndroidNative ? ' e bateria irrestrita.' : '.'}
          </p>

          {isAndroidNative && (
            <div className="text-[11px] font-semibold text-amber-900 dark:text-amber-200 flex flex-wrap gap-x-2 gap-y-0.5">
              <span>{state.foreground ? '1º Plano OK' : '1º Plano pendente'}</span>
              <span aria-hidden="true">·</span>
              <span>{state.background ? '2º Plano OK' : '2º Plano pendente'}</span>
              <span aria-hidden="true">·</span>
              <span>{state.ignoringBattery ? 'Bateria Irrestrita OK' : 'Otimização de Bateria ativa'}</span>
            </div>
          )}

          {helperMsg && (
            <p className="text-xs font-semibold text-blue-800 dark:text-blue-300 pt-0.5">
              {helperMsg}
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={handlePrimaryAction}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-extrabold shadow-sm transition-colors disabled:opacity-60"
        >
          <Navigation className="w-4 h-4" />
          {busy
            ? 'Abrindo...'
            : !isAndroidNative
            ? state.webState === 'denied'
              ? 'Liberar Localização no Navegador'
              : 'Confirmar Localização Agora'
            : !state.foreground
            ? '1. Permitir GPS (1º Plano)'
            : !state.background
            ? '2. Permitir o Tempo Todo (2º Plano)'
            : '3. Desativar Otimização de Bateria'}
        </button>

        {onOpenFullPermissions && (
          <button
            type="button"
            onClick={onOpenFullPermissions}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-amber-400 dark:border-amber-700 bg-white dark:bg-zinc-900 text-amber-900 dark:text-amber-200 text-xs font-bold hover:bg-amber-100/60 dark:hover:bg-amber-950/60 transition-colors"
          >
            Abrir Tela de Permissões
          </button>
        )}

        {isAndroidNative && !state.ignoringBattery && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              openManufacturerBatterySettings().catch(() => {});
              scheduleFollowUpChecks();
            }}
            className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-60"
          >
            <Settings className="w-3.5 h-3.5" />
            <BatteryCharging className="w-3.5 h-3.5" />
            Bateria {state.rawManufacturer || 'Aparelho'}
          </button>
        )}
      </div>
    </div>
  );
}
