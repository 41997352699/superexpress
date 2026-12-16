import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
  type MouseEvent,
} from 'react';
import {
  AlertTriangle,
  BarChart3,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  ExternalLink,
  Headphones,
  HelpCircle,
  MapPin,
  MessageCircle,
  Moon,
  Navigation,
  Phone,
  RefreshCw,
  RotateCcw,
  Route,
  Save,
  ShieldCheck,
  Siren,
  Star,
  Sun,
  UserCog,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../utils/api';
import SearchableSelect from './SearchableSelect';
import {
  buildMultiStopGoogleMapsUrl,
  buildSingleStopGoogleMapsUrl,
  buildSingleStopWazeUrl,
  computeCombinedRoute,
  formatCurrency,
  formatDateTime,
  formatDurationMinutes,
  formatPaymentMethodLabel,
  formatStopAddressForGps,
  haversineKm,
  isFakeOrPlaceholderCoord,
} from '../utils/geo';
import { compressImageFile } from '../utils/imageCompress';
import { isNetworkOfflineError, queueOfflineAction } from '../utils/offlineQueue';
import {
  MAIN_RINGTONE_NAME,
  clearPersonalCustomRingtone,
  dismissOrderNotifications,
  getActiveRingtoneSummary,
  playEmergencySiren,
  playNewOrderVoiceAlert,
  playPrioritySirenAlert,
  savePersonalCustomRingtone,
  stopAllAlertSounds,
  subscribeRingtoneChanges,
  unlockAudioContext,
} from '../utils/audio';
import {
  getNativeBatteryStatus,
  getNativeCurrentLocation,
  isNativeApp,
  startNativeRideTracking,
  startNativeStandbyService,
  stopNativeRideTracking,
  stopNativeStandbyService,
  subscribeNativeBatteryChanges,
  subscribeNativeLocationUpdates,
} from '../utils/nativeBridge';
import OsmMap from './OsmMap';
import { useChatMenuBadgeCount, useSeenTokenCounts } from '../utils/menuSeen';
import AudioFilePicker from './AudioFilePicker';
import ChatPanel from './ChatPanel';
import CourierLocationPermissionPrompt from './CourierLocationPermissionPrompt';
import NoticesBanner from './NoticesBanner';
import SignaturePad from './SignaturePad';
import type {
  AppSettings,
  ChatMessage,
  ChatThread,
  Notice,
  OptimizedRouteResult,
  Order,
  OrderHistoryEvent,
  UserProfile,
  ZoneSummary,
} from '../types';

interface CourierDashboardProps {
  user: UserProfile;
  settings?: AppSettings;
  dark?: boolean;
  onToggleDark?: () => void;
  onToggleCourierOnline?: () => void;
  togglingOnline?: boolean;
  onUserUpdated?: (u: UserProfile) => void;
  orders: Order[];
  history: OrderHistoryEvent[];
  notices: Notice[];
  chatThreads: ChatThread[];
  latestIncomingMessage: { thread_key: string; message: ChatMessage } | null;
  latestDeletedMessage?: { thread_key: string; message_id: number } | null;
  onRefreshChatThreads: () => Promise<void>;
  focusedOrderId: number | null;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onClearFocusOrder: () => void;
  onRefresh: () => Promise<void>;
  onMarkNoticeRead: (id: number) => void;
  onOpenPermissions?: () => void;
  permissionsNeedsAttention?: boolean;
  onOpenAudioCenter?: () => void;
  onSendLocationWs?: (payload: {
    lat: number;
    lng: number;
    heading?: number | null;
    speed?: number | null;
    battery_level?: number | null;
    fix_at_ms?: number | null;
    fix_age_ms?: number | null;
  }) => boolean;
}

type CourierTab = 'active' | 'finished' | 'stats' | 'profile' | 'chat';

const REFUSAL_PRESETS = [
  'Valor não compensa',
  'Muito longe',
  'Fora da minha região',
  'Em pausa / Almoço',
  'Outro',
] as const;

function isSuspiciousGenericCentroPin(
  lat: number | null | undefined,
  lng: number | null | undefined,
  neighborhood: string | null | undefined,
  address?: string | null
): boolean {
  return isFakeOrPlaceholderCoord(
    lat,
    lng,
    neighborhood,
    Boolean((address || '').trim().length >= 3)
  );
}

function formatMmSs(elapsedMs: number): string {
  const totalSec = Math.max(0, Math.floor(elapsedMs / 1000));
  const mm = Math.floor(totalSec / 60);
  const ss = totalSec % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

function getLocalDateKey(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export default function CourierDashboard({
  user,
  settings,
  dark,
  onToggleDark,
  onToggleCourierOnline,
  togglingOnline,
  onUserUpdated,
  orders,
  history,
  notices,
  chatThreads,
  latestIncomingMessage,
  latestDeletedMessage,
  onRefreshChatThreads,
  focusedOrderId,
  soundEnabled,
  onToggleSound,
  onClearFocusOrder,
  onRefresh,
  onMarkNoticeRead,
  onOpenPermissions,
  permissionsNeedsAttention,
  onOpenAudioCenter,
  onSendLocationWs,
}: CourierDashboardProps) {
  const [tab, setTab] = useState<CourierTab>('active');
  const [preferredChatThreadKey, setPreferredChatThreadKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [zonesList, setZonesList] = useState<ZoneSummary[]>([]);

  // Refusal modal state
  const [rejectingOrder, setRejectingOrder] = useState<Order | null>(null);
  const [rejectReasonChoice, setRejectReasonChoice] = useState<string>('Valor não compensa');
  const [rejectReasonCustom, setRejectReasonCustom] = useState('');
  const [submittingReject, setSubmittingReject] = useState(false);

  // Help / Emergency modal state
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [helpOrder, setHelpOrder] = useState<Order | null>(null);
  const [helpNote, setHelpNote] = useState('');
  const [sendingHelp, setSendingHelp] = useState(false);

  // Modo Guidão (extra-large typography & touch targets for motorcycle mount)
  const [handlebarMode, setHandlebarMode] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('se_courier_handlebar_mode') === '1';
    } catch {
      return false;
    }
  });

  const toggleHandlebarMode = () => {
    setHandlebarMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('se_courier_handlebar_mode', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // Profile / Zone settings form
  const [profName, setProfName] = useState(user.full_name || '');
  const [profPhone, setProfPhone] = useState(user.phone || '');
  const [profPlate, setProfPlate] = useState(user.plate || '');
  const [profVehicle, setProfVehicle] = useState(user.vehicle_model || '');
  const [profPixKey, setProfPixKey] = useState(user.pix_key || '');
  const [profPhotoData, setProfPhotoData] = useState(user.photo_data || '');
  const [profZoneId, setProfZoneId] = useState<string>(
    user.assigned_zone_id ? String(user.assigned_zone_id) : ''
  );
  const [profRestrictZone, setProfRestrictZone] = useState<boolean>(
    user.restrict_to_assigned_zone === 1
  );
  const [profCurrentPassword, setProfCurrentPassword] = useState('');
  const [profNewPassword, setProfNewPassword] = useState('');
  const [profConfirmPassword, setProfConfirmPassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingCourierRingtone, setUploadingCourierRingtone] = useState(false);
  const [, setRingtoneTick] = useState(0);

  useEffect(() => {
    return subscribeRingtoneChanges(() => setRingtoneTick((t) => t + 1));
  }, []);

  // Delivery proof modal (in-app camera — never saves to phone gallery)
  const [deliveringOrder, setDeliveringOrder] = useState<Order | null>(null);
  const [receiverName, setReceiverName] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [photoData, setPhotoData] = useState('');
  const [signatureData, setSignatureData] = useState('');
  const [togglingStopKey, setTogglingStopKey] = useState<string | null>(null);
  const [submittingProof, setSubmittingProof] = useState(false);
  const [confirmFinishDelivery, setConfirmFinishDelivery] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraErr, setCameraErr] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastGpsSentRef = useRef<{ lat: number; lng: number; at: number } | null>(null);
  const lastHttpLocationSentAtRef = useRef<number>(0);
  const ensuredPinOrderIdsRef = useRef<Set<number>>(new Set());
  const [navLoadingKey, setNavLoadingKey] = useState<string | null>(null);
  const [loadingFocusedOrder, setLoadingFocusedOrder] = useState(false);
  const [focusUnavailableOrderId, setFocusUnavailableOrderId] = useState<number | null>(null);
  const userRef = useRef(user);
  userRef.current = user;
  const onUserUpdatedRef = useRef(onUserUpdated);
  onUserUpdatedRef.current = onUserUpdated;
  const latestBatteryRef = useRef<number | null>(
    typeof user.battery_level === 'number' && Number.isFinite(user.battery_level)
      ? user.battery_level
      : null
  );

  useEffect(() => {
    let cancelled = false;
    let webBattery: any = null;

    getNativeBatteryStatus()
      .then((bat) => {
        if (!cancelled && bat && Number.isFinite(bat.level)) {
          latestBatteryRef.current = bat.level;
        }
      })
      .catch(() => {});

    const unsubNative = subscribeNativeBatteryChanges((info) => {
      if (!cancelled && Number.isFinite(info.level)) {
        latestBatteryRef.current = info.level;
      }
    });

    const onWebBattery = () => {
      if (!cancelled && webBattery && typeof webBattery.level === 'number') {
        latestBatteryRef.current = Math.max(
          0,
          Math.min(100, Math.round(Number(webBattery.level) * 100))
        );
      }
    };

    const navAny = typeof navigator !== 'undefined' ? (navigator as any) : null;
    if (navAny && typeof navAny.getBattery === 'function') {
      navAny
        .getBattery()
        .then((b: any) => {
          if (cancelled || !b) return;
          webBattery = b;
          onWebBattery();
          if (typeof b.addEventListener === 'function') {
            b.addEventListener('levelchange', onWebBattery);
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      unsubNative();
      if (webBattery && typeof webBattery.removeEventListener === 'function') {
        webBattery.removeEventListener('levelchange', onWebBattery);
      }
    };
  }, []);

  const hasWaitingOrdersForTicker = orders.some((o) => o.status === 'waiting');

  useEffect(() => {
    if (!hasWaitingOrdersForTicker) return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [hasWaitingOrdersForTicker]);

  useEffect(() => {
    apiFetch<{ zones: ZoneSummary[] }>('/api/zones/names')
      .then((res) => {
        if (Array.isArray(res?.zones)) setZonesList(res.zones);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setProfName(user.full_name || '');
    setProfPhone(user.phone || '');
    setProfPlate(user.plate || '');
    setProfVehicle(user.vehicle_model || '');
    setProfPixKey(user.pix_key || '');
    setProfPhotoData(user.photo_data || '');
    setProfZoneId(user.assigned_zone_id ? String(user.assigned_zone_id) : '');
    setProfRestrictZone(user.restrict_to_assigned_zone === 1);
  }, [
    user.full_name,
    user.phone,
    user.plate,
    user.vehicle_model,
    user.pix_key,
    user.photo_data,
    user.assigned_zone_id,
    user.restrict_to_assigned_zone,
  ]);

  const waitingOrders = orders.filter((o) => o.status === 'waiting');
  const viewedOrderIdsRef = useRef<Set<number>>(new Set());
  const waitingOrderIdsKey = waitingOrders.map((o) => o.id).join(',');

  useEffect(() => {
    if (!waitingOrderIdsKey) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const ids = waitingOrderIdsKey
      .split(',')
      .map((s) => Number(s))
      .filter((id) => Number.isInteger(id) && id > 0);
    for (const id of ids) {
      if (viewedOrderIdsRef.current.has(id)) continue;
      viewedOrderIdsRef.current.add(id);
      apiFetch(`/api/orders/${id}/view`, { method: 'POST' }).catch(() => {
        viewedOrderIdsRef.current.delete(id);
      });
    }
  }, [waitingOrderIdsKey]);

  useEffect(() => {
    if (focusedOrderId == null) {
      setLoadingFocusedOrder(false);
      setFocusUnavailableOrderId(null);
      return;
    }
    setTab('active');
    const found = orders.find((o) => o.id === focusedOrderId);
    if (found) {
      setLoadingFocusedOrder(false);
      setFocusUnavailableOrderId(null);
      const isMyActive =
        found.courier_id === user.id &&
        (found.status === 'accepted' || found.status === 'collected' || found.status === 'in_transit');
      if (isMyActive) {
        requestAnimationFrame(() => {
          document
            .getElementById(`courier-order-${focusedOrderId}`)
            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      }
      return;
    }

    let cancelled = false;
    setLoadingFocusedOrder(true);
    setFocusUnavailableOrderId(null);
    onRefresh()
      .catch(() => {})
      .finally(() => {
        if (cancelled) return;
        setLoadingFocusedOrder(false);
        setFocusUnavailableOrderId(focusedOrderId);
      });
    return () => {
      cancelled = true;
    };
  }, [focusedOrderId]);

  const myActiveOrders = orders.filter(
    (o) =>
      o.courier_id === user.id &&
      (o.status === 'accepted' || o.status === 'collected' || o.status === 'in_transit')
  );
  const finishedOrders = orders.filter(
    (o) => o.courier_id === user.id && o.status === 'delivered'
  );
  const courierHistoryOrders = orders.filter(
    (o) =>
      o.courier_id === user.id &&
      (o.status === 'accepted' ||
        o.status === 'collected' ||
        o.status === 'in_transit' ||
        o.status === 'delivered')
  );

  const onSendLocationWsRef = useRef(onSendLocationWs);
  onSendLocationWsRef.current = onSendLocationWs;
  const hasActiveRideGps = myActiveOrders.length > 0;
  const hasActiveRideGpsRef = useRef(hasActiveRideGps);
  hasActiveRideGpsRef.current = hasActiveRideGps;
  const isOnlineRef = useRef(user.is_online === 1);
  isOnlineRef.current = user.is_online === 1;

  const postCourierLocation = (
    lat: number,
    lng: number,
    force = false,
    meta?: { heading?: number | null; speed?: number | null; fixAtMs?: number | null; fixAgeMs?: number | null }
  ) => {
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180 ||
      (lat === 0 && lng === 0)
    ) {
      return;
    }
    const now = Date.now();
    const fixAtMs =
      meta?.fixAtMs != null && Number.isFinite(meta.fixAtMs) && meta.fixAtMs > 0
        ? meta.fixAtMs
        : now;
    const fixAgeMs =
      meta?.fixAgeMs != null && Number.isFinite(meta.fixAgeMs) && meta.fixAgeMs >= 0
        ? meta.fixAgeMs
        : Math.max(0, now - fixAtMs);
    // Reject genuinely stale cached fixes (> 120s old)
    if (fixAgeMs > 120_000) {
      return;
    }

    const prev = lastGpsSentRef.current;
    const onActiveRide = hasActiveRideGpsRef.current;
    const isOnlineNow = isOnlineRef.current;
    // Fast real-time cadence: 3s/3m during active rides, 3.5s/4m when moving online
    const minIntervalMs = onActiveRide ? 3000 : isOnlineNow ? 3500 : 8000;
    const minMovedKm = onActiveRide ? 0.003 : isOnlineNow ? 0.004 : 0.012;
    const heartbeatMs = onActiveRide ? 5000 : isOnlineNow ? 8000 : 25000;

    if (!force && prev) {
      const elapsed = now - prev.at;
      const movedKm = haversineKm(prev.lat, prev.lng, lat, lng);
      if (elapsed < minIntervalMs || (movedKm < minMovedKm && elapsed < heartbeatMs)) {
        return;
      }
    }
    lastGpsSentRef.current = { lat, lng, at: now };
    const battLvl = latestBatteryRef.current;
    const nowIso = new Date(now).toISOString();
    const heading =
      meta?.heading != null && Number.isFinite(meta.heading) ? meta.heading : null;
    const speed =
      meta?.speed != null && Number.isFinite(meta.speed) ? meta.speed : null;

    onUserUpdatedRef.current?.({
      ...userRef.current,
      lat,
      lng,
      location_updated_at: nowIso,
      ...(battLvl != null
        ? { battery_level: battLvl, battery_updated_at: nowIso }
        : {}),
    });

    const sentViaWs =
      onSendLocationWsRef.current?.({
        lat,
        lng,
        heading,
        speed,
        battery_level: battLvl,
        fix_at_ms: fixAtMs,
        fix_age_ms: fixAgeMs,
      }) ?? false;

    const needsHttpBackup =
      !sentViaWs || force || now - lastHttpLocationSentAtRef.current >= 9000;

    if (needsHttpBackup) {
      lastHttpLocationSentAtRef.current = now;
      apiFetch('/api/courier/location', {
        method: 'POST',
        body: JSON.stringify({
          lat,
          lng,
          fix_at_ms: fixAtMs,
          fix_age_ms: fixAgeMs,
          ...(heading != null ? { heading } : {}),
          ...(speed != null ? { speed } : {}),
          ...(battLvl != null ? { battery_level: battLvl } : {}),
          ...(force ? { force_persist: true } : {}),
        }),
      }).catch(() => {});
    }
  };

  const requestGpsFixWithFallback = (force = false) => {
    let nativeGotFresh = false;
    if (isNativeApp()) {
      getNativeCurrentLocation()
        .then((nativeLoc) => {
          if (nativeLoc) {
            nativeGotFresh = true;
            postCourierLocation(nativeLoc.lat, nativeLoc.lng, force, {
              heading: nativeLoc.heading,
              speed: nativeLoc.speed,
              fixAtMs: nativeLoc.fix_at_ms,
              fixAgeMs: nativeLoc.fix_age_ms,
            });
          }
        })
        .catch(() => {});
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (pos.timestamp && Date.now() - pos.timestamp > 120_000) return;
        postCourierLocation(pos.coords.latitude, pos.coords.longitude, force && !nativeGotFresh, {
          heading: pos.coords.heading,
          speed: pos.coords.speed,
          fixAtMs: pos.timestamp,
        });
      },
      () => {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (pos.timestamp && Date.now() - pos.timestamp > 120_000) return;
            postCourierLocation(
              pos.coords.latitude,
              pos.coords.longitude,
              force && !nativeGotFresh,
              {
                heading: pos.coords.heading,
                speed: pos.coords.speed,
                fixAtMs: pos.timestamp,
              }
            );
          },
          () => {},
          { enableHighAccuracy: false, maximumAge: 15000, timeout: 10000 }
        );
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );
  };

  // Automatic native Android background + foreground tracking ONLY while online or on an active ride
  const activeStatusesKey = myActiveOrders.map((o) => `${o.id}:${o.status}`).join('|');
  useEffect(() => {
    if (!isNativeApp()) return;
    if (hasActiveRideGps) {
      startNativeStandbyService({ userId: user.id, isOnline: user.is_online === 1 }).catch(() => {});
      startNativeRideTracking().catch(() => {});
    } else if (user.is_online === 1) {
      stopNativeRideTracking().catch(() => {});
      startNativeStandbyService({ userId: user.id, isOnline: true }).catch(() => {});
    } else {
      // Off-duty (offline / de folga): stop background GPS standby service so old/home locations do not keep streaming
      stopNativeRideTracking().catch(() => {});
      stopNativeStandbyService().catch(() => {});
    }
  }, [hasActiveRideGps, user.id, user.is_online]);

  // Automatic real-time GPS capture ONLY when courier is Online or on an active delivery
  useEffect(() => {
    if (user.is_online !== 1 && !hasActiveRideGps) {
      return;
    }

    const unsubNativeLoc = subscribeNativeLocationUpdates((loc) => {
      postCourierLocation(loc.lat, loc.lng, false, {
        heading: loc.heading,
        speed: loc.speed,
        fixAtMs: loc.fix_at_ms,
        fixAgeMs: loc.fix_age_ms,
      });
    });

    // Immediate fix when going online or starting ride tracking
    requestGpsFixWithFallback(true);

    let watchId: number | null = null;
    const registerGeoWatch = () => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) return;
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
      const sendPositionIfNeeded = (pos: GeolocationPosition) => {
        if (pos.timestamp && Date.now() - pos.timestamp > 120_000) return;
        postCourierLocation(pos.coords.latitude, pos.coords.longitude, false, {
          heading: pos.coords.heading,
          speed: pos.coords.speed,
          fixAtMs: pos.timestamp,
        });
      };
      watchId = navigator.geolocation.watchPosition(
        sendPositionIfNeeded,
        () => {
          requestGpsFixWithFallback(false);
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
      );
    };
    registerGeoWatch();

    const pollMs = hasActiveRideGps ? 3000 : 4000;
    const pollInterval = setInterval(() => {
      requestGpsFixWithFallback(false);
    }, pollMs);

    const onVisibilityOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        registerGeoWatch();
        requestGpsFixWithFallback(true);
      }
    };
    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);

    return () => {
      unsubNativeLoc();
      if (watchId !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchId);
      }
      clearInterval(pollInterval);
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    };
  }, [user.id, user.is_online, hasActiveRideGps]);

  useEffect(() => {
    if (hasActiveRideGps) {
      requestGpsFixWithFallback(true);
    }
  }, [activeStatusesKey]);

  useEffect(() => {
    return () => {
      stopNativeRideTracking().catch(() => {});
    };
  }, []);

  // Pre-verify pickup/delivery pins in background so Waze / Google Maps always receive exact coordinates
  const pinCheckOrdersKey = [...myActiveOrders, ...waitingOrders]
    .map(
      (o) =>
        `${o.id}:${o.pickup_lat ?? ''},${o.pickup_lng ?? ''}:${o.delivery_lat ?? ''},${o.delivery_lng ?? ''}`
    )
    .join('|');
  useEffect(() => {
    const candidates = [...myActiveOrders, ...waitingOrders].filter((o) => {
      if (ensuredPinOrderIdsRef.current.has(o.id)) return false;
      return (
        isSuspiciousGenericCentroPin(o.pickup_lat, o.pickup_lng, o.pickup_neighborhood, o.pickup_address) ||
        isSuspiciousGenericCentroPin(o.delivery_lat, o.delivery_lng, o.delivery_neighborhood, o.delivery_address)
      );
    });
    if (candidates.length === 0) return;

    let cancelled = false;
    (async () => {
      let anyUpdated = false;
      for (const ord of candidates) {
        if (cancelled) break;
        ensuredPinOrderIdsRef.current.add(ord.id);
        try {
          const res = await apiFetch<{ changed?: boolean; fixed?: boolean }>(`/api/orders/${ord.id}/ensure-pin`, {
            method: 'POST',
          });
          if (res?.changed || res?.fixed) anyUpdated = true;
        } catch {
          ensuredPinOrderIdsRef.current.delete(ord.id);
        }
      }
      if (!cancelled && anyUpdated) {
        onRefresh().catch(() => {});
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pinCheckOrdersKey]);

  const openExternalUrl = (url: string) => {
    if (typeof document === 'undefined') return;
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleOpenVerifiedNavigation = async (
    e: MouseEvent<HTMLAnchorElement>,
    o: Order,
    leg: 'pickup' | 'delivery',
    app: 'waze' | 'maps' | 'osm'
  ) => {
    const rawLat = leg === 'pickup' ? o.pickup_lat : o.delivery_lat;
    const rawLng = leg === 'pickup' ? o.pickup_lng : o.delivery_lng;
    const nb = leg === 'pickup' ? o.pickup_neighborhood : o.delivery_neighborhood;
    const addr = leg === 'pickup' ? o.pickup_address : o.delivery_address;
    const city = leg === 'pickup' ? o.pickup_city : o.delivery_city;

    if (!isSuspiciousGenericCentroPin(rawLat, rawLng, nb, addr)) {
      return; // Direct <a href> opens immediately with verified exact coordinates
    }

    e.preventDefault();
    const key = `${o.id}-${leg}-${app}`;
    setNavLoadingKey(key);
    let finalLat = rawLat;
    let finalLng = rawLng;
    try {
      const res = await apiFetch<{ changed?: boolean; fixed?: boolean; order?: Order }>(
        `/api/orders/${o.id}/ensure-pin`,
        { method: 'POST' }
      );
      if (res?.order) {
        finalLat = leg === 'pickup' ? res.order.pickup_lat : res.order.delivery_lat;
        finalLng = leg === 'pickup' ? res.order.pickup_lng : res.order.delivery_lng;
      }
      if (res?.changed || res?.fixed) {
        onRefresh().catch(() => {});
      }
    } catch {
      // Fallback below
    } finally {
      setNavLoadingKey(null);
    }

    const useAddressFallback = isSuspiciousGenericCentroPin(finalLat, finalLng, nb, addr);
    const fullQuery = encodeURIComponent(formatStopAddressForGps(addr, nb, city));
    let targetUrl = '';
    if (app === 'waze') {
      targetUrl =
        !useAddressFallback && finalLat != null && finalLng != null
          ? `https://waze.com/ul?ll=${finalLat},${finalLng}&navigate=yes`
          : `https://waze.com/ul?q=${fullQuery}&navigate=yes`;
    } else if (app === 'maps') {
      targetUrl =
        !useAddressFallback && finalLat != null && finalLng != null
          ? `https://www.google.com/maps/dir/?api=1&destination=${finalLat},${finalLng}&travelmode=driving&dir_action=navigate`
          : `https://www.google.com/maps/dir/?api=1&destination=${fullQuery}&travelmode=driving&dir_action=navigate`;
    } else {
      targetUrl =
        !useAddressFallback && finalLat != null && finalLng != null
          ? `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${courierLat}%2C${courierLng}%3B${finalLat}%2C${finalLng}`
          : `https://www.openstreetmap.org/search?query=${fullQuery}`;
    }
    openExternalUrl(targetUrl);
  };

  // Idle online GPS is now handled continuously by the unified live GPS watch effect above.

  const courierTabTokens = useMemo<Partial<Record<CourierTab, string[]>>>(
    () => ({
      active: [...waitingOrders, ...myActiveOrders].map(
        (o) => `o:${o.id}:${o.schedule_opened ? 1 : 0}`
      ),
      finished: courierHistoryOrders.map((o) => `f:${o.id}:${o.status}`),
    }),
    [waitingOrders, myActiveOrders, courierHistoryOrders]
  );

  const unseenCourierTabCounts = useSeenTokenCounts<CourierTab>(
    `motoboy_menu_seen_courier_${user.id}`,
    tab,
    courierTabTokens
  );
  const unseenChatCount = useChatMenuBadgeCount(
    `motoboy_chat_seen_courier_${user.id}`,
    tab === 'chat',
    chatThreads
  );

  const hasFullLock = myActiveOrders.some((o) => o.is_full === 1);

  const courierLat = user.lat ?? -25.4372;
  const courierLng = user.lng ?? -49.27;

  const fallbackCombinedRoute = useMemo<OptimizedRouteResult>(() => {
    if (myActiveOrders.length === 0) {
      return { stops: [], totalKm: 0, totalDurationSec: 0, source: 'haversine' };
    }
    const base = computeCombinedRoute(myActiveOrders, courierLat, courierLng);
    const roadKm = Number((base.totalKm * 1.32).toFixed(2));
    const estTotalSec = Math.round((roadKm / 28) * 3600);
    return {
      stops: base.stops,
      totalKm: roadKm,
      totalDurationSec: estTotalSec,
      source: 'haversine',
    };
  }, [myActiveOrders, courierLat, courierLng]);

  const [serverOptimizedRoute, setServerOptimizedRoute] = useState<OptimizedRouteResult | null>(null);
  const [optimizingRoute, setOptimizingRoute] = useState(false);
  const [routeRefreshNonce, setRouteRefreshNonce] = useState(0);
  const lastOptimizedOriginRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastOptimizedInputKeyRef = useRef<string>('');
  const lastOptimizedNonceRef = useRef<number>(0);

  const activeRouteInputKey = myActiveOrders
    .map(
      (o) =>
        `${o.id}:${o.status}:${o.has_return}:${o.pickup_lat ?? ''},${o.pickup_lng ?? ''}:${o.delivery_lat ?? ''},${o.delivery_lng ?? ''}`
    )
    .join('|');

  useEffect(() => {
    if (myActiveOrders.length < 2) {
      setServerOptimizedRoute(null);
      setOptimizingRoute(false);
      lastOptimizedOriginRef.current = null;
      lastOptimizedInputKeyRef.current = '';
      lastOptimizedNonceRef.current = routeRefreshNonce;
      return;
    }

    const prevOrigin = lastOptimizedOriginRef.current;
    const inputChanged = lastOptimizedInputKeyRef.current !== activeRouteInputKey;
    const manualRefresh = lastOptimizedNonceRef.current !== routeRefreshNonce;
    const movedEnough =
      !prevOrigin || haversineKm(prevOrigin.lat, prevOrigin.lng, courierLat, courierLng) >= 0.4;

    if (!inputChanged && !movedEnough && !manualRefresh) {
      return;
    }

    let cancelled = false;
    lastOptimizedInputKeyRef.current = activeRouteInputKey;
    lastOptimizedOriginRef.current = { lat: courierLat, lng: courierLng };
    lastOptimizedNonceRef.current = routeRefreshNonce;
    setOptimizingRoute(true);

    apiFetch<{ route?: OptimizedRouteResult; pinsUpdated?: boolean }>(
      '/api/courier/optimize-route',
      {
        method: 'POST',
        body: JSON.stringify({
          startLat: courierLat,
          startLng: courierLng,
        }),
      }
    )
      .then((res) => {
        if (cancelled) return;
        if (res?.route && Array.isArray(res.route.stops) && res.route.stops.length > 0) {
          setServerOptimizedRoute(res.route);
        }
        if (res?.pinsUpdated) {
          onRefresh().catch(() => {});
        }
      })
      .catch(() => {
        // Keep local fallback route seamlessly
      })
      .finally(() => {
        if (!cancelled) setOptimizingRoute(false);
      });

    return () => {
      cancelled = true;
    };
  }, [myActiveOrders.length, activeRouteInputKey, courierLat, courierLng, routeRefreshNonce]);

  const combinedRoute: OptimizedRouteResult = useMemo(() => {
    if (
      serverOptimizedRoute &&
      serverOptimizedRoute.stops.length > 0 &&
      myActiveOrders.length >= 2
    ) {
      const activeIds = new Set(myActiveOrders.map((o) => o.id));
      const allBelongToActive = serverOptimizedRoute.stops.every((s) => activeIds.has(s.orderId));
      if (allBelongToActive) return serverOptimizedRoute;
    }
    return fallbackCombinedRoute;
  }, [serverOptimizedRoute, fallbackCombinedRoute, myActiveOrders]);

  const multiStopGoogleMaps = useMemo(
    () => buildMultiStopGoogleMapsUrl(combinedRoute.stops),
    [combinedRoute.stops]
  );

  const overflowGoogleMaps = useMemo(
    () =>
      multiStopGoogleMaps.overflowStops.length > 0
        ? buildMultiStopGoogleMapsUrl(multiStopGoogleMaps.overflowStops)
        : null,
    [multiStopGoogleMaps.overflowStops]
  );

  const firstStopWazeUrl = useMemo(
    () => (combinedRoute.stops[0] ? buildSingleStopWazeUrl(combinedRoute.stops[0]) : ''),
    [combinedRoute.stops]
  );

  const handleRecalculateRoute = () => {
    lastOptimizedOriginRef.current = null;
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          postCourierLocation(pos.coords.latitude, pos.coords.longitude, true);
          setRouteRefreshNonce((n) => n + 1);
        },
        () => {
          setRouteRefreshNonce((n) => n + 1);
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 4000 }
      );
    } else {
      setRouteRefreshNonce((n) => n + 1);
    }
  };

  const performanceStats = useMemo(() => {
    const now = new Date(nowMs);
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`;
    const monthPrefix = todayKey.slice(0, 7);

    let todayCount = 0;
    let todayEarned = 0;
    let todayTips = 0;
    let todayCashCollected = 0;
    let monthCount = 0;
    let monthEarned = 0;
    let monthTips = 0;
    let monthCashCollected = 0;
    let totalEarned = 0;
    let totalTips = 0;
    let totalCashCollected = 0;
    let cashRidesCount = 0;
    let ratingSum = 0;
    let ratingCount = 0;

    const hourBuckets = [
      { key: '06-10h', label: '06h–10h', count: 0, earned: 0 },
      { key: '10-14h', label: '10h–14h', count: 0, earned: 0 },
      { key: '14-18h', label: '14h–18h', count: 0, earned: 0 },
      { key: '18-22h', label: '18h–22h', count: 0, earned: 0 },
      { key: '22-06h', label: '22h–06h', count: 0, earned: 0 },
    ];

    const weekdayBuckets = [
      { dayIdx: 1, label: 'Seg', count: 0, earned: 0 },
      { dayIdx: 2, label: 'Ter', count: 0, earned: 0 },
      { dayIdx: 3, label: 'Qua', count: 0, earned: 0 },
      { dayIdx: 4, label: 'Qui', count: 0, earned: 0 },
      { dayIdx: 5, label: 'Sex', count: 0, earned: 0 },
      { dayIdx: 6, label: 'Sáb', count: 0, earned: 0 },
      { dayIdx: 0, label: 'Dom', count: 0, earned: 0 },
    ];

    const ratedRides: Array<{
      id: number;
      order_code: string;
      client_name: string;
      rating: number;
      comment: string;
      delivered_at: string;
    }> = [];

    for (const o of finishedOrders) {
      const amt = Number(o.courier_amount || 0);
      const tip = Number(o.tip_amount || 0);
      const isCash = o.payment_method === 'dinheiro';
      const totalVal = Number(o.total_amount || 0);
      totalEarned += amt;
      totalTips += tip;
      if (isCash) {
        totalCashCollected += totalVal;
        cashRidesCount++;
      }
      const iso = o.delivered_at || o.accepted_at || o.created_at;
      const dKey = getLocalDateKey(iso);
      if (dKey === todayKey) {
        todayCount++;
        todayEarned += amt;
        todayTips += tip;
        if (isCash) todayCashCollected += totalVal;
      }
      if (dKey.startsWith(monthPrefix)) {
        monthCount++;
        monthEarned += amt;
        monthTips += tip;
        if (isCash) monthCashCollected += totalVal;
      }
      if (o.courier_rating != null && Number(o.courier_rating) > 0) {
        ratingSum += Number(o.courier_rating);
        ratingCount++;
        ratedRides.push({
          id: o.id,
          order_code: o.order_code,
          client_name: o.client_name,
          rating: Number(o.courier_rating),
          comment: o.courier_rating_comment || '',
          delivered_at: iso,
        });
      }
      const d = new Date(iso);
      if (!Number.isNaN(d.getTime())) {
        const h = d.getHours();
        const bIdx = h >= 6 && h < 10 ? 0 : h >= 10 && h < 14 ? 1 : h >= 14 && h < 18 ? 2 : h >= 18 && h < 22 ? 3 : 4;
        hourBuckets[bIdx].count++;
        hourBuckets[bIdx].earned += amt;

        const wd = weekdayBuckets.find((w) => w.dayIdx === d.getDay());
        if (wd) {
          wd.count++;
          wd.earned += amt;
        }
      }
    }

    const acceptedCount = finishedOrders.length + myActiveOrders.length;
    const rejectedCount = orders.filter(
      (o) =>
        o.rejected_by_couriers?.includes(user.id) ||
        o.rejection_reasons?.some((r) => Number(r.courier_id) === user.id)
    ).length;
    const acceptanceRate =
      acceptedCount + rejectedCount > 0
        ? Math.round((acceptedCount / (acceptedCount + rejectedCount)) * 100)
        : null;

    const avgPerRide = finishedOrders.length > 0 ? totalEarned / finishedOrders.length : 0;
    const avgRating =
      ratingCount > 0 ? Number((ratingSum / ratingCount).toFixed(2)) : user.rating_avg ?? null;
    const maxHourCount = Math.max(1, ...hourBuckets.map((b) => b.count));
    const maxWeekdayCount = Math.max(1, ...weekdayBuckets.map((w) => w.count));

    return {
      todayCount,
      todayEarned,
      todayTips,
      todayCashCollected,
      monthCount,
      monthEarned,
      monthTips,
      monthCashCollected,
      totalCount: finishedOrders.length,
      totalEarned,
      totalTips,
      totalCashCollected,
      cashRidesCount,
      acceptedCount,
      rejectedCount,
      acceptanceRate,
      ratedRides: ratedRides.slice(0, 12),
      avgPerRide,
      avgRating,
      ratingCount: ratingCount || user.rating_count || 0,
      hourBuckets,
      maxHourCount,
      weekdayBuckets,
      maxWeekdayCount,
    };
  }, [finishedOrders, myActiveOrders.length, orders, nowMs, user.id, user.rating_avg, user.rating_count]);

  function openCentralChat() {
    setPreferredChatThreadKey(`courier_central:${user.id}`);
    setTab('chat');
  }

  function openOrderChat(orderId: number) {
    setPreferredChatThreadKey(`client_courier:${orderId}`);
    setTab('chat');
  }

  async function handleAccept(orderId: number) {
    setErrorMsg('');
    setFeedback('');
    setBusyId(orderId);
    stopAllAlertSounds();
    dismissOrderNotifications(orderId).catch(() => {});
    try {
      await apiFetch(`/api/orders/${orderId}/accept`, { method: 'POST' });
      requestGpsFixWithFallback(true);
      if (focusedOrderId === orderId) {
        onClearFocusOrder();
      }
      await onRefresh();
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao aceitar corrida.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRejectSubmit(e: FormEvent) {
    e.preventDefault();
    if (!rejectingOrder) return;
    const reason =
      rejectReasonChoice === 'Outro'
        ? rejectReasonCustom.trim() || 'Outro motivo'
        : rejectReasonChoice;
    setErrorMsg('');
    setFeedback('');
    setSubmittingReject(true);
    setBusyId(rejectingOrder.id);
    stopAllAlertSounds();
    dismissOrderNotifications(rejectingOrder.id).catch(() => {});
    try {
      await apiFetch(`/api/orders/${rejectingOrder.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      setFeedback(`Corrida ${rejectingOrder.order_code} recusada (${reason}).`);
      const rejectedId = rejectingOrder.id;
      setRejectingOrder(null);
      setRejectReasonCustom('');
      if (focusedOrderId === rejectedId) {
        onClearFocusOrder();
      }
      await onRefresh();
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        queueOfflineAction(
          `/api/orders/${rejectingOrder.id}/reject`,
          'POST',
          { reason },
          `Recusar corrida ${rejectingOrder.order_code}`
        );
        setFeedback('Sem conexão — recusa salva e será enviada quando voltar.');
        setRejectingOrder(null);
      } else {
        setErrorMsg(err.message || 'Erro ao recusar.');
      }
    } finally {
      setSubmittingReject(false);
      setBusyId(null);
    }
  }

  async function handleArrive(order: Order) {
    setErrorMsg('');
    setFeedback('');
    setBusyId(order.id);
    try {
      await apiFetch(`/api/orders/${order.id}/arrive`, { method: 'POST' });
      requestGpsFixWithFallback(true);
      setFeedback(`Chegada confirmada no local da corrida ${order.order_code}!`);
      await onRefresh();
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        queueOfflineAction(
          `/api/orders/${order.id}/arrive`,
          'POST',
          {},
          `Chegada na corrida ${order.order_code}`
        );
        setFeedback('Sem conexão — chegada salva e será enviada quando voltar.');
      } else {
        setErrorMsg(err.message || 'Erro ao confirmar chegada.');
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleCollect(orderId: number) {
    setErrorMsg('');
    setFeedback('');
    setBusyId(orderId);
    try {
      await apiFetch(`/api/orders/${orderId}/collect`, { method: 'POST' });
      requestGpsFixWithFallback(true);
      await onRefresh();
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        queueOfflineAction(`/api/orders/${orderId}/collect`, 'POST', {}, 'Marcar coleta');
        setFeedback('Sem conexão — coleta salva e será enviada quando voltar.');
      } else {
        setErrorMsg(err.message || 'Erro ao marcar como coletado.');
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleStartTransit(orderId: number) {
    setErrorMsg('');
    setFeedback('');
    setBusyId(orderId);
    try {
      await apiFetch(`/api/orders/${orderId}/start`, { method: 'POST' });
      requestGpsFixWithFallback(true);
      await onRefresh();
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        queueOfflineAction(`/api/orders/${orderId}/start`, 'POST', {}, 'Em rota de entrega');
        setFeedback('Sem conexão — status salvo e será enviado quando voltar.');
      } else {
        setErrorMsg(err.message || 'Erro ao atualizar corrida.');
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleReturn(orderId: number) {
    setErrorMsg('');
    setBusyId(orderId);
    try {
      await apiFetch(`/api/orders/${orderId}/toggle-return`, { method: 'POST' });
      await onRefresh();
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao atualizar retorno.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSendHelp(e: FormEvent) {
    e.preventDefault();
    setSendingHelp(true);
    setErrorMsg('');
    setFeedback('');

    const getCoords = (): Promise<{ lat: number | null; lng: number | null }> =>
      new Promise((resolve) => {
        if (!navigator.geolocation) {
          resolve({ lat: user.lat ?? null, lng: user.lng ?? null });
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          () => resolve({ lat: user.lat ?? null, lng: user.lng ?? null }),
          { enableHighAccuracy: true, timeout: 3500 }
        );
      });

    try {
      const coords = await getCoords();
      const payload = {
        type: 'courier_help',
        order_id: helpOrder?.id ?? null,
        lat: coords.lat,
        lng: coords.lng,
        message: helpNote.trim(),
      };
      await apiFetch('/api/emergency-alert', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      playEmergencySiren(true);
      setHelpModalOpen(false);
      setHelpOrder(null);
      setHelpNote('');
      setFeedback('Pedido de ajuda enviado para a Central com sua localização atual!');
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        queueOfflineAction(
          '/api/emergency-alert',
          'POST',
          {
            type: 'courier_help',
            order_id: helpOrder?.id ?? null,
            lat: user.lat ?? null,
            lng: user.lng ?? null,
            message: helpNote.trim(),
          },
          'Pedido de ajuda à Central'
        );
        setHelpModalOpen(false);
        setFeedback('Sem conexão — pedido de ajuda salvo e será enviado assim que voltar.');
      } else {
        setErrorMsg(err.message || 'Erro ao enviar pedido de ajuda.');
      }
    } finally {
      setSendingHelp(false);
    }
  }

  async function processCourierRingtoneFile(file: File) {
    setUploadingCourierRingtone(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const { name } = await savePersonalCustomRingtone(file);
      setFeedback(`Som "${name}" salvo neste aparelho! Ao chegar corrida nova, toca ele e fala "Super Express".`);
    } catch (err: any) {
      setErrorMsg(err.message || 'Não foi possível usar este arquivo de áudio.');
    } finally {
      setUploadingCourierRingtone(false);
    }
  }

  async function handleClearCourierRingtone() {
    setUploadingCourierRingtone(true);
    setErrorMsg('');
    setFeedback('');
    try {
      await clearPersonalCustomRingtone();
      setFeedback('Som personalizado deste aparelho removido. Voltando ao som padrão do aplicativo.');
    } finally {
      setUploadingCourierRingtone(false);
    }
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    if (profRestrictZone && !profZoneId) {
      setErrorMsg('Escolha sua zona de atuação antes de ativar "Somente minha zona".');
      return;
    }
    if (profNewPassword) {
      if (!profCurrentPassword) {
        setErrorMsg('Para alterar sua senha, informe a senha atual.');
        return;
      }
      if (profNewPassword.length < 6) {
        setErrorMsg('A nova senha deve ter pelo menos 6 caracteres.');
        return;
      }
      if (profNewPassword !== profConfirmPassword) {
        setErrorMsg('A confirmação da nova senha não confere.');
        return;
      }
    }
    setSavingProfile(true);
    setErrorMsg('');
    setFeedback('');
    const offlineSafePayload = {
      full_name: profName.trim(),
      phone: profPhone.trim(),
      plate: profPlate.trim().toUpperCase(),
      vehicle_model: profVehicle.trim(),
      pix_key: profPixKey.trim(),
      photo_data: profPhotoData,
      assigned_zone_id: profZoneId ? Number(profZoneId) : null,
      restrict_to_assigned_zone: profRestrictZone ? 1 : 0,
    };
    const payload: Record<string, any> = {
      ...offlineSafePayload,
      ...(profNewPassword
        ? { current_password: profCurrentPassword, new_password: profNewPassword }
        : {}),
    };
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/profile/me', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      if (res?.user) onUserUpdated?.(res.user);
      setProfCurrentPassword('');
      setProfNewPassword('');
      setProfConfirmPassword('');
      setFeedback(
        profNewPassword
          ? 'Perfil, preferências e nova senha salvos com sucesso!'
          : 'Perfil e preferências de zona salvos com sucesso!'
      );
      await onRefresh();
    } catch (err: any) {
      if (isNetworkOfflineError(err) && !profNewPassword) {
        queueOfflineAction('/api/profile/me', 'PUT', offlineSafePayload, 'Atualizar perfil');
        setFeedback('Sem conexão — alterações do perfil salvas e serão enviadas quando voltar.');
      } else {
        setErrorMsg(err.message || 'Erro ao atualizar perfil.');
      }
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleProfilePhotoSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file, 512, 0.78);
      setProfPhotoData(compressed);
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao carregar foto.');
    }
  }

  function stopInAppCamera() {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraOpen(false);
  }

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
      }
    };
  }, []);

  async function startInAppCamera() {
    setCameraErr('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraErr('Câmera ao vivo não disponível neste navegador. Use a opção de enviar imagem abaixo.');
      return;
    }
    try {
      stopInAppCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      });
    } catch {
      setCameraErr('Não foi possível acessar a câmera ao vivo. Permita o acesso ou use a opção abaixo.');
    }
  }

  function captureInAppPhoto() {
    const video = videoRef.current;
    if (!video) return;
    const width = video.videoWidth || 800;
    const height = video.videoHeight || 600;
    const maxDim = 1024;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    setPhotoData(dataUrl);
    stopInAppCamera();
  }

  async function handlePhotoSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file, 1024, 0.72);
      setPhotoData(compressed);
      stopInAppCamera();
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao comprimir foto.');
    }
  }

  async function handleDeliverModalPaste(e: ClipboardEvent) {
    const items = e.clipboardData?.items;
    let imgFile: File | null = null;
    if (items) {
      for (let i = 0; i < items.length; i += 1) {
        if (items[i].type.startsWith('image/')) {
          const blob = items[i].getAsFile();
          if (blob) {
            imgFile = new File([blob], 'entrega.png', { type: blob.type || 'image/png' });
            break;
          }
        }
      }
    }
    if (!imgFile) return;
    e.preventDefault();
    try {
      const compressed = await compressImageFile(imgFile, 1024, 0.72);
      setPhotoData(compressed);
      stopInAppCamera();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao colar foto da entrega.');
    }
  }

  function handleDeliverSubmit(e: FormEvent) {
    e.preventDefault();
    if (!deliveringOrder) return;
    if (!receiverName.trim() || !photoData) {
      setErrorMsg('Informe o nome de quem recebeu e capture a foto da entrega.');
      return;
    }
    setConfirmFinishDelivery(true);
  }

  async function executeDeliverSubmit() {
    if (!deliveringOrder) return;
    setSubmittingProof(true);
    const combinedReceiver = deliveryNote.trim()
      ? `${receiverName.trim()} (Obs: ${deliveryNote.trim()})`
      : receiverName.trim();
    const payload = {
      receiver_name: combinedReceiver,
      delivery_photo_data: photoData,
      ...(signatureData ? { delivery_signature_data: signatureData } : {}),
    };
    try {
      await apiFetch(`/api/orders/${deliveringOrder.id}/deliver`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      stopInAppCamera();
      setConfirmFinishDelivery(false);
      setDeliveringOrder(null);
      setReceiverName('');
      setDeliveryNote('');
      setPhotoData('');
      setSignatureData('');
      setFeedback(`Entrega da corrida ${deliveringOrder.order_code} finalizada!`);
      await onRefresh();
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        queueOfflineAction(
          `/api/orders/${deliveringOrder.id}/deliver`,
          'POST',
          payload,
          `Finalizar entrega ${deliveringOrder.order_code}`
        );
        stopInAppCamera();
        setConfirmFinishDelivery(false);
        setDeliveringOrder(null);
        setReceiverName('');
        setDeliveryNote('');
        setPhotoData('');
        setSignatureData('');
        setFeedback('Sem conexão — entrega e foto salvas no aparelho e serão enviadas quando voltar.');
      } else {
        setConfirmFinishDelivery(false);
        setErrorMsg(err.message || 'Erro ao finalizar entrega.');
      }
    } finally {
      setSubmittingProof(false);
    }
  }

  async function handleToggleExtraStop(orderId: number, stopId: string) {
    const key = `${orderId}:${stopId}`;
    setTogglingStopKey(key);
    try {
      await apiFetch(`/api/orders/${orderId}/stops/${encodeURIComponent(stopId)}/toggle`, {
        method: 'POST',
      });
      await onRefresh();
    } catch (err: any) {
      setErrorMsg(err.message || 'Não foi possível atualizar a parada.');
    } finally {
      setTogglingStopKey(null);
    }
  }

  function updateBrowserGps() {
    if (!navigator.geolocation) {
      setErrorMsg('Geolocalização não disponível neste aparelho.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await apiFetch('/api/courier/location', {
            method: 'POST',
            body: JSON.stringify({
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              fix_at_ms: pos.timestamp || Date.now(),
              force_persist: true,
            }),
          });
          await onRefresh();
        } catch {
          // ignore
        }
      },
      () => setErrorMsg('Não foi possível obter sua localização GPS.'),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 }
    );
  }

  const totalEarnedToday = performanceStats.todayEarned;
  const myCourierPercent = Number(user.courier_percent ?? 75);
  const activeZoneName = useMemo(() => {
    if (!user.assigned_zone_id) return '';
    return zonesList.find((z) => z.id === user.assigned_zone_id)?.name || `Zona #${user.assigned_zone_id}`;
  }, [zonesList, user.assigned_zone_id]);

  const companyTelDigits = (settings?.company_phone || '').replace(/\D/g, '');

  return (
    <div className="max-w-[1200px] w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
      <NoticesBanner notices={notices} onMarkRead={onMarkNoticeRead} />
      <CourierLocationPermissionPrompt
        userId={user.id}
        isOnline={user.is_online === 1}
        suppressModal={Boolean(permissionsNeedsAttention)}
        onOpenFullPermissions={onOpenPermissions}
        onLocationGranted={() => {
          if (user.is_online === 1 || hasActiveRideGps) {
            if (isNativeApp()) {
              startNativeStandbyService({ userId: user.id, isOnline: user.is_online === 1 }).catch(() => {});
              if (hasActiveRideGps) {
                startNativeRideTracking().catch(() => {});
              }
            }
            requestGpsFixWithFallback(true);
          }
        }}
      />

      {/* Status, Disponibilidade, Atalhos & Sound Bar */}
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-sm">
        <div className="flex items-start gap-3.5">
          {user.photo_data ? (
            <img
              src={user.photo_data}
              alt={user.full_name}
              loading="lazy"
              decoding="async"
              className="w-12 h-12 rounded-full object-cover border-2 border-orange-500 shrink-0"
            />
          ) : (
            <div className="w-12 h-12 rounded-full bg-purple-900 text-white font-display font-bold flex items-center justify-center shrink-0 text-base">
              {user.full_name?.slice(0, 2).toUpperCase() || 'MT'}
            </div>
          )}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
              <span>
                Status:{' '}
                <strong className={user.is_online === 1 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600'}>
                  {user.is_online === 1 ? 'DISPONÍVEL (Online)' : 'INDISPONÍVEL (Off-line)'}
                </strong>
              </span>
              {user.rating_avg != null && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold">
                  <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                  {Number(user.rating_avg).toFixed(1)} ({user.rating_count || 0})
                </span>
              )}
              {user.restrict_to_assigned_zone === 1 && user.assigned_zone_id && (
                <button
                  type="button"
                  onClick={() => setTab('profile')}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-200 font-semibold hover:underline"
                >
                  Somente {activeZoneName}
                </button>
              )}
            </div>
            <div className="text-sm font-semibold text-purple-900 dark:text-purple-200 tabular-nums">
              Ganhos hoje ({myCourierPercent}%):{' '}
              <span className="text-orange-600 dark:text-orange-400">
                Corrida {formatCurrency(totalEarnedToday)}
              </span>
              {performanceStats.todayTips > 0 && (
                <span className="text-emerald-600 dark:text-emerald-400">
                  {' '}+ Gorjeta {formatCurrency(performanceStats.todayTips)}
                </span>
              )}
              {' '}· Total entregas: {finishedOrders.length}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onToggleCourierOnline && (
            <button
              type="button"
              disabled={togglingOnline}
              onClick={onToggleCourierOnline}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-extrabold shadow-sm transition-colors ${
                user.is_online === 1
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-red-600 hover:bg-red-700 text-white'
              }`}
            >
              <Zap className="w-4 h-4" />
              {togglingOnline
                ? 'Alterando...'
                : user.is_online === 1
                ? 'DISPONÍVEL ✓'
                : 'INDISPONÍVEL — Ficar Online'}
            </button>
          )}
          <button
            type="button"
            onClick={openCentralChat}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-semibold"
          >
            <Headphones className="w-4 h-4" />
            Falar com a Central
          </button>
          <button
            type="button"
            onClick={() => {
              setHelpOrder(myActiveOrders[0] || null);
              setHelpNote('');
              setHelpModalOpen(true);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-extrabold shadow-sm ring-1 ring-red-400/60 transition-colors ${
              handlebarMode ? 'px-4 py-3 text-sm' : 'px-3.5 py-2 text-xs'
            }`}
          >
            <Siren className={handlebarMode ? 'w-5 h-5' : 'w-4 h-4'} />
            SOS Emergência
          </button>
          <button
            type="button"
            onClick={toggleHandlebarMode}
            aria-pressed={handlebarMode}
            className={`inline-flex items-center gap-1.5 rounded-lg border font-extrabold transition-colors ${
              handlebarMode
                ? 'px-4 py-3 text-sm border-amber-500 bg-amber-400 hover:bg-amber-500 text-zinc-950 shadow-sm'
                : 'px-3 py-2 text-xs border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            <span className="font-black text-sm leading-none tracking-tight">Aa</span>
            {handlebarMode ? 'Modo Guidão: ON' : 'Modo Guidão'}
          </button>
          {onToggleDark && (
            <button
              type="button"
              onClick={onToggleDark}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              {dark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-purple-700" />}
              {dark ? 'Modo Claro' : 'Modo Noturno'}
            </button>
          )}
          <button
            type="button"
            onClick={onToggleSound}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold ${
              soundEnabled
                ? 'border-orange-500 bg-orange-600 text-white'
                : 'border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            {soundEnabled ? 'Som: Ligado' : 'Som: Desligado'}
          </button>
          <button
            type="button"
            onClick={updateBrowserGps}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-50 dark:hover:bg-blue-950/40"
          >
            <MapPin className="w-4 h-4 text-blue-600" />
            Atualizar GPS
          </button>
          {onOpenPermissions && permissionsNeedsAttention && (
            <button
              type="button"
              onClick={onOpenPermissions}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 text-xs font-semibold hover:bg-amber-100 dark:hover:bg-amber-900/40"
            >
              <ShieldCheck className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              Permissões
            </button>
          )}
        </div>
      </div>

      {user.is_online !== 1 && (
        <div className="rounded-xl border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-2">
          <span>
            Você está <strong>Indisponível (Off-line)</strong>. Toque no botão acima para ficar <strong>Disponível</strong> e receber corridas.
          </span>
          {companyTelDigits && (
            <a
              href={`tel:${companyTelDigits}`}
              className="inline-flex items-center gap-1 text-xs font-bold underline"
            >
              <Phone className="w-3.5 h-3.5" />
              Ligar para Central
            </a>
          )}
        </div>
      )}

      {hasFullLock && (
        <div className="rounded-xl border border-purple-300 dark:border-purple-700 bg-purple-50 dark:bg-purple-950/50 px-4 py-3 text-sm text-purple-900 dark:text-purple-200 flex items-center gap-2">
          <Zap className="w-4 h-4 text-purple-700 shrink-0" />
          <span>
            <strong>Modo FULL exclusivo ativo:</strong> finalize esta corrida prioritária antes de aceitar outra.
          </span>
        </div>
      )}

      {feedback && (
        <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/60 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200 flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap sm:inline-flex items-center gap-1 p-1 bg-zinc-950 rounded-xl max-w-full">
        <button
          type="button"
          onClick={() => setTab('active')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap ${
            tab === 'active'
              ? 'bg-orange-600 text-white shadow-sm'
              : 'text-zinc-300 hover:text-white'
          }`}
        >
          Corridas Ativas
          {unseenCourierTabCounts.active > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-purple-700 text-white text-[10px] font-mono font-bold tabular-nums">
              {unseenCourierTabCounts.active}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab('finished')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap ${
            tab === 'finished'
              ? 'bg-orange-600 text-white shadow-sm'
              : 'text-zinc-300 hover:text-white'
          }`}
        >
          Histórico
          {unseenCourierTabCounts.finished > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-purple-700 text-white text-[10px] font-mono font-bold tabular-nums">
              {unseenCourierTabCounts.finished}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab('stats')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap ${
            tab === 'stats'
              ? 'bg-orange-600 text-white shadow-sm'
              : 'text-zinc-300 hover:text-white'
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          Desempenho & Finanças
        </button>
        <button
          type="button"
          onClick={() => setTab('profile')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap ${
            tab === 'profile'
              ? 'bg-orange-600 text-white shadow-sm'
              : 'text-zinc-300 hover:text-white'
          }`}
        >
          <UserCog className="w-4 h-4" />
          Configurações / Perfil
        </button>
        <button
          type="button"
          onClick={() => setTab('chat')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap ${
            tab === 'chat'
              ? 'bg-orange-600 text-white shadow-sm'
              : 'text-zinc-300 hover:text-white'
          }`}
        >
          <MessageCircle className="w-4 h-4" />
          CHAT
          {unseenChatCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-purple-700 text-white text-[10px] font-mono font-bold tabular-nums">
              {unseenChatCount}
            </span>
          )}
        </button>
      </div>

      {tab === 'active' && (
        <div className="space-y-6">
          {/* Combined Route Optimizer when >= 2 active rides */}
          {myActiveOrders.length >= 2 && (
            <div className="bg-white dark:bg-zinc-900 border-2 border-emerald-500/40 dark:border-emerald-700/60 rounded-2xl p-4 sm:p-5 space-y-4 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Route className="w-5 h-5 text-orange-600 shrink-0" />
                    <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                      Roteirização Automática ({myActiveOrders.length} corridas · {combinedRoute.stops.length} paradas)
                    </h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-bold">
                      <Zap className="w-3 h-3" />
                      {combinedRoute.source === 'osrm'
                        ? 'Menor tempo nas ruas reais'
                        : 'Ordem mais rápida calculada'}
                    </span>
                    <span className="font-mono font-bold text-blue-700 dark:text-blue-300 tabular-nums">
                      ⏱ ~{formatDurationMinutes(combinedRoute.totalDurationSec)}
                    </span>
                    <span className="text-zinc-400">·</span>
                    <span className="font-mono font-semibold text-zinc-700 dark:text-zinc-300 tabular-nums">
                      {combinedRoute.totalKm.toFixed(1)} km
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={optimizingRoute}
                  onClick={handleRecalculateRoute}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-semibold text-zinc-700 dark:text-zinc-200 disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${optimizingRoute ? 'animate-spin' : ''}`} />
                  {optimizingRoute ? 'Calculando...' : 'Recalcular'}
                </button>
              </div>

              {/* Primary Multi-Stop Navigation Buttons */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {multiStopGoogleMaps.url && (
                  <a
                    href={multiStopGoogleMaps.url}
                    target="_blank"
                    rel="noreferrer"
                    className={`inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-black shadow-sm transition-all text-center ${
                      handlebarMode ? 'px-5 py-4 text-lg' : 'px-4 py-3 text-sm'
                    }`}
                  >
                    <ExternalLink className={handlebarMode ? 'w-5 h-5 shrink-0' : 'w-4 h-4 shrink-0'} />
                    <span>
                      Abrir Rota Completa no Google Maps ({multiStopGoogleMaps.loadedStopsCount}{' '}
                      {multiStopGoogleMaps.loadedStopsCount === 1 ? 'ponto' : 'pontos'})
                    </span>
                  </a>
                )}

                {firstStopWazeUrl && (
                  <a
                    href={firstStopWazeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={`inline-flex items-center justify-center gap-2 rounded-xl bg-sky-600 hover:bg-sky-700 active:scale-[0.99] text-white font-black shadow-sm transition-all text-center ${
                      handlebarMode ? 'px-5 py-4 text-lg' : 'px-4 py-3 text-sm'
                    }`}
                  >
                    <Navigation className={handlebarMode ? 'w-5 h-5 shrink-0' : 'w-4 h-4 shrink-0'} />
                    <span>Iniciar 1ª Parada no Waze</span>
                  </a>
                )}
              </div>

              {overflowGoogleMaps?.url && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3.5 py-2.5 text-xs">
                  <span className="text-amber-900 dark:text-amber-200 font-medium">
                    O Google Maps aceita até 10 pontos por vez. Restam{' '}
                    <strong>{multiStopGoogleMaps.overflowStops.length}</strong> paradas na sequência:
                  </span>
                  <a
                    href={overflowGoogleMaps.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Abrir Parte 2 no Google Maps
                  </a>
                </div>
              )}

              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                💡 <strong>Google Maps</strong> já abre com <strong>todos os pontos carregados na ordem mais rápida</strong>. Se preferir o <strong>Waze</strong>, ele navega uma parada por vez usando o botão Waze de cada etapa abaixo.
              </div>

              <OsmMap
                mode="route"
                hasCourierPos={user.lat != null && user.lng != null}
                courierLat={courierLat}
                courierLng={courierLng}
                stops={combinedRoute.stops}
                routePolyline={combinedRoute.polyline}
                heightClass="h-64"
              />

              <div className="space-y-2">
                {combinedRoute.stops.map((stop, idx) => {
                  const stopMapsHref = buildSingleStopGoogleMapsUrl(stop);
                  const stopWazeHref = buildSingleStopWazeUrl(stop);
                  const isReturn = Boolean(stop.isReturn);
                  const badgeBg = isReturn
                    ? 'bg-sky-600'
                    : stop.type === 'pickup'
                    ? 'bg-orange-600'
                    : 'bg-purple-700';
                  const typeLabel = isReturn
                    ? 'Retorno à Coleta'
                    : stop.type === 'pickup'
                    ? 'Coleta'
                    : 'Entrega';
                  return (
                    <div
                      key={stop.stopKey || `${stop.orderId}-${stop.type}-${idx}`}
                      className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm ${
                        idx === 0
                          ? 'border-emerald-400 dark:border-emerald-700 bg-emerald-50/40 dark:bg-emerald-950/20'
                          : 'border-zinc-200 dark:border-zinc-800'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          document
                            .getElementById(`courier-order-${stop.orderId}`)
                            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }}
                        className="flex items-center gap-3 min-w-0 flex-1 text-left"
                      >
                        <span
                          className={`w-7 h-7 rounded-full text-xs font-extrabold text-white flex items-center justify-center shrink-0 ${badgeBg}`}
                        >
                          {idx + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="font-semibold text-zinc-900 dark:text-zinc-100 truncate flex flex-wrap items-center gap-1.5">
                            <span>
                              {typeLabel} · {stop.orderCode} ({stop.clientName})
                            </span>
                            {idx === 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">
                                PRÓXIMA
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-zinc-500 truncate">
                            {stop.address} — {stop.neighborhood}, {stop.city}
                          </div>
                          {(stop.legDurationSec != null || stop.legDistanceKm != null) && (
                            <div className="text-[11px] font-mono text-blue-700 dark:text-blue-300 mt-0.5 tabular-nums">
                              +{formatDurationMinutes(stop.legDurationSec)}
                              {stop.legDistanceKm != null ? ` (${stop.legDistanceKm.toFixed(1)} km)` : ''}
                              {stop.cumulativeDurationSec != null && idx > 0
                                ? ` · Acumulado: ~${formatDurationMinutes(stop.cumulativeDurationSec)}`
                                : ''}
                            </div>
                          )}
                        </div>
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <a
                          href={stopMapsHref}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Maps
                        </a>
                        <a
                          href={stopWazeHref}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold whitespace-nowrap"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          Waze
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* My Active Rides */}
          {myActiveOrders.length > 0 && (
            <div className="space-y-3">
              <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                Suas Corridas em Andamento ({myActiveOrders.length})
              </h3>
              {myActiveOrders.map((o) => {
                const isGoingToPickup = o.status === 'accepted';
                const targetLat = isGoingToPickup ? o.pickup_lat : o.delivery_lat;
                const targetLng = isGoingToPickup ? o.pickup_lng : o.delivery_lng;
                const toTargetKm =
                  targetLat != null && targetLng != null
                    ? haversineKm(courierLat, courierLng, targetLat, targetLng)
                    : null;
                const toTargetEtaMin =
                  toTargetKm != null ? Math.max(2, Math.round((toTargetKm / 30) * 60)) : null;
                const routeKm =
                  o.pickup_lat != null &&
                  o.pickup_lng != null &&
                  o.delivery_lat != null &&
                  o.delivery_lng != null
                    ? haversineKm(o.pickup_lat, o.pickup_lng, o.delivery_lat, o.delivery_lng)
                    : null;
                const clientPhoneDigits = (o.client_phone || '').replace(/\D/g, '');
                return (
                <div
                  key={o.id}
                  id={`courier-order-${o.id}`}
                  className={`bg-white dark:bg-zinc-900 rounded-2xl border-2 shadow-sm ${
                    handlebarMode ? 'p-5 sm:p-6 space-y-5' : 'p-4 sm:p-5 space-y-4'
                  } ${
                    focusedOrderId === o.id || o.is_full === 1
                      ? 'border-orange-500'
                      : 'border-zinc-200 dark:border-zinc-800'
                  }`}
                >
                  {/* Header meta + client contact */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className={`flex flex-wrap items-center gap-2 text-zinc-500 ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                      <span className={`font-mono font-extrabold text-purple-900 dark:text-purple-300 ${handlebarMode ? 'text-lg' : 'text-sm'}`}>
                        {o.order_code}
                      </span>
                      {o.is_full === 1 && (
                        <span className="px-2 py-0.5 rounded bg-purple-700 text-white font-bold">
                          FULL
                        </span>
                      )}
                      {o.arrived_at && (
                        <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 font-bold">
                          Chegou ao local ✓
                        </span>
                      )}
                      {o.assignment_type && (
                        <span className="text-blue-600 dark:text-blue-400 font-medium">
                          ·{' '}
                          {o.assignment_type === 'manual'
                            ? 'Designação Manual'
                            : o.assignment_type === 'auto'
                            ? 'Designação Automática'
                            : 'Aceita'}
                        </span>
                      )}
                      <span>· {formatPaymentMethodLabel(o.payment_method)}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`font-bold text-zinc-900 dark:text-zinc-100 ${handlebarMode ? 'text-lg' : 'text-sm'}`}>
                        {o.client_name}
                      </span>
                      {clientPhoneDigits && (
                        <a
                          href={`tel:${clientPhoneDigits}`}
                          className={`inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold ${
                            handlebarMode ? 'px-3.5 py-2 text-sm' : 'px-2.5 py-1.5 text-xs'
                          }`}
                        >
                          <Phone className={handlebarMode ? 'w-4 h-4' : 'w-3.5 h-3.5'} />
                          Ligar
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => openOrderChat(o.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40 ${
                          handlebarMode ? 'px-3.5 py-2 text-sm' : 'px-2.5 py-1.5 text-xs'
                        }`}
                      >
                        <MessageCircle className={handlebarMode ? 'w-4 h-4' : 'w-3.5 h-3.5'} />
                        Chat
                      </button>
                    </div>
                  </div>

                  {/* BIG Value + Distance Hero Block */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl bg-orange-50 dark:bg-orange-950/40 border-2 border-orange-300 dark:border-orange-700 p-3.5 sm:p-4">
                      <div className={`font-extrabold uppercase tracking-wide text-orange-800 dark:text-orange-300 ${handlebarMode ? 'text-xs sm:text-sm' : 'text-[11px]'}`}>
                        Você recebe ({o.courier_percent ?? myCourierPercent}%)
                      </div>
                      <div className={`font-display font-black text-orange-600 dark:text-orange-400 tabular-nums leading-none mt-1 ${
                        handlebarMode ? 'text-4xl sm:text-5xl' : 'text-3xl sm:text-4xl'
                      }`}>
                        {formatCurrency(o.courier_amount)}
                      </div>
                      <div className={`text-zinc-600 dark:text-zinc-400 tabular-nums mt-1 font-medium ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                        Total: {formatCurrency(o.total_amount)}
                      </div>
                    </div>

                    <div className="rounded-xl bg-blue-50 dark:bg-blue-950/40 border-2 border-blue-300 dark:border-blue-700 p-3.5 sm:p-4">
                      <div className={`font-extrabold uppercase tracking-wide text-blue-800 dark:text-blue-300 flex items-center gap-1 ${handlebarMode ? 'text-xs sm:text-sm' : 'text-[11px]'}`}>
                        <Route className="w-3.5 h-3.5 shrink-0" />
                        {isGoingToPickup ? 'Até retirada' : 'Até entrega'}
                      </div>
                      <div className={`font-display font-black text-blue-700 dark:text-blue-300 tabular-nums leading-none mt-1 ${
                        handlebarMode ? 'text-4xl sm:text-5xl' : 'text-3xl sm:text-4xl'
                      }`}>
                        {toTargetKm != null
                          ? `${toTargetKm.toFixed(1)} km`
                          : routeKm != null
                          ? `${routeKm.toFixed(1)} km`
                          : '-- km'}
                      </div>
                      <div className={`text-zinc-600 dark:text-zinc-400 tabular-nums mt-1 font-medium ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                        {toTargetEtaMin != null ? `~${toTargetEtaMin} min` : ''}
                        {toTargetEtaMin != null && routeKm != null ? ' · ' : ''}
                        {routeKm != null ? `Trajeto ${routeKm.toFixed(1)} km` : ''}
                      </div>
                    </div>
                  </div>

                  {/* BIG Pickup & Delivery Addresses */}
                  <div className="space-y-2.5">
                    <div className={`rounded-xl border-l-4 border-orange-500 p-3.5 sm:p-4 ${
                      isGoingToPickup
                        ? 'bg-orange-50/90 dark:bg-orange-950/30 ring-1 ring-orange-300 dark:ring-orange-700'
                        : 'bg-zinc-50 dark:bg-zinc-800/60'
                    }`}>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className={`font-black uppercase tracking-wide text-orange-700 dark:text-orange-400 ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                          Retirada (Coleta)
                        </span>
                        {isGoingToPickup && (
                          <span className="px-2 py-0.5 rounded bg-orange-600 text-white text-[10px] font-black uppercase">
                            Destino Atual
                          </span>
                        )}
                      </div>
                      <div className={`font-extrabold text-zinc-900 dark:text-white leading-snug ${
                        handlebarMode ? 'text-2xl sm:text-3xl' : 'text-lg sm:text-xl'
                      }`}>
                        {o.pickup_address}
                      </div>
                      <div className={`font-semibold text-zinc-600 dark:text-zinc-300 mt-0.5 ${
                        handlebarMode ? 'text-lg' : 'text-sm'
                      }`}>
                        {o.pickup_neighborhood}, {o.pickup_city}
                      </div>
                    </div>

                    <div className={`rounded-xl border-l-4 border-purple-600 p-3.5 sm:p-4 ${
                      !isGoingToPickup
                        ? 'bg-purple-50/90 dark:bg-purple-950/30 ring-1 ring-purple-300 dark:ring-purple-700'
                        : 'bg-zinc-50 dark:bg-zinc-800/60'
                    }`}>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className={`font-black uppercase tracking-wide text-purple-700 dark:text-purple-300 ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                          Entrega
                        </span>
                        {!isGoingToPickup && (
                          <span className="px-2 py-0.5 rounded bg-purple-700 text-white text-[10px] font-black uppercase">
                            Destino Atual
                          </span>
                        )}
                      </div>
                      <div className={`font-extrabold text-zinc-900 dark:text-white leading-snug ${
                        handlebarMode ? 'text-2xl sm:text-3xl' : 'text-lg sm:text-xl'
                      }`}>
                        {o.delivery_address}
                      </div>
                      <div className={`font-semibold text-zinc-600 dark:text-zinc-300 mt-0.5 ${
                        handlebarMode ? 'text-lg' : 'text-sm'
                      }`}>
                        {o.delivery_neighborhood}, {o.delivery_city}
                      </div>
                    </div>

                    {Array.isArray(o.extra_stops) && o.extra_stops.length > 0 && (
                      <div className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className={`font-black uppercase tracking-wide text-indigo-700 dark:text-indigo-300 ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                            Paradas Extras ({o.extra_stops.filter((s) => s.completed_at).length}/{o.extra_stops.length})
                          </span>
                        </div>
                        <div className="space-y-1.5">
                          {o.extra_stops.map((stop, idx) => {
                            const done = Boolean(stop.completed_at);
                            const busy = togglingStopKey === `${o.id}:${stop.id}`;
                            const q = encodeURIComponent(
                              formatStopAddressForGps(stop.address, stop.neighborhood, stop.city)
                            );
                            return (
                              <div
                                key={stop.id}
                                className={`flex items-start justify-between gap-2 rounded-lg p-2 border ${
                                  done
                                    ? 'bg-emerald-50/90 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800'
                                    : 'bg-white dark:bg-zinc-900 border-indigo-200/80 dark:border-indigo-800/70'
                                }`}
                              >
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleToggleExtraStop(o.id, stop.id)}
                                  className="flex-1 text-left flex items-start gap-2 disabled:opacity-60"
                                >
                                  <span
                                    className={`mt-0.5 w-5 h-5 rounded flex items-center justify-center shrink-0 border text-xs font-bold ${
                                      done
                                        ? 'bg-emerald-600 border-emerald-600 text-white'
                                        : 'border-zinc-400 dark:border-zinc-600 bg-white dark:bg-zinc-800 text-transparent'
                                    }`}
                                  >
                                    ✓
                                  </span>
                                  <div className="min-w-0">
                                    <div className={`font-bold ${done ? 'line-through text-zinc-500 dark:text-zinc-400' : 'text-zinc-900 dark:text-white'} ${handlebarMode ? 'text-base' : 'text-xs sm:text-sm'}`}>
                                      {idx + 1}. {stop.type === 'pickup' ? 'Retirada' : 'Entrega'} — {stop.address}
                                    </div>
                                    {(stop.neighborhood || stop.city) && (
                                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                        {[stop.neighborhood, stop.city].filter(Boolean).join(', ')}
                                      </div>
                                    )}
                                    {stop.note && (
                                      <div className="text-[11px] text-indigo-700 dark:text-indigo-300 font-medium">
                                        Obs: {stop.note}
                                      </div>
                                    )}
                                  </div>
                                </button>
                                <div className="flex items-center gap-1 shrink-0">
                                  <a
                                    href={`https://waze.com/ul?q=${q}&navigate=yes`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white text-[10px] font-bold"
                                  >
                                    Waze
                                  </a>
                                  <a
                                    href={`https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=driving&dir_action=navigate`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold"
                                  >
                                    Maps
                                  </a>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {o.notes && (
                      <div className={`rounded-lg bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-blue-800 dark:text-blue-200 font-semibold ${
                        handlebarMode ? 'text-base' : 'text-xs sm:text-sm'
                      }`}>
                        Obs: {o.notes}
                      </div>
                    )}
                    {o.courier_instructions && (
                      <div className={`rounded-xl border-2 border-amber-500 bg-amber-100 dark:bg-amber-950/70 px-3.5 py-2.5 font-extrabold text-amber-950 dark:text-amber-100 animate-pulse ${
                        handlebarMode ? 'text-lg' : 'text-sm'
                      }`}>
                        ⚡ INFORMAÇÃO PARA O MOTOBOY: {o.courier_instructions}
                      </div>
                    )}
                  </div>

                  {myActiveOrders.length === 1 && o.pickup_lat && o.delivery_lat && (
                    <OsmMap
                      mode="route"
                      hasCourierPos={user.lat != null && user.lng != null}
                      activeLeg={isGoingToPickup ? 'pickup' : 'delivery'}
                      courierLat={courierLat}
                      courierLng={courierLng}
                      stops={[
                        ...(o.status === 'accepted'
                          ? [
                              {
                                orderId: o.id,
                                orderCode: o.order_code,
                                type: 'pickup' as const,
                                address: o.pickup_address,
                                neighborhood: o.pickup_neighborhood,
                                city: o.pickup_city,
                                lat: o.pickup_lat,
                                lng: o.pickup_lng ?? -49.27,
                                isFull: o.is_full === 1,
                                clientName: o.client_name,
                              },
                            ]
                          : []),
                        {
                          orderId: o.id,
                          orderCode: o.order_code,
                          type: 'delivery' as const,
                          address: o.delivery_address,
                          neighborhood: o.delivery_neighborhood,
                          city: o.delivery_city,
                          lat: o.delivery_lat,
                          lng: o.delivery_lng ?? -49.28,
                          isFull: o.is_full === 1,
                          clientName: o.client_name,
                        },
                      ]}
                      heightClass="h-48"
                    />
                  )}

                  {/* BIG Direct Navigation Buttons (Waze & Google Maps) + SOS */}
                  <div className="space-y-3 pt-2 border-t border-zinc-100 dark:border-zinc-800">
                    {(() => {
                      const activeLeg: 'pickup' | 'delivery' = isGoingToPickup ? 'pickup' : 'delivery';
                      const activeAddr = isGoingToPickup ? o.pickup_address : o.delivery_address;
                      const activeNb = isGoingToPickup ? o.pickup_neighborhood : o.delivery_neighborhood;
                      const activeCity = isGoingToPickup ? o.pickup_city : o.delivery_city;
                      const activeAddressQuery = encodeURIComponent(
                        formatStopAddressForGps(activeAddr, activeNb, activeCity)
                      );
                      const hasDirectCoords =
                        targetLat != null &&
                        targetLng != null &&
                        !isSuspiciousGenericCentroPin(targetLat, targetLng, activeNb, activeAddr);
                      const wazeHref = hasDirectCoords
                        ? `https://waze.com/ul?ll=${targetLat},${targetLng}&navigate=yes`
                        : `https://waze.com/ul?q=${activeAddressQuery}&navigate=yes`;
                      const mapsHref = hasDirectCoords
                        ? `https://www.google.com/maps/dir/?api=1&destination=${targetLat},${targetLng}&travelmode=driving&dir_action=navigate`
                        : `https://www.google.com/maps/dir/?api=1&destination=${activeAddressQuery}&travelmode=driving&dir_action=navigate`;
                      return (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <a
                            href={wazeHref}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => handleOpenVerifiedNavigation(e, o, activeLeg, 'waze')}
                            className={`inline-flex items-center justify-center gap-2 rounded-xl bg-sky-500 hover:bg-sky-600 active:scale-[0.99] text-white font-black shadow-sm transition-all ${
                              handlebarMode ? 'px-5 py-5 text-xl' : 'px-4 py-3.5 text-base'
                            }`}
                          >
                            <Navigation className={handlebarMode ? 'w-6 h-6' : 'w-5 h-5'} />
                            {navLoadingKey === `${o.id}-${activeLeg}-waze`
                              ? 'Verificando ponto exato...'
                              : `Abrir no Waze (${isGoingToPickup ? 'Retirada' : 'Entrega'})`}
                          </a>
                          <a
                            href={mapsHref}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => handleOpenVerifiedNavigation(e, o, activeLeg, 'maps')}
                            className={`inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-black shadow-sm transition-all ${
                              handlebarMode ? 'px-5 py-5 text-xl' : 'px-4 py-3.5 text-base'
                            }`}
                          >
                            <ExternalLink className={handlebarMode ? 'w-6 h-6' : 'w-5 h-5'} />
                            {navLoadingKey === `${o.id}-${activeLeg}-maps`
                              ? 'Verificando ponto exato...'
                              : `Google Maps (${isGoingToPickup ? 'Retirada' : 'Entrega'})`}
                          </a>
                        </div>
                      );
                    })()}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setHelpOrder(o);
                            setHelpNote('');
                            setHelpModalOpen(true);
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-black shadow-sm ${
                            handlebarMode ? 'px-5 py-3.5 text-base' : 'px-3.5 py-2.5 text-xs'
                          }`}
                        >
                          <Siren className={handlebarMode ? 'w-5 h-5' : 'w-4 h-4'} />
                          SOS Emergência
                        </button>
                        {targetLat != null && targetLng != null && (
                          <a
                            href={`https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${courierLat}%2C${courierLng}%3B${targetLat}%2C${targetLng}`}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) =>
                              handleOpenVerifiedNavigation(
                                e,
                                o,
                                isGoingToPickup ? 'pickup' : 'delivery',
                                'osm'
                              )
                            }
                            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-50 dark:hover:bg-blue-950/40"
                          >
                            <MapPin className="w-3.5 h-3.5" />
                            Mapa OSM
                          </a>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {focusedOrderId === o.id && (
                          <button
                            type="button"
                            onClick={onClearFocusOrder}
                            className="px-3 py-2 text-xs text-blue-600 hover:underline"
                          >
                            Limpar destaque
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId === o.id}
                          onClick={() => handleToggleReturn(o.id)}
                          className={`inline-flex items-center gap-1.5 rounded-xl font-bold border transition-colors ${
                            handlebarMode ? 'px-4 py-3.5 text-base' : 'px-3 py-2.5 text-xs'
                          } ${
                            o.has_return === 1
                              ? 'bg-purple-700 border-purple-700 text-white'
                              : 'border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 hover:bg-purple-50 dark:hover:bg-purple-950/40'
                          }`}
                        >
                          <RotateCcw className={handlebarMode ? 'w-5 h-5' : 'w-3.5 h-3.5'} />
                          {o.has_return === 1 ? 'Com Retorno ✓' : 'Com Retorno'}
                        </button>
                        {(o.status === 'accepted' || o.status === 'in_transit') && !o.arrived_at && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() => handleArrive(o)}
                            className={`inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold ${
                              handlebarMode ? 'px-5 py-3.5 text-base' : 'px-3.5 py-2.5 text-xs'
                            }`}
                          >
                            <MapPin className={handlebarMode ? 'w-5 h-5' : 'w-3.5 h-3.5'} />
                            Cheguei ao local
                          </button>
                        )}
                        {o.status === 'accepted' && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() => handleCollect(o.id)}
                            className={`rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-extrabold ${
                              handlebarMode ? 'px-5 py-3.5 text-base' : 'px-4 py-2.5 text-xs'
                            }`}
                          >
                            2. Coletado
                          </button>
                        )}
                        {(o.status === 'accepted' || o.status === 'collected') && (
                          <button
                            type="button"
                            disabled={busyId === o.id}
                            onClick={() => handleStartTransit(o.id)}
                            className={`rounded-xl bg-purple-700 hover:bg-purple-800 text-white font-extrabold ${
                              handlebarMode ? 'px-5 py-3.5 text-base' : 'px-4 py-2.5 text-xs'
                            }`}
                          >
                            3. Em rota de entrega
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setDeliveringOrder(o);
                            setConfirmFinishDelivery(false);
                            setReceiverName('');
                            setDeliveryNote('');
                            setPhotoData('');
                            setSignatureData('');
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-extrabold ${
                            handlebarMode ? 'px-5 py-4 text-lg' : 'px-4 py-2.5 text-xs'
                          }`}
                        >
                          <CheckCircle2 className={handlebarMode ? 'w-5 h-5' : 'w-4 h-4'} />
                          4. Finalizar Entrega (Foto + Nome)
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
                );
              })}
            </div>
          )}

          {/* Available Waiting Rides */}
          <div className="space-y-3">
            <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
              Corridas Disponíveis ({waitingOrders.length})
            </h3>
            {waitingOrders.length === 0 ? (
              <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-8 text-center text-sm text-zinc-500">
                {user.is_online === 1
                  ? 'Nenhuma corrida aguardando no momento. Você receberá um alerta sonoro automático assim que surgir.'
                  : 'Fique Disponível para visualizar e receber novas corridas.'}
              </div>
            ) : (
              waitingOrders.map((o) => {
                const isAssignedToMe = o.courier_id === user.id;
                const previewPct = isAssignedToMe
                  ? Number(o.courier_percent ?? myCourierPercent)
                  : myCourierPercent;
                const previewAmount = isAssignedToMe
                  ? Number(o.courier_amount || 0)
                  : Number(((Number(o.total_amount || 0) * previewPct) / 100).toFixed(2));
                const pickupKm =
                  o.pickup_lat != null && o.pickup_lng != null
                    ? haversineKm(courierLat, courierLng, o.pickup_lat, o.pickup_lng)
                    : null;
                const routeKm =
                  o.pickup_lat != null &&
                  o.pickup_lng != null &&
                  o.delivery_lat != null &&
                  o.delivery_lng != null
                    ? haversineKm(o.pickup_lat, o.pickup_lng, o.delivery_lat, o.delivery_lng)
                    : null;
                const pickupEtaMin =
                  pickupKm != null ? Math.max(2, Math.round((pickupKm / 30) * 60)) : null;
                const myNotifiedEntry = o.notified_couriers?.find(
                  (n) => Number(n.courier_id) === user.id
                );
                const acceptWindowStartIso =
                  o.assigned_at || myNotifiedEntry?.notified_at || o.last_alert_at || o.created_at;
                const acceptWindowSec = o.assignment_type === 'auto' ? 30 : 90;
                const autoOfferSecLeft = acceptWindowStartIso
                  ? Math.max(
                      0,
                      Math.ceil(
                        (acceptWindowSec * 1000 - (nowMs - new Date(acceptWindowStartIso).getTime())) /
                          1000
                      )
                    )
                  : null;
                const waitingElapsed = formatMmSs(nowMs - new Date(o.created_at).getTime());

                return (
                <div
                  key={o.id}
                  id={`courier-waiting-${o.id}`}
                  className={`bg-white dark:bg-zinc-900 rounded-2xl border-2 shadow-sm ${
                    handlebarMode ? 'p-5 sm:p-6 space-y-5' : 'p-4 sm:p-5 space-y-4'
                  } ${
                    isAssignedToMe || o.is_full === 1 || focusedOrderId === o.id
                      ? 'border-orange-500'
                      : 'border-zinc-200 dark:border-zinc-800'
                  }`}
                >
                  {isAssignedToMe && (
                    <div className={`rounded-lg bg-blue-50 dark:bg-blue-950/50 border border-blue-300 dark:border-blue-700 px-3 py-2 flex flex-wrap items-center justify-between gap-2 font-bold text-blue-800 dark:text-blue-200 ${
                      handlebarMode ? 'text-sm' : 'text-xs'
                    }`}>
                      <span>
                        {o.assignment_type === 'auto'
                          ? 'Corrida encaminhada para você — veja todos os detalhes e clique em ACEITAR ou RECUSAR (não penaliza)'
                          : 'Corrida atribuída pela Central para você — clique em ACEITAR ou RECUSAR'}
                      </span>
                      {autoOfferSecLeft != null && autoOfferSecLeft > 0 && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded bg-orange-600 text-white font-mono">
                          <Clock className="w-3.5 h-3.5" />
                          {autoOfferSecLeft}s para aceitar
                        </span>
                      )}
                    </div>
                  )}

                  {/* Header meta */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className={`flex flex-wrap items-center gap-2 text-zinc-500 ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                      <span className={`font-mono font-extrabold text-purple-900 dark:text-purple-300 ${handlebarMode ? 'text-lg' : 'text-sm'}`}>
                        {o.order_code}
                      </span>
                      {o.is_full === 1 && (
                        <span className="px-2 py-0.5 rounded bg-purple-700 text-white font-bold">
                          FULL · EXCLUSIVA
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 font-mono font-semibold">
                        <Clock className="w-3 h-3 text-orange-600" />
                        Há {waitingElapsed}
                      </span>
                      {autoOfferSecLeft != null && autoOfferSecLeft > 0 && !isAssignedToMe && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-orange-600 text-white font-mono font-bold tabular-nums">
                          <Clock className="w-3 h-3" />
                          Aceite rápido: {autoOfferSecLeft}s
                        </span>
                      )}
                      {o.has_return === 1 && <span className="font-semibold text-purple-700 dark:text-purple-300">· Ida e Volta</span>}
                      <span>· {formatPaymentMethodLabel(o.payment_method)}</span>
                    </div>
                    <div className={`font-bold text-zinc-900 dark:text-zinc-100 ${handlebarMode ? 'text-lg' : 'text-sm'}`}>
                      {o.client_name}
                    </div>
                  </div>

                  {/* BIG Value + Distance Hero Block */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl bg-orange-50 dark:bg-orange-950/40 border-2 border-orange-300 dark:border-orange-700 p-3.5 sm:p-4">
                      <div className={`font-extrabold uppercase tracking-wide text-orange-800 dark:text-orange-300 ${handlebarMode ? 'text-xs sm:text-sm' : 'text-[11px]'}`}>
                        Seu ganho ({previewPct}%)
                      </div>
                      <div className={`font-display font-black text-orange-600 dark:text-orange-400 tabular-nums leading-none mt-1 ${
                        handlebarMode ? 'text-4xl sm:text-5xl' : 'text-3xl sm:text-4xl'
                      }`}>
                        {formatCurrency(previewAmount)}
                      </div>
                      <div className={`text-zinc-600 dark:text-zinc-400 tabular-nums mt-1 font-medium ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                        Total: {formatCurrency(o.total_amount)}
                      </div>
                    </div>

                    <div className="rounded-xl bg-blue-50 dark:bg-blue-950/40 border-2 border-blue-300 dark:border-blue-700 p-3.5 sm:p-4">
                      <div className={`font-extrabold uppercase tracking-wide text-blue-800 dark:text-blue-300 flex items-center gap-1 ${handlebarMode ? 'text-xs sm:text-sm' : 'text-[11px]'}`}>
                        <Route className="w-3.5 h-3.5 shrink-0" />
                        Distância
                      </div>
                      <div className={`font-display font-black text-blue-700 dark:text-blue-300 tabular-nums leading-none mt-1 ${
                        handlebarMode ? 'text-4xl sm:text-5xl' : 'text-3xl sm:text-4xl'
                      }`}>
                        {routeKm != null
                          ? `${routeKm.toFixed(1)} km`
                          : pickupKm != null
                          ? `${pickupKm.toFixed(1)} km`
                          : '-- km'}
                      </div>
                      <div className={`text-zinc-600 dark:text-zinc-400 tabular-nums mt-1 font-medium ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                        {pickupKm != null
                          ? `Retirada a ${pickupKm.toFixed(1)} km (~${pickupEtaMin} min)`
                          : 'Trajeto estimado'}
                      </div>
                    </div>
                  </div>

                  {/* BIG Pickup & Delivery Addresses */}
                  <div className="space-y-2.5">
                    <div className="rounded-xl border-l-4 border-orange-500 bg-orange-50/70 dark:bg-orange-950/25 p-3.5 sm:p-4">
                      <div className={`font-black uppercase tracking-wide text-orange-700 dark:text-orange-400 mb-0.5 ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                        Retirada (Coleta)
                      </div>
                      <div className={`font-extrabold text-zinc-900 dark:text-white leading-snug ${
                        handlebarMode ? 'text-2xl sm:text-3xl' : 'text-lg sm:text-xl'
                      }`}>
                        {o.pickup_address}
                      </div>
                      <div className={`font-semibold text-zinc-600 dark:text-zinc-300 mt-0.5 ${
                        handlebarMode ? 'text-lg' : 'text-sm'
                      }`}>
                        {o.pickup_neighborhood}, {o.pickup_city}
                      </div>
                    </div>

                    <div className="rounded-xl border-l-4 border-purple-600 bg-purple-50/70 dark:bg-purple-950/25 p-3.5 sm:p-4">
                      <div className={`font-black uppercase tracking-wide text-purple-700 dark:text-purple-300 mb-0.5 ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                        Entrega
                      </div>
                      <div className={`font-extrabold text-zinc-900 dark:text-white leading-snug ${
                        handlebarMode ? 'text-2xl sm:text-3xl' : 'text-lg sm:text-xl'
                      }`}>
                        {o.delivery_address}
                      </div>
                      <div className={`font-semibold text-zinc-600 dark:text-zinc-300 mt-0.5 ${
                        handlebarMode ? 'text-lg' : 'text-sm'
                      }`}>
                        {o.delivery_neighborhood}, {o.delivery_city}
                      </div>
                    </div>

                    {Array.isArray(o.extra_stops) && o.extra_stops.length > 0 && (
                      <div className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 px-3 py-2 space-y-1">
                        <div className={`font-black uppercase tracking-wide text-indigo-700 dark:text-indigo-300 ${handlebarMode ? 'text-xs' : 'text-[11px]'}`}>
                          + {o.extra_stops.length} parada{o.extra_stops.length > 1 ? 's' : ''} extra{o.extra_stops.length > 1 ? 's' : ''} nesta corrida
                        </div>
                        {o.extra_stops.map((stop, idx) => (
                          <div key={stop.id} className={`text-zinc-700 dark:text-zinc-200 font-medium ${handlebarMode ? 'text-sm' : 'text-xs'}`}>
                            {idx + 1}. ({stop.type === 'pickup' ? 'Retirada' : 'Entrega'}) {stop.address}
                            {stop.neighborhood ? ` — ${stop.neighborhood}` : ''}
                          </div>
                        ))}
                      </div>
                    )}

                    {o.notes && (
                      <div className={`rounded-lg bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-blue-800 dark:text-blue-200 font-semibold ${
                        handlebarMode ? 'text-base' : 'text-xs sm:text-sm'
                      }`}>
                        Obs: {o.notes}
                      </div>
                    )}
                    {o.courier_instructions && (
                      <div className={`rounded-xl border-2 border-amber-500 bg-amber-100 dark:bg-amber-950/70 px-3.5 py-2.5 font-extrabold text-amber-950 dark:text-amber-100 animate-pulse ${
                        handlebarMode ? 'text-lg' : 'text-sm'
                      }`}>
                        ⚡ ATENÇÃO MOTOBOY: {o.courier_instructions}
                      </div>
                    )}
                  </div>

                  {/* Quick route preview in Waze / Google Maps */}
                  {(() => {
                    const pickupQuery = encodeURIComponent(
                      formatStopAddressForGps(o.pickup_address, o.pickup_neighborhood, o.pickup_city)
                    );
                    const hasPickupCoords =
                      o.pickup_lat != null &&
                      o.pickup_lng != null &&
                      !isSuspiciousGenericCentroPin(
                        o.pickup_lat,
                        o.pickup_lng,
                        o.pickup_neighborhood,
                        o.pickup_address
                      );
                    return (
                      <div className="grid grid-cols-2 gap-2">
                        <a
                          href={
                            hasPickupCoords
                              ? `https://waze.com/ul?ll=${o.pickup_lat},${o.pickup_lng}&navigate=yes`
                              : `https://waze.com/ul?q=${pickupQuery}&navigate=yes`
                          }
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => handleOpenVerifiedNavigation(e, o, 'pickup', 'waze')}
                          className={`inline-flex items-center justify-center gap-1.5 rounded-xl border-2 border-sky-400 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200 font-extrabold hover:bg-sky-100 dark:hover:bg-sky-900/50 ${
                            handlebarMode ? 'py-3.5 text-base' : 'py-2.5 text-xs sm:text-sm'
                          }`}
                        >
                          <Navigation className="w-4 h-4" />
                          {navLoadingKey === `${o.id}-pickup-waze` ? 'Verificando...' : 'Ver no Waze'}
                        </a>
                        <a
                          href={
                            hasPickupCoords
                              ? `https://www.google.com/maps/dir/?api=1&destination=${o.pickup_lat},${o.pickup_lng}&travelmode=driving&dir_action=navigate`
                              : `https://www.google.com/maps/dir/?api=1&destination=${pickupQuery}&travelmode=driving&dir_action=navigate`
                          }
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => handleOpenVerifiedNavigation(e, o, 'pickup', 'maps')}
                          className={`inline-flex items-center justify-center gap-1.5 rounded-xl border-2 border-emerald-400 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 font-extrabold hover:bg-emerald-100 dark:hover:bg-emerald-900/50 ${
                            handlebarMode ? 'py-3.5 text-base' : 'py-2.5 text-xs sm:text-sm'
                          }`}
                        >
                          <ExternalLink className="w-4 h-4" />
                          {navLoadingKey === `${o.id}-pickup-maps` ? 'Verificando...' : 'Google Maps'}
                        </a>
                      </div>
                    );
                  })()}

                  <div className="space-y-2.5 pt-2 border-t border-zinc-100 dark:border-zinc-800">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <button
                        type="button"
                        disabled={busyId === o.id}
                        onClick={() => {
                          setRejectingOrder(o);
                          setRejectReasonChoice('Valor não compensa');
                          setRejectReasonCustom('');
                        }}
                        className={`rounded-xl border-2 border-red-300 dark:border-red-800 font-black text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 ${
                          handlebarMode ? 'px-5 py-4 text-lg' : 'px-4 py-3 text-sm'
                        }`}
                      >
                        RECUSAR
                      </button>
                      <button
                        type="button"
                        disabled={busyId === o.id || hasFullLock}
                        onClick={() => handleAccept(o.id)}
                        className={`sm:col-span-2 rounded-xl bg-orange-600 hover:bg-orange-700 active:scale-[0.99] text-white font-black shadow-sm disabled:opacity-50 transition-all ${
                          handlebarMode ? 'px-6 py-4 text-xl' : 'px-5 py-3 text-base'
                        }`}
                      >
                        ACEITAR CORRIDA
                      </button>
                    </div>
                    <div className="text-[11px] text-zinc-500 text-center">
                      Recusar não penaliza — passa automaticamente para o próximo motoboy.
                    </div>
                  </div>
                </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {tab === 'finished' && (
        <div className="space-y-6">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                Corridas ({courierHistoryOrders.length})
              </h3>
              <span className="text-xs text-blue-600 dark:text-blue-400">Somente visualização</span>
            </div>
            {courierHistoryOrders.length === 0 ? (
              <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-8 text-center text-sm text-zinc-500">
                Nenhuma corrida no seu histórico ainda.
              </div>
            ) : (
              courierHistoryOrders.map((o) => (
                <div
                  key={o.id}
                  className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="flex items-center gap-4">
                    {o.delivery_photo_data && (
                      <img
                        src={o.delivery_photo_data}
                        alt="Foto entrega"
                        loading="lazy"
                        decoding="async"
                        className="w-16 h-16 rounded-lg object-cover border border-zinc-200 dark:border-zinc-700"
                      />
                    )}
                    <div className="space-y-1 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-purple-900 dark:text-purple-300">
                          {o.order_code} · {o.client_name}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                            o.status === 'delivered'
                              ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200'
                              : 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200'
                          }`}
                        >
                          {o.status === 'delivered'
                            ? 'Entregue'
                            : o.status === 'in_transit'
                            ? 'Em rota de entrega'
                            : o.status === 'collected'
                            ? 'Coletado'
                            : 'Motoboy a caminho'}
                        </span>
                        {o.has_return === 1 && (
                          <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 text-[11px] font-bold">
                            Com Retorno
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-zinc-500">
                        Coleta: {o.pickup_address} → Entrega: {o.delivery_address} — {o.delivery_neighborhood}, {o.delivery_city}
                      </div>
                      {o.status === 'delivered' ? (
                        <div className="text-xs font-medium text-blue-700 dark:text-blue-300">
                          Recebido por: {o.receiver_name || '—'} · {formatDateTime(o.delivered_at)}
                        </div>
                      ) : (
                        <div className="text-xs font-medium text-orange-700 dark:text-orange-400">
                          Aceita em {formatDateTime(o.accepted_at)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="text-right space-y-0.5 tabular-nums">
                    <div className="text-xs font-semibold text-orange-600 dark:text-orange-400">
                      Corrida ({o.courier_percent ?? myCourierPercent}%): {formatCurrency(o.courier_amount)}
                    </div>
                    {Number(o.tip_amount || 0) > 0 && (
                      <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                        Gorjeta (100% sua): {formatCurrency(Number(o.tip_amount || 0))}
                      </div>
                    )}
                    <div className="font-display text-lg font-bold text-zinc-900 dark:text-white">
                      Total: {formatCurrency(Number(o.courier_amount || 0) + Number(o.tip_amount || 0))}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Read-only event log for courier (no delete button) */}
          {history.length > 0 && (
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                <span className="font-semibold text-sm text-purple-900 dark:text-purple-300">
                  Registro de Eventos ({history.length})
                </span>
                <span className="text-xs text-blue-600 dark:text-blue-400">Somente visualização</span>
              </div>
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800 max-h-80 overflow-y-auto">
                {history.map((h) => (
                  <div key={h.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-mono font-bold text-purple-800 dark:text-purple-300 mr-2">
                        {h.order_code}
                      </span>
                      <span className="text-zinc-700 dark:text-zinc-300">{h.details}</span>
                    </div>
                    <span className="text-zinc-400 whitespace-nowrap">{formatDateTime(h.created_at)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'stats' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-4">
              <div className="text-xs text-zinc-500">Corridas Hoje</div>
              <div className="font-display text-2xl font-bold text-purple-900 dark:text-purple-200 mt-1 tabular-nums">
                {performanceStats.todayCount}
              </div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-orange-200 dark:border-orange-900 rounded-2xl p-4">
              <div className="text-xs text-zinc-500">Ganhos Hoje</div>
              <div className="font-display text-xl font-bold text-orange-600 dark:text-orange-400 mt-1 tabular-nums">
                Corrida {formatCurrency(performanceStats.todayEarned)}
              </div>
              {performanceStats.todayTips > 0 && (
                <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
                  + Gorjeta {formatCurrency(performanceStats.todayTips)}
                </div>
              )}
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-4">
              <div className="text-xs text-zinc-500">Média por Corrida</div>
              <div className="font-display text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1 tabular-nums">
                {formatCurrency(performanceStats.avgPerRide)}
              </div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-4">
              <div className="text-xs text-zinc-500">Recebido no Mês ({performanceStats.monthCount})</div>
              <div className="font-display text-xl font-bold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
                Corrida {formatCurrency(performanceStats.monthEarned)}
              </div>
              {performanceStats.monthTips > 0 && (
                <div className="text-xs font-bold text-emerald-700 dark:text-emerald-300 tabular-nums mt-0.5">
                  + Gorjeta {formatCurrency(performanceStats.monthTips)}
                </div>
              )}
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-amber-200 dark:border-amber-900 rounded-2xl p-4 col-span-2 lg:col-span-1">
              <div className="text-xs text-zinc-500">Avaliação Média</div>
              <div className="font-display text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1 flex items-center gap-1.5 tabular-nums">
                <Star className="w-5 h-5 fill-amber-500 text-amber-500" />
                {performanceStats.avgRating != null ? performanceStats.avgRating.toFixed(1) : '—'}
                <span className="text-xs font-normal text-zinc-500">
                  ({performanceStats.ratingCount})
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Hour Distribution Chart */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div>
                <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                  Corridas por Faixa de Horário
                </h3>
                <p className="text-xs text-zinc-500">
                  Horários em que você mais realiza entregas e quanto fatura em cada turno.
                </p>
              </div>
              <div className="space-y-3">
                {performanceStats.hourBuckets.map((b) => {
                  const pct = Math.round((b.count / performanceStats.maxHourCount) * 100);
                  return (
                    <div key={b.key} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-zinc-700 dark:text-zinc-200">{b.label}</span>
                        <span className="font-mono text-zinc-500 tabular-nums">
                          {b.count} corrida(s) · <strong className="text-orange-600 dark:text-orange-400">{formatCurrency(b.earned)}</strong>
                        </span>
                      </div>
                      <div className="h-3 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-orange-500 to-purple-700 transition-all"
                          style={{ width: `${b.count === 0 ? 0 : Math.max(6, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Weekday Distribution Chart */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div>
                <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                  Corridas por Dia da Semana
                </h3>
                <p className="text-xs text-zinc-500">
                  Comparativo semanal de volume de entregas concluídas.
                </p>
              </div>
              <div className="grid grid-cols-7 gap-2 items-end h-44 pt-4">
                {performanceStats.weekdayBuckets.map((w) => {
                  const hPct =
                    w.count === 0
                      ? 4
                      : Math.max(14, Math.round((w.count / performanceStats.maxWeekdayCount) * 100));
                  return (
                    <div key={w.dayIdx} className="flex flex-col items-center justify-end h-full gap-1.5">
                      <span className="text-[11px] font-mono font-bold text-purple-900 dark:text-purple-200 tabular-nums">
                        {w.count}
                      </span>
                      <div className="w-full max-w-[34px] flex-1 flex items-end bg-zinc-100 dark:bg-zinc-800 rounded-t-lg overflow-hidden">
                        <div
                          className="w-full bg-orange-600 rounded-t-lg transition-all"
                          style={{ height: `${hPct}%` }}
                        />
                      </div>
                      <span className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400">
                        {w.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Acceptance & Refusal Metrics */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                  Desempenho: Aceites e Recusas
                </h3>
                {performanceStats.acceptanceRate != null && (
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold tabular-nums">
                    {performanceStats.acceptanceRate}% de aceite
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 p-3">
                  <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">Aceitas</div>
                  <div className="font-display text-2xl font-black text-emerald-700 dark:text-emerald-300 tabular-nums mt-0.5">
                    {performanceStats.acceptedCount}
                  </div>
                </div>
                <div className="rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 p-3">
                  <div className="text-[11px] font-semibold text-red-700 dark:text-red-300">Recusadas</div>
                  <div className="font-display text-2xl font-black text-red-600 dark:text-red-400 tabular-nums mt-0.5">
                    {performanceStats.rejectedCount}
                  </div>
                </div>
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 p-3">
                  <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">Avaliações</div>
                  <div className="font-display text-2xl font-black text-amber-600 dark:text-amber-400 tabular-nums mt-0.5">
                    {performanceStats.ratingCount} ★
                  </div>
                </div>
              </div>
            </div>

            {/* Cash in Hand / Financial Settlement Control */}
            <div className="bg-white dark:bg-zinc-900 border border-amber-300 dark:border-amber-800 rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-amber-900 dark:text-amber-300">
                  Controle de Dinheiro (Acerto com a Central)
                </h3>
                <span className="text-xs font-semibold text-zinc-500">
                  {performanceStats.cashRidesCount} corrida(s) em dinheiro
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 p-2.5">
                  <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">Em Dinheiro Hoje</div>
                  <div className="font-display text-base sm:text-lg font-extrabold text-amber-700 dark:text-amber-300 tabular-nums mt-0.5">
                    {formatCurrency(performanceStats.todayCashCollected)}
                  </div>
                </div>
                <div className="rounded-xl bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200 dark:border-zinc-700 p-2.5">
                  <div className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-300">Dinheiro Acumulado</div>
                  <div className="font-display text-base sm:text-lg font-extrabold text-zinc-900 dark:text-white tabular-nums mt-0.5">
                    {formatCurrency(performanceStats.totalCashCollected)}
                  </div>
                </div>
                <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-2.5">
                  <div className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">Saldo Estimado</div>
                  {(() => {
                    const net =
                      performanceStats.totalEarned +
                      performanceStats.totalTips -
                      performanceStats.totalCashCollected;
                    return (
                      <div
                        className={`font-display text-base sm:text-lg font-extrabold tabular-nums mt-0.5 ${
                          net >= 0
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {formatCurrency(net)}
                      </div>
                    );
                  })()}
                </div>
              </div>
              <p className="text-[11px] text-zinc-500">
                Valores recebidos em dinheiro nas entregas são abatidos automaticamente no acerto financeiro com a Central.
              </p>
            </div>
          </div>

          {/* Client Ratings Feedback List */}
          {performanceStats.ratedRides.length > 0 && (
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                <span className="font-semibold text-sm text-purple-900 dark:text-purple-300">
                  Avaliações dos Clientes ({performanceStats.ratingCount})
                </span>
                <span className="text-xs font-bold text-amber-600">
                  Média: {performanceStats.avgRating != null ? performanceStats.avgRating.toFixed(1) : '—'} ★
                </span>
              </div>
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {performanceStats.ratedRides.map((r) => (
                  <div key={r.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-bold text-purple-800 dark:text-purple-300">{r.order_code}</span>
                        <span className="font-semibold text-zinc-800 dark:text-zinc-200">{r.client_name}</span>
                        <span className="text-amber-500 font-bold">
                          {'★'.repeat(Math.round(r.rating))}{'☆'.repeat(Math.max(0, 5 - Math.round(r.rating)))}
                        </span>
                      </div>
                      {r.comment && <p className="text-zinc-600 dark:text-zinc-400 italic">"{r.comment}"</p>}
                    </div>
                    <span className="text-zinc-400 whitespace-nowrap">{formatDateTime(r.delivered_at)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-bold text-purple-900 dark:text-purple-200">
                Total Acumulado de Entregas Concluídas ({performanceStats.totalCount})
              </div>
              <div className="text-xs text-zinc-500">
                Chave PIX cadastrada: <span className="font-mono font-semibold">{user.pix_key || 'Não informada (configure em Meu Perfil)'}</span>
              </div>
            </div>
            <div className="text-right tabular-nums">
              <div className="text-xs font-semibold text-orange-600 dark:text-orange-400">
                Corridas: {formatCurrency(performanceStats.totalEarned)}
              </div>
              <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                Gorjetas (100% suas): {formatCurrency(performanceStats.totalTips)}
              </div>
              <div className="font-display text-2xl font-bold text-zinc-900 dark:text-white">
                Total: {formatCurrency(performanceStats.totalEarned + performanceStats.totalTips)}
              </div>
            </div>
          </div>

          {/* Extrato detalhado com Corrida e Gorjeta em linhas separadas */}
          {finishedOrders.length > 0 && (
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
                <span className="font-semibold text-sm text-purple-900 dark:text-purple-300">
                  Extrato Detalhado — Corrida e Gorjeta Separadas
                </span>
                <span className="text-xs text-zinc-500">100% da gorjeta é sua</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs sm:text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-4 py-3">Data</th>
                      <th className="text-left px-4 py-3">Corrida / Lançamento</th>
                      <th className="text-left px-4 py-3">Cliente</th>
                      <th className="text-right px-4 py-3">Valor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {finishedOrders.flatMap((o) => {
                      const rows = [
                        <tr key={`ride-${o.id}`}>
                          <td className="px-4 py-2.5 text-xs text-zinc-500 whitespace-nowrap">
                            {formatDateTime(o.delivered_at || o.created_at)}
                          </td>
                          <td className="px-4 py-2.5 font-semibold text-zinc-800 dark:text-zinc-200">
                            <span className="font-mono font-bold text-purple-800 dark:text-purple-300 mr-1.5">
                              {o.order_code}
                            </span>
                            Valor da Corrida ({o.courier_percent ?? myCourierPercent}%)
                          </td>
                          <td className="px-4 py-2.5 text-xs text-zinc-600 dark:text-zinc-400">
                            {o.client_name}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-orange-600 dark:text-orange-400 tabular-nums">
                            {formatCurrency(o.courier_amount)}
                          </td>
                        </tr>,
                      ];
                      if (Number(o.tip_amount || 0) > 0) {
                        rows.push(
                          <tr key={`tip-${o.id}`} className="bg-emerald-50/40 dark:bg-emerald-950/15">
                            <td className="px-4 py-2 text-xs text-zinc-500 whitespace-nowrap">
                              {formatDateTime(o.rated_at || o.delivered_at || o.created_at)}
                            </td>
                            <td className="px-4 py-2 font-semibold text-emerald-700 dark:text-emerald-300">
                              <span className="font-mono font-bold mr-1.5">{o.order_code}</span>
                              Gorjeta do Cliente (100% Motoboy)
                            </td>
                            <td className="px-4 py-2 text-xs text-zinc-600 dark:text-zinc-400">
                              {o.client_name}
                            </td>
                            <td className="px-4 py-2 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                              + {formatCurrency(Number(o.tip_amount || 0))}
                            </td>
                          </tr>
                        );
                      }
                      return rows;
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'profile' && (
        <form
          onSubmit={handleSaveProfile}
          className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 sm:p-6 space-y-5 max-w-2xl"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 dark:border-zinc-800 pb-4">
            <div className="flex items-center gap-3">
              {profPhotoData ? (
                <img
                  src={profPhotoData}
                  alt={profName}
                  loading="lazy"
                  decoding="async"
                  className="w-16 h-16 rounded-full object-cover border-2 border-orange-500"
                />
              ) : (
                <div className="w-16 h-16 rounded-full bg-purple-900 text-white font-display font-bold flex items-center justify-center text-lg">
                  {profName?.slice(0, 2).toUpperCase() || 'MT'}
                </div>
              )}
              <div>
                <h2 className="font-display text-lg font-bold text-purple-900 dark:text-purple-200">
                  Meu Perfil & Zona de Atuação
                </h2>
                <div className="text-xs text-zinc-500">
                  {user.registration_number} · Divisão atual: {myCourierPercent}% Motoboy / {100 - myCourierPercent}% Central
                </div>
              </div>
            </div>
            <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-orange-300 dark:border-orange-700 text-xs font-semibold text-orange-700 dark:text-orange-300 cursor-pointer hover:bg-orange-50 dark:hover:bg-orange-950/30">
              <Camera className="w-4 h-4" />
              Alterar Foto
              <input
                type="file"
                accept="image/*"
                onChange={handleProfilePhotoSelected}
                className="hidden"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Nome Completo *
              </label>
              <input
                type="text"
                required
                value={profName}
                onChange={(e) => setProfName(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Telefone / WhatsApp
              </label>
              <input
                type="text"
                value={profPhone}
                onChange={(e) => setProfPhone(e.target.value)}
                placeholder="(41) 99999-1234"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Placa da Moto
              </label>
              <input
                type="text"
                value={profPlate}
                onChange={(e) => setProfPlate(e.target.value.toUpperCase())}
                placeholder="ABC-1D23"
                className="w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Modelo da Moto
              </label>
              <input
                type="text"
                value={profVehicle}
                onChange={(e) => setProfVehicle(e.target.value)}
                placeholder="Ex: Honda CG 160 Titan"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Chave PIX para Recebimento dos Repasses
              </label>
              <input
                type="text"
                value={profPixKey}
                onChange={(e) => setProfPixKey(e.target.value)}
                placeholder="CPF, e-mail, telefone ou chave aleatória"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
          </div>

          <div className="rounded-xl border border-purple-200 dark:border-purple-900 bg-purple-50/50 dark:bg-purple-950/20 p-4 space-y-3">
            <div>
              <label className="block text-xs font-bold text-purple-900 dark:text-purple-200 mb-1">
                Minha Zona de Atuação
              </label>
              <SearchableSelect
                value={profZoneId}
                onChange={(val) => {
                  setProfZoneId(val);
                  if (!val) setProfRestrictZone(false);
                }}
                emptyLabel="Todas as regiões (sem zona fixa)"
                placeholder="Digite o nome da sua zona..."
                inputClassName="border-purple-300 dark:border-purple-700"
                options={zonesList.map((z) => ({
                  value: String(z.id),
                  label: z.name,
                  keywords: z.name,
                }))}
              />
            </div>

            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={profRestrictZone}
                disabled={!profZoneId}
                onChange={(e) => setProfRestrictZone(e.target.checked)}
                className="mt-0.5 rounded border-purple-400 text-orange-600 focus:ring-orange-500"
              />
              <div>
                <div className="text-sm font-bold text-purple-950 dark:text-white">
                  Receber corrida SOMENTE na minha zona de atuação
                </div>
                <div className="text-xs text-zinc-600 dark:text-zinc-400">
                  Quando ativado, o sistema mostra e alerta apenas corridas da zona selecionada acima.
                </div>
              </div>
            </label>
          </div>

          {(() => {
            const ringtoneSummary = getActiveRingtoneSummary();
            const hasPersonal = Boolean(ringtoneSummary.personalName);
            const activeDisplay = ringtoneSummary.personalName
              ? `🎵 ${ringtoneSummary.personalName} (neste aparelho)`
              : settings?.custom_ringtone_name || ringtoneSummary.appName
              ? `🎵 ${settings?.custom_ringtone_name || ringtoneSummary.appName} (da Central)`
              : `🔊 ${MAIN_RINGTONE_NAME} (padrão)`;
            return (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-4 space-y-3">
            <div className="min-w-0">
              <div className="text-xs font-bold text-purple-900 dark:text-purple-200">
                Som de Nova Corrida & Permissões
              </div>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Corrida nova toca o som abaixo e depois fala claramente <strong>&ldquo;Super Express&rdquo;</strong>. Ativo agora: <strong className="text-zinc-800 dark:text-zinc-200">{activeDisplay}</strong>
              </p>
            </div>

            <AudioFilePicker
              disabled={uploadingCourierRingtone}
              busyLabel="Carregando..."
              onFileSelected={processCourierRingtoneFile}
              onFeedbackError={(msg) => {
                setFeedback('');
                setErrorMsg(msg);
              }}
            />

            <div className="flex flex-wrap items-center gap-2">
                {hasPersonal && (
                  <button
                    type="button"
                    disabled={uploadingCourierRingtone}
                    onClick={handleClearCourierRingtone}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 text-xs font-semibold hover:bg-red-50 dark:hover:bg-red-950/30"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Usar som padrão
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    unlockAudioContext();
                    playNewOrderVoiceAlert(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                >
                  <Volume2 className="w-4 h-4 text-orange-600" />
                  Testar Som + &ldquo;Super Express&rdquo;
                </button>
                <button
                  type="button"
                  onClick={() => {
                    unlockAudioContext();
                    playPrioritySirenAlert(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold"
                >
                  <Siren className="w-4 h-4" />
                  Testar Sirene (Full / Agendada)
                </button>
                {onOpenPermissions && (
                  <button
                    type="button"
                    onClick={onOpenPermissions}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    Permissões e Segundo Plano
                  </button>
                )}
                {onOpenAudioCenter && (
                  <button
                    type="button"
                    onClick={onOpenAudioCenter}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold"
                  >
                    <Headphones className="w-4 h-4" />
                    Volume, Repetições e Áudio Contínuo
                  </button>
                )}
            </div>
          </div>
            );
          })()}

          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-4 space-y-3">
            <div>
              <div className="text-xs font-bold text-purple-900 dark:text-purple-200">
                Alterar Senha de Acesso (opcional)
              </div>
              <p className="text-[11px] text-zinc-500">
                Preencha apenas se quiser trocar sua senha atual sem precisar falar com a Central.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Senha atual
                </label>
                <input
                  type="password"
                  value={profCurrentPassword}
                  onChange={(e) => setProfCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Nova senha (mín. 6)
                </label>
                <input
                  type="password"
                  value={profNewPassword}
                  onChange={(e) => setProfNewPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="••••••••"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Confirmar nova senha
                </label>
                <input
                  type="password"
                  value={profConfirmPassword}
                  onChange={(e) => setProfConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="••••••••"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingProfile}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {savingProfile ? 'Salvando...' : 'Salvar Perfil e Preferências'}
            </button>
          </div>
        </form>
      )}

      {tab === 'chat' && (
        <ChatPanel
          user={user}
          threads={chatThreads}
          latestIncomingMessage={latestIncomingMessage}
          latestDeletedMessage={latestDeletedMessage}
          preferredThreadKey={preferredChatThreadKey}
          onThreadsUpdated={onRefreshChatThreads}
        />
      )}

      {/* Delivery Completion Modal (Receiver Name + In-App Camera Photo) */}
      {deliveringOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleDeliverSubmit}
            onPaste={handleDeliverModalPaste}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
              <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                Finalizar Entrega — {deliveringOrder.order_code}
              </h3>
              <button
                type="button"
                onClick={() => {
                  stopInAppCamera();
                  setDeliveringOrder(null);
                }}
              >
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-4">

            <div>
              <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Nome de quem recebeu
              </label>
              <input
                type="text"
                required
                value={receiverName}
                onChange={(e) => setReceiverName(e.target.value)}
                placeholder="Ex: Maria da recepção"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Observação final (opcional)
              </label>
              <input
                type="text"
                value={deliveryNote}
                onChange={(e) => setDeliveryNote(e.target.value)}
                placeholder="Ex: Deixado na portaria com segurança..."
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300">
                  Foto da entrega (salva somente no app)
                </label>
              </div>
              <p className="text-[11px] text-blue-700 dark:text-blue-300">
                A foto fica gravada dentro do aplicativo junto com os dados da corrida e não vai para a galeria do celular.
              </p>

              {!cameraOpen && (
                <button
                  type="button"
                  onClick={startInAppCamera}
                  className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl border-2 border-dashed border-orange-500 dark:border-orange-600 bg-orange-50/50 dark:bg-orange-950/20 hover:bg-orange-100/70 dark:hover:bg-orange-950/40 text-sm font-semibold text-orange-800 dark:text-orange-300"
                >
                  <Camera className="w-5 h-5" />
                  {photoData ? 'Abrir câmera e tirar outra foto' : 'Abrir Câmera do Aplicativo'}
                </button>
              )}

              {cameraOpen && (
                <div className="space-y-2 rounded-xl overflow-hidden border border-zinc-300 dark:border-zinc-700 bg-black p-2">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-52 object-cover rounded-lg"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={captureInAppPhoto}
                      className="flex-1 py-2.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                    >
                      Capturar Foto Agora
                    </button>
                    <button
                      type="button"
                      onClick={stopInAppCamera}
                      className="px-3 py-2.5 rounded-lg bg-zinc-700 text-white text-xs font-medium"
                    >
                      Fechar
                    </button>
                  </div>
                </div>
              )}

              {cameraErr && (
                <div className="text-xs text-red-600 dark:text-red-400">{cameraErr}</div>
              )}

              <label className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-blue-200 dark:border-blue-800 text-xs text-blue-700 dark:text-blue-300 cursor-pointer hover:bg-blue-50 dark:hover:bg-blue-950/40">
                Ou selecionar / anexar imagem
                <input
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoSelected}
                  className="hidden"
                />
              </label>

              <div
                contentEditable
                suppressContentEditableWarning
                role="textbox"
                aria-label="Área para colar foto da entrega"
                onInput={(e) => {
                  e.currentTarget.textContent = '';
                }}
                className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-purple-300 dark:border-purple-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-[11px] text-zinc-500 dark:text-zinc-400 cursor-text focus:outline-none focus:ring-2 focus:ring-purple-500"
              >
                <ClipboardPaste className="w-3.5 h-3.5 text-purple-600 pointer-events-none select-none shrink-0" />
                <span className="pointer-events-none select-none">
                  Ou cole a foto aqui (Ctrl+V / segure e toque em Colar)
                </span>
              </div>

              {photoData && (
                <img
                  src={photoData}
                  alt="Prévia entrega"
                  className="w-full h-44 object-cover rounded-xl border border-zinc-200 dark:border-zinc-700"
                />
              )}
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                  Assinatura digital de quem recebeu (opcional)
                </label>
                {signatureData && (
                  <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                    Assinada ✓
                  </span>
                )}
              </div>
              <SignaturePad value={signatureData} onChange={setSignatureData} />
            </div>

            </div>

            <div className="px-4 sm:px-6 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  stopInAppCamera();
                  setConfirmFinishDelivery(false);
                  setDeliveringOrder(null);
                }}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submittingProof || !receiverName.trim() || !photoData}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-orange-600 hover:bg-orange-700 text-white disabled:opacity-50"
              >
                {submittingProof ? 'Salvando...' : 'Confirmar Entrega'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm before finalizing delivery ("Tem certeza que deseja finalizar?") */}
      {deliveringOrder && confirmFinishDelivery && (
        <div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
              Tem certeza que deseja finalizar?
            </h3>
            <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-300">
              A corrida <strong>{deliveringOrder.order_code}</strong> será concluída como entregue para{' '}
              <strong>{receiverName.trim()}</strong> com a foto comprovante anexada.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={submittingProof}
                onClick={() => setConfirmFinishDelivery(false)}
                className="px-4 py-2 text-xs sm:text-sm font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Não
              </button>
              <button
                type="button"
                disabled={submittingProof}
                onClick={executeDeliverSubmit}
                className="px-4 py-2 text-xs sm:text-sm font-bold rounded-lg bg-orange-600 hover:bg-orange-700 text-white disabled:opacity-50"
              >
                {submittingProof ? 'Finalizando...' : 'Sim, finalizar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Refusal Reason Modal */}
      {rejectingOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleRejectSubmit}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400">
                Recusar Corrida {rejectingOrder.order_code}
              </h3>
              <button type="button" onClick={() => setRejectingOrder(null)}>
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>

            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              Informe rapidamente o motivo da recusa para a Central acompanhar:
            </p>

            <div className="space-y-2">
              {REFUSAL_PRESETS.map((reason) => (
                <label
                  key={reason}
                  className={`flex items-center gap-2.5 p-2.5 rounded-xl border cursor-pointer text-sm ${
                    rejectReasonChoice === reason
                      ? 'border-orange-500 bg-orange-50/70 dark:bg-orange-950/30 font-semibold'
                      : 'border-zinc-200 dark:border-zinc-800'
                  }`}
                >
                  <input
                    type="radio"
                    name="rejectReason"
                    checked={rejectReasonChoice === reason}
                    onChange={() => setRejectReasonChoice(reason)}
                    className="text-orange-600 focus:ring-orange-500"
                  />
                  <span>{reason}</span>
                </label>
              ))}
            </div>

            {rejectReasonChoice === 'Outro' && (
              <div>
                <input
                  type="text"
                  required
                  value={rejectReasonCustom}
                  onChange={(e) => setRejectReasonCustom(e.target.value)}
                  placeholder="Descreva o motivo..."
                  className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRejectingOrder(null)}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Voltar
              </button>
              <button
                type="submit"
                disabled={submittingReject}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
              >
                {submittingReject ? 'Enviando...' : 'Confirmar Recusa'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Courier Urgent Help / SOS Emergency Modal */}
      {helpModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleSendHelp}
            className="bg-white dark:bg-zinc-900 border-2 border-red-600 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
                <Siren className="w-6 h-6" />
                <h3 className="font-display text-xl font-black">
                  SOS — Emergência
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setHelpModalOpen(false)}
                className="p-1 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>

            {/* Quick emergency dial buttons */}
            <div className="grid grid-cols-2 gap-2.5">
              <a
                href="tel:190"
                className="inline-flex items-center justify-center gap-2 px-3 py-3.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-white text-sm font-black"
              >
                <Phone className="w-4 h-4 text-red-400" />
                Polícia 190
              </a>
              <a
                href="tel:192"
                className="inline-flex items-center justify-center gap-2 px-3 py-3.5 rounded-xl bg-red-700 hover:bg-red-800 text-white text-sm font-black"
              >
                <Phone className="w-4 h-4" />
                SAMU 192
              </a>
              {companyTelDigits && (
                <a
                  href={`tel:${companyTelDigits}`}
                  className="col-span-2 inline-flex items-center justify-center gap-2 px-3 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-black"
                >
                  <Phone className="w-4 h-4" />
                  Ligar para a Central
                </a>
              )}
            </div>

            <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 p-3 flex items-start gap-2 text-xs text-red-900 dark:text-red-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
              <span>
                Ao enviar o alerta SOS, a Central receberá um aviso sonoro imediato com sua localização GPS atual
                {helpOrder ? ` e os dados da corrida ${helpOrder.order_code}` : ''}.
              </span>
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                <HelpCircle className="w-3.5 h-3.5 text-zinc-400" />
                O que aconteceu? (opcional)
              </label>
              <textarea
                rows={3}
                value={helpNote}
                onChange={(e) => setHelpNote(e.target.value)}
                placeholder="Ex: Acidente, assalto, pneu furou, problema na entrega..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setHelpModalOpen(false)}
                className="px-4 py-3 text-sm font-semibold rounded-xl border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={sendingHelp}
                className="inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-black rounded-xl bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
              >
                <Siren className="w-4 h-4" />
                {sendingHelp ? 'Enviando Alerta...' : 'ENVIAR ALERTA SOS AGORA'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Direct Notification Ride Spotlight (opens straight to Accept / Reject screen when notification is tapped) */}
      {focusedOrderId != null && !rejectingOrder && (() => {
        const spotlightOrder = waitingOrders.find((w) => w.id === focusedOrderId);
        const alreadyActiveForMe = myActiveOrders.some((a) => a.id === focusedOrderId);
        if (alreadyActiveForMe) return null;

        if (!spotlightOrder) {
          if (loadingFocusedOrder) {
            return (
              <div className="fixed inset-0 z-40 bg-black/70 flex items-center justify-center p-4">
                <div className="bg-white dark:bg-zinc-900 border-2 border-orange-500 rounded-2xl max-w-sm w-full p-6 text-center space-y-3 shadow-2xl">
                  <div className="w-8 h-8 mx-auto rounded-full border-4 border-orange-500 border-t-transparent animate-spin" />
                  <div className="font-display text-base font-extrabold text-zinc-900 dark:text-white">
                    Abrindo corrida da notificação...
                  </div>
                </div>
              </div>
            );
          }
          if (focusUnavailableOrderId === focusedOrderId) {
            return (
              <div className="fixed inset-0 z-40 bg-black/65 flex items-center justify-center p-4">
                <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-2xl text-center">
                  <div className="font-display text-lg font-extrabold text-zinc-900 dark:text-white">
                    Corrida indisponível
                  </div>
                  <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-300">
                    Esta corrida já foi aceita por outro motoboy, recusada ou finalizada.
                  </p>
                  <button
                    type="button"
                    onClick={onClearFocusOrder}
                    className="w-full py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold"
                  >
                    Ver corridas disponíveis
                  </button>
                </div>
              </div>
            );
          }
          return null;
        }

        const isAssignedToMe = spotlightOrder.courier_id === user.id;
        const previewPct = isAssignedToMe
          ? Number(spotlightOrder.courier_percent ?? myCourierPercent)
          : myCourierPercent;
        const previewAmount = isAssignedToMe
          ? Number(spotlightOrder.courier_amount || 0)
          : Number(((Number(spotlightOrder.total_amount || 0) * previewPct) / 100).toFixed(2));
        const pickupKm =
          spotlightOrder.pickup_lat != null && spotlightOrder.pickup_lng != null
            ? haversineKm(courierLat, courierLng, spotlightOrder.pickup_lat, spotlightOrder.pickup_lng)
            : null;
        const routeKm =
          spotlightOrder.pickup_lat != null &&
          spotlightOrder.pickup_lng != null &&
          spotlightOrder.delivery_lat != null &&
          spotlightOrder.delivery_lng != null
            ? haversineKm(
                spotlightOrder.pickup_lat,
                spotlightOrder.pickup_lng,
                spotlightOrder.delivery_lat,
                spotlightOrder.delivery_lng
              )
            : null;

        return (
          <div className="fixed inset-0 z-40 bg-black/75 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
            <div className="bg-white dark:bg-zinc-900 border-2 border-orange-500 rounded-2xl max-w-lg w-full max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
              <div className="px-5 py-3.5 bg-orange-600 text-white flex items-center justify-between gap-2 shrink-0">
                <div className="min-w-0">
                  <div className="text-[11px] font-black uppercase tracking-wider text-orange-100">
                    Corrida aberta da notificação
                  </div>
                  <div className="font-display text-lg font-black truncate">
                    {spotlightOrder.order_code} · {spotlightOrder.client_name}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onClearFocusOrder}
                  aria-label="Minimizar corrida"
                  className="p-1.5 rounded-lg hover:bg-orange-700 shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl bg-orange-50 dark:bg-orange-950/40 border border-orange-300 dark:border-orange-700 p-3">
                    <div className="text-[11px] font-extrabold uppercase text-orange-800 dark:text-orange-300">
                      Seu ganho ({previewPct}%)
                    </div>
                    <div className="font-display text-3xl font-black text-orange-600 dark:text-orange-400 tabular-nums mt-0.5">
                      {formatCurrency(previewAmount)}
                    </div>
                    <div className="text-xs text-zinc-600 dark:text-zinc-400">
                      Total: {formatCurrency(spotlightOrder.total_amount)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-300 dark:border-blue-700 p-3">
                    <div className="text-[11px] font-extrabold uppercase text-blue-800 dark:text-blue-300">
                      Distância
                    </div>
                    <div className="font-display text-3xl font-black text-blue-700 dark:text-blue-300 tabular-nums mt-0.5">
                      {routeKm != null
                        ? `${routeKm.toFixed(1)} km`
                        : pickupKm != null
                        ? `${pickupKm.toFixed(1)} km`
                        : '-- km'}
                    </div>
                    <div className="text-xs text-zinc-600 dark:text-zinc-400">
                      {pickupKm != null ? `Coleta a ${pickupKm.toFixed(1)} km` : 'Trajeto estimado'}
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="rounded-xl border-l-4 border-orange-500 bg-orange-50/80 dark:bg-orange-950/30 p-3">
                    <div className="text-[11px] font-black uppercase text-orange-700 dark:text-orange-400">
                      Retirada (Coleta)
                    </div>
                    <div className="font-extrabold text-base text-zinc-900 dark:text-white leading-snug">
                      {spotlightOrder.pickup_address}
                    </div>
                    <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 mt-0.5">
                      {spotlightOrder.pickup_neighborhood}, {spotlightOrder.pickup_city}
                    </div>
                  </div>

                  <div className="rounded-xl border-l-4 border-purple-600 bg-purple-50/80 dark:bg-purple-950/30 p-3">
                    <div className="text-[11px] font-black uppercase text-purple-700 dark:text-purple-300">
                      Entrega
                    </div>
                    <div className="font-extrabold text-base text-zinc-900 dark:text-white leading-snug">
                      {spotlightOrder.delivery_address}
                    </div>
                    <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 mt-0.5">
                      {spotlightOrder.delivery_neighborhood}, {spotlightOrder.delivery_city}
                    </div>
                  </div>

                  {spotlightOrder.notes && (
                    <div className="rounded-lg bg-blue-50 dark:bg-blue-950/40 px-3 py-2 text-xs font-semibold text-blue-800 dark:text-blue-200">
                      Obs: {spotlightOrder.notes}
                    </div>
                  )}
                  {spotlightOrder.courier_instructions && (
                    <div className="rounded-xl border border-amber-500 bg-amber-100 dark:bg-amber-950/70 px-3 py-2 text-xs font-extrabold text-amber-950 dark:text-amber-100">
                      ⚡ ATENÇÃO MOTOBOY: {spotlightOrder.courier_instructions}
                    </div>
                  )}
                </div>
              </div>

              <div className="px-4 sm:px-5 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 space-y-2">
                <div className="grid grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    disabled={busyId === spotlightOrder.id}
                    onClick={() => {
                      setRejectingOrder(spotlightOrder);
                      setRejectReasonChoice('Valor não compensa');
                      setRejectReasonCustom('');
                    }}
                    className="py-3.5 px-3 rounded-xl border-2 border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 font-black text-sm hover:bg-red-50 dark:hover:bg-red-950/40"
                  >
                    RECUSAR
                  </button>
                  <button
                    type="button"
                    disabled={busyId === spotlightOrder.id || hasFullLock}
                    onClick={() => handleAccept(spotlightOrder.id)}
                    className="col-span-2 py-3.5 px-4 rounded-xl bg-orange-600 hover:bg-orange-700 active:scale-[0.99] text-white font-black text-base shadow-sm disabled:opacity-50"
                  >
                    {busyId === spotlightOrder.id ? 'ACEITANDO...' : 'ACEITAR CORRIDA'}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={onClearFocusOrder}
                  className="w-full py-1.5 text-xs font-semibold text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
                >
                  Minimizar e ver todas as corridas
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
