import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CalendarClock, MessageCircle, Siren, X } from 'lucide-react';
import { apiFetch, getStoredToken, setStoredToken } from './utils/api';
import {
  dismissOrderNotifications,
  ensureWebPushSubscribed,
  getAlertAudioConfig,
  getBackgroundKeepaliveEnabled,
  getLastRideAlertFinishedAt,
  getPermissionMode,
  getSoundEnabled,
  hasDismissedOnboardingThisSession,
  isBackgroundConfirmed,
  isEmbeddedIframe,
  isPermissionsOnboardingCompleted,
  isRideAlertPlaying,
  isSoundConfirmed,
  markBackgroundConfirmed,
  markPermissionsOnboardingCompleted,
  markSoundConfirmed,
  playCentralTwoShotAlert,
  playChatMessageSound,
  playEmergencySiren,
  playNewOrderVoiceAlert,
  playNewRideAlert,
  playNoticeChime,
  playPrioritySirenAlert,
  readEffectiveNotificationPermission,
  registerServiceWorkerAndNotifications,
  releaseScreenWakeLock,
  requestNotificationPermission,
  requestScreenWakeLock,
  setBackgroundAudioKeepalive,
  setBackgroundKeepaliveEnabled,
  setCurrentAudioUserRole,
  setPermissionMode,
  setSoundEnabled,
  showPushNotification,
  startBackgroundRepeatWorker,
  stopAllAlertSounds,
  subscribeAlertConfigChanges,
  subscribePermissionChanges,
  syncAppCustomRingtone,
  unlockAudioContext,
  unsubscribeWebPush,
  type AlertAudioConfig,
  type AppPermissionMode,
} from './utils/audio';
import {
  stopContinuousAudio,
  subscribeContinuousAudioState,
} from './utils/continuousAudio';
import {
  checkNativeNotificationGranted,
  consumePendingNativeRideOpen,
  getNativeBatteryStatus,
  getNativeCurrentLocation,
  getNativeDeviceInfo,
  getNativeLocationPermissionStatus,
  getNativePlatform,
  initNativePushAndListeners,
  isNativeApp,
  minimizeNativeApp,
  requestAndSyncNativePush,
  resolveApiUrl,
  resolveWsUrl,
  setupNativeBackButtonHandler,
  setupNativeNetworkReconnect,
  startNativeStandbyService,
  stopNativeRideTracking,
  stopNativeStandbyService,
  subscribeNativeBatteryChanges,
  subscribeNativeLocationPermissionChanges,
  syncNativeAlertConfig,
  syncNativeTelemetrySession,
  unregisterNativePushFromServer,
} from './utils/nativeBridge';
import { formatCurrency, haversineKm } from './utils/geo';
import {
  cleanupLocalCachesWeekly,
  cleanupTransientCachesOnClose,
  flushOfflineActions,
  flushOfflineOrders,
} from './utils/offlineQueue';
import BrandHeader from './components/BrandHeader';
import AppFooter from './components/AppFooter';
import LoginView from './components/LoginView';
import ExitBackgroundModal from './components/ExitBackgroundModal';
const ClientDashboard = lazy(() => import('./components/ClientDashboard'));
const CourierDashboard = lazy(() => import('./components/CourierDashboard'));
const AdminDashboard = lazy(() => import('./components/AdminDashboard'));
const PermissionsSetupModal = lazy(() => import('./components/PermissionsSetupModal'));
const BackgroundAudioCenterModal = lazy(() => import('./components/BackgroundAudioCenterModal'));
import { OfflineIndicator, UpdatePromptBanner } from './components/PWAControls';
import type {
  AppSettings,
  ChatMessage,
  ChatThread,
  ClientPayment,
  CourierWhatsAppDispatchLog,
  CourierWhatsAppStatus,
  Notice,
  Order,
  OrderHistoryEvent,
  SecurityAlert,
  UserProfile,
  WhatsAppOutboxItem,
  Zone,
} from './types';

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('se_theme') === 'dark';
    } catch {
      return false;
    }
  });

  const [booting, setBooting] = useState(true);
  const [publicInfo, setPublicInfo] = useState<Partial<AppSettings> | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);

  const [orders, setOrders] = useState<Order[]>([]);
  const [history, setHistory] = useState<OrderHistoryEvent[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  const [payments, setPayments] = useState<ClientPayment[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [chatThreads, setChatThreads] = useState<ChatThread[]>([]);
  const [latestIncomingMessage, setLatestIncomingMessage] = useState<{
    thread_key: string;
    message: ChatMessage;
  } | null>(null);
  const [latestDeletedMessage, setLatestDeletedMessage] = useState<{
    thread_key: string;
    message_id: number;
  } | null>(null);
  const [forcedLogoutMsg, setForcedLogoutMsg] = useState('');
  const [chatToast, setChatToast] = useState<{ sender: string; preview: string } | null>(null);
  const [securityAlerts, setSecurityAlerts] = useState<SecurityAlert[]>([]);

  const [togglingOnline, setTogglingOnline] = useState(false);
  const [focusedOrderId, setFocusedOrderId] = useState<number | null>(null);
  const [loudBannerOrder, setLoudBannerOrder] = useState<Order | null>(null);
  const [loudBannerReceivedAt, setLoudBannerReceivedAt] = useState<number>(Date.now());
  const [loudBannerNowMs, setLoudBannerNowMs] = useState<number>(Date.now());
  const [latestWhatsAppItem, setLatestWhatsAppItem] = useState<WhatsAppOutboxItem | null>(null);
  const [liveCourierWaStatus, setLiveCourierWaStatus] = useState<CourierWhatsAppStatus | null>(null);
  const [latestCourierWaDispatch, setLatestCourierWaDispatch] =
    useState<CourierWhatsAppDispatchLog | null>(null);
  const [latestDelayedEvent, setLatestDelayedEvent] = useState<{
    order: Order;
    delay_minutes: number;
    reason: string;
    at: string;
  } | null>(null);
  const [scheduleBanner, setScheduleBanner] = useState<string>('');
  const [soundEnabled, setSoundEnabledState] = useState<boolean>(() => getSoundEnabled());
  const [bgKeepaliveEnabled, setBgKeepaliveEnabledState] = useState<boolean>(() =>
    getBackgroundKeepaliveEnabled()
  );
  const [notificationsGranted, setNotificationsGranted] = useState<boolean>(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission === 'granted'
      : true
  );
  const [soundConfirmedFlag, setSoundConfirmedFlag] = useState<boolean>(() => isSoundConfirmed());
  const [bgConfirmedFlag, setBgConfirmedFlag] = useState<boolean>(() => isBackgroundConfirmed());
  const [notifMode, setNotifMode] = useState<AppPermissionMode | null>(() =>
    getPermissionMode('notifications') || 'always'
  );
  const [soundMode, setSoundMode] = useState<AppPermissionMode | null>(() =>
    getPermissionMode('sound') || (getSoundEnabled() ? 'always' : 'denied')
  );
  const [bgMode, setBgMode] = useState<AppPermissionMode | null>(() =>
    getPermissionMode('background') || (getBackgroundKeepaliveEnabled() ? 'always' : 'denied')
  );
  const [permBannerDismissed, setPermBannerDismissed] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [permissionsModalOpen, setPermissionsModalOpen] = useState(false);
  const [audioCenterOpen, setAudioCenterOpen] = useState(false);
  const [continuousPlaying, setContinuousPlaying] = useState(false);
  const [alertAudioCfg, setAlertAudioCfg] = useState<AlertAudioConfig>(() => getAlertAudioConfig());
  const [exitModalOpen, setExitModalOpen] = useState(false);
  const [exitBusy, setExitBusy] = useState(false);
  const [stayAwakeBackground, setStayAwakeBackground] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('se_stay_awake_bg') === '1';
    } catch {
      return false;
    }
  });
  const [backgroundActiveToast, setBackgroundActiveToast] = useState<string>('');
  const [pushSynced, setPushSynced] = useState(false);
  const [pushChecked, setPushChecked] = useState(false);
  const [nativePermsReady, setNativePermsReady] = useState<{
    checked: boolean;
    fg: boolean;
    bg: boolean;
    battery: boolean;
  }>(() => ({
    checked: !isNativeApp(),
    fg: !isNativeApp(),
    bg: !isNativeApp(),
    battery: !isNativeApp(),
  }));
  const [sseReconnectNonce, setSseReconnectNonce] = useState(0);
  const [realtimeStatus, setRealtimeStatus] = useState<{ sse: boolean; ws: boolean }>({
    sse: false,
    ws: false,
  });
  const lastHandledChatIdRef = useRef<number>(0);
  const loadRoleDataRef = useRef<(u: UserProfile) => Promise<void>>(async () => {});
  const realtimeAliveRef = useRef<{ sse: boolean; ws: boolean }>({ sse: false, ws: false });
  const wsClientRef = useRef<WebSocket | null>(null);
  const wsLastHealthyAtRef = useRef<number>(0);
  const lastReconnectKickRef = useRef<number>(0);
  const allowDirectCloseRef = useRef(false);
  const inflightRoleLoadRef = useRef<{ userId: number; promise: Promise<void> } | null>(null);
  const inflightRefreshAllRef = useRef<Promise<void> | null>(null);
  const pendingSyncScopesRef = useRef<
    Set<'orders' | 'history' | 'notices' | 'payments' | 'users' | 'alerts' | 'zones' | 'chat'>
  >(new Set());
  const scopedSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!loudBannerOrder) return;
    setLoudBannerNowMs(Date.now());
    const id = window.setInterval(() => setLoudBannerNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [loudBannerOrder?.id]);

  const mergeUsersPreservingFresherLocation = useCallback(
    (prevUsers: UserProfile[], incomingUsers: UserProfile[]): UserProfile[] => {
      if (prevUsers.length === 0) return incomingUsers;
      const prevById = new Map<number, UserProfile>();
      for (const u of prevUsers) prevById.set(u.id, u);
      return incomingUsers.map((inc) => {
        const prev = prevById.get(inc.id);
        if (!prev) return inc;
        const prevLocMs = prev.location_updated_at ? Date.parse(prev.location_updated_at) : 0;
        const incLocMs = inc.location_updated_at ? Date.parse(inc.location_updated_at) : 0;
        const keepPrevLoc =
          prev.lat != null &&
          prev.lng != null &&
          Number.isFinite(prev.lat) &&
          Number.isFinite(prev.lng) &&
          prevLocMs > 0 &&
          (inc.lat == null || inc.lng == null || prevLocMs > incLocMs);

        const prevBattMs = prev.battery_updated_at ? Date.parse(prev.battery_updated_at) : 0;
        const incBattMs = inc.battery_updated_at ? Date.parse(inc.battery_updated_at) : 0;
        const keepPrevBatt =
          prev.battery_level != null && prevBattMs > 0 && prevBattMs > incBattMs;

        if (!keepPrevLoc && !keepPrevBatt) return inc;
        return {
          ...inc,
          ...(keepPrevLoc
            ? {
                lat: prev.lat,
                lng: prev.lng,
                location_updated_at: prev.location_updated_at,
              }
            : {}),
          ...(keepPrevBatt
            ? {
                battery_level: prev.battery_level,
                battery_updated_at: prev.battery_updated_at,
              }
            : {}),
        };
      });
    },
    []
  );

  const mergeOrdersPreservingFresherLocation = useCallback(
    (prevOrders: Order[], incomingOrders: Order[]): Order[] => {
      if (prevOrders.length === 0) return incomingOrders;
      const prevById = new Map<number, Order>();
      for (const o of prevOrders) prevById.set(o.id, o);
      return incomingOrders.map((inc) => {
        const prev = prevById.get(inc.id);
        if (!prev) return inc;
        if (inc.courier_id == null || prev.courier_id !== inc.courier_id) return inc;
        const prevLocMs = prev.courier_location_updated_at
          ? Date.parse(prev.courier_location_updated_at)
          : 0;
        const incLocMs = inc.courier_location_updated_at
          ? Date.parse(inc.courier_location_updated_at)
          : 0;
        const keepPrevLoc =
          prev.courier_lat != null &&
          prev.courier_lng != null &&
          Number.isFinite(prev.courier_lat) &&
          Number.isFinite(prev.courier_lng) &&
          prevLocMs > 0 &&
          (inc.courier_lat == null || inc.courier_lng == null || prevLocMs > incLocMs);
        if (!keepPrevLoc) return inc;
        return {
          ...inc,
          courier_lat: prev.courier_lat,
          courier_lng: prev.courier_lng,
          courier_location_updated_at: prev.courier_location_updated_at,
        };
      });
    },
    []
  );

  const sendCourierLocationViaWs = useCallback(
    (payload: {
      lat: number;
      lng: number;
      heading?: number | null;
      speed?: number | null;
      battery_level?: number | null;
      fix_at_ms?: number | null;
      fix_age_ms?: number | null;
    }): boolean => {
      const sock = wsClientRef.current;
      if (!sock || sock.readyState !== WebSocket.OPEN) return false;
      // Treat silent/half-open mobile sockets (>24s without any server frame/pong) as dead so HTTP fallback runs immediately
      if (wsLastHealthyAtRef.current > 0 && Date.now() - wsLastHealthyAtRef.current > 24000) {
        return false;
      }
      try {
        sock.send(
          JSON.stringify({
            type: 'courier_location_update',
            lat: payload.lat,
            lng: payload.lng,
            ...(payload.heading != null ? { heading: payload.heading } : {}),
            ...(payload.speed != null ? { speed: payload.speed } : {}),
            ...(payload.battery_level != null ? { battery_level: payload.battery_level } : {}),
            ...(payload.fix_at_ms != null ? { fix_at_ms: payload.fix_at_ms } : {}),
            ...(payload.fix_age_ms != null ? { fix_age_ms: payload.fix_age_ms } : {}),
          })
        );
        return true;
      } catch {
        return false;
      }
    },
    []
  );
  const stayAwakeRef = useRef(stayAwakeBackground);
  stayAwakeRef.current = stayAwakeBackground;
  const continuousPlayingRef = useRef(continuousPlaying);
  continuousPlayingRef.current = continuousPlaying;
  const permissionsModalOpenRef = useRef(permissionsModalOpen);
  permissionsModalOpenRef.current = permissionsModalOpen;
  const exitModalOpenRef = useRef(exitModalOpen);
  exitModalOpenRef.current = exitModalOpen;
  const keepBgAlwaysRef = useRef<boolean>(
    (() => {
      try {
        return localStorage.getItem('se_keep_bg_always') === '1';
      } catch {
        return false;
      }
    })()
  );
  const lastBackHandledAtRef = useRef<number>(0);
  const pendingFocusOrderIdRef = useRef<number | null>(
    (() => {
      if (typeof window === 'undefined') return null;
      try {
        const params = new URLSearchParams(window.location.search);
        const raw = params.get('orderId');
        const num = raw ? Number(raw) : NaN;
        if (Number.isFinite(num) && num > 0) {
          params.delete('orderId');
          const nextQs = params.toString();
          const nextUrl = `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash || ''}`;
          window.history.replaceState(window.history.state, '', nextUrl);
          return num;
        }
      } catch {
        // ignore URL parse failure
      }
      return null;
    })()
  );

  const userRef = useRef<UserProfile | null>(null);
  userRef.current = user;
  const usersRef = useRef<UserProfile[]>(users);
  usersRef.current = users;
  const ordersRef = useRef<Order[]>(orders);
  ordersRef.current = orders;
  const lastDelayedAlertByOrderRef = useRef<Map<number, number>>(new Map());
  const seenOrderIdsRef = useRef<Set<number>>(new Set());
  const nativeStartedOrderIdsRef = useRef<Set<number>>(new Set());
  const nativeStartedAtMapRef = useRef<Map<number, number>>(new Map());
  const orderRepeatCountsRef = useRef<Map<number, number>>(new Map());
  const knownAlertedOrderIdsRef = useRef<Set<number>>(new Set());
  const ordersBaselineUserRef = useRef<number | null>(null);
  const chatBaselineUserRef = useRef<number | null>(null);
  const knownChatUnreadRef = useRef<Map<string, { unread: number; lastMessageAt: string }>>(new Map());
  const recentChatAlertAtRef = useRef<Map<string, number>>(new Map());
  const [seenTick, setSeenTick] = useState(0);

  const markOrderSeen = useCallback((orderId: number) => {
    nativeStartedOrderIdsRef.current.delete(orderId);
    nativeStartedAtMapRef.current.delete(orderId);
    if (!seenOrderIdsRef.current.has(orderId)) {
      seenOrderIdsRef.current.add(orderId);
      setSeenTick((t) => t + 1);
    }
    stopAllAlertSounds(orderId);
    dismissOrderNotifications(orderId).catch(() => {});
  }, []);

  const openOrderFromNotification = useCallback(
    (orderId?: number) => {
      if (orderId && Number.isFinite(orderId) && orderId > 0) {
        markOrderSeen(orderId);
        setLoudBannerOrder(null);
        if (userRef.current) {
          pendingFocusOrderIdRef.current = null;
          setFocusedOrderId(orderId);
          loadRoleDataRef.current(userRef.current).catch(() => {});
        } else {
          pendingFocusOrderIdRef.current = orderId;
        }
      } else if (userRef.current) {
        loadRoleDataRef.current(userRef.current).catch(() => {});
      }
    },
    [markOrderSeen]
  );

  const syncPushSubscriptionNow = useCallback(async () => {
    try {
      if (isNativeApp()) {
        let tokenSynced = false;
        await initNativePushAndListeners({
          onRidePushReceived: (data) => {
            if (data?.eventType === 'chat_message' && userRef.current) {
              playChatMessageSound();
            }
            if (userRef.current) {
              loadRoleDataRef.current(userRef.current).catch(() => {});
            }
          },
          onRidePushAction: (orderId) => {
            openOrderFromNotification(orderId);
          },
          onTokenSynced: (ok) => {
            tokenSynced = ok;
            if (ok) {
              setPushSynced(true);
              setPushChecked(true);
            }
          },
        });
        const granted = await checkNativeNotificationGranted();
        setNotificationsGranted(granted);
        setPushSynced(tokenSynced || granted);
        setPushChecked(true);
        return tokenSynced || granted;
      }
      const ok = await ensureWebPushSubscribed();
      setPushSynced(ok);
      setPushChecked(true);
      return ok;
    } catch {
      setPushSynced(false);
      setPushChecked(true);
      return false;
    }
  }, [openOrderFromNotification]);

  const refreshConfirmedFlags = useCallback(() => {
    setSoundEnabledState(getSoundEnabled());
    setBgKeepaliveEnabledState(getBackgroundKeepaliveEnabled());
    setSoundConfirmedFlag(isSoundConfirmed());
    setBgConfirmedFlag(isBackgroundConfirmed());
    setNotifMode(getPermissionMode('notifications') || 'always');
    setSoundMode(getPermissionMode('sound') || (getSoundEnabled() ? 'always' : 'denied'));
    setBgMode(getPermissionMode('background') || (getBackgroundKeepaliveEnabled() ? 'always' : 'denied'));
  }, []);

  const refreshNativePermsStatus = useCallback(async () => {
    if (!isNativeApp()) {
      const next = { checked: true, fg: true, bg: true, battery: true };
      setNativePermsReady(next);
      return next;
    }
    const [locSt, devInfo] = await Promise.all([
      getNativeLocationPermissionStatus().catch(() => null),
      getNativeDeviceInfo(true).catch(() => null),
    ]);
    const fg = Boolean(locSt?.foregroundGranted ?? devInfo?.locationForegroundGranted);
    const bg = Boolean(locSt?.backgroundGranted ?? devInfo?.locationBackgroundGranted);
    const battery =
      typeof locSt?.ignoringBatteryOptimizations === 'boolean'
        ? locSt.ignoringBatteryOptimizations
        : Boolean(devInfo?.ignoringBatteryOptimizations);
    const next = { checked: true, fg, bg, battery };
    setNativePermsReady(next);
    return next;
  }, []);

  useEffect(() => {
    const unsubPerm = subscribePermissionChanges(() => {
      refreshConfirmedFlags();
    });
    const unsubAlertCfg = subscribeAlertConfigChanges((cfg) => {
      setAlertAudioCfg(cfg);
    });
    const unsubContinuous = subscribeContinuousAudioState((st) => {
      setContinuousPlaying(st.status === 'playing');
    });
    const unsubNativeLoc = subscribeNativeLocationPermissionChanges((ev) => {
      refreshNativePermsStatus().catch(() => {});
      if (typeof ev.notificationsEnabled === 'boolean') {
        setNotificationsGranted(ev.notificationsEnabled);
      }
    });
    return () => {
      unsubPerm();
      unsubAlertCfg();
      unsubContinuous();
      unsubNativeLoc();
    };
  }, [refreshConfirmedFlags, refreshNativePermsStatus]);

  const syncNotificationPermissionState = useCallback(async () => {
    if (isNativeApp()) {
      const granted = await checkNativeNotificationGranted();
      setNotificationsGranted(granted);
      return granted;
    }
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotificationsGranted(true);
      return true;
    }
    const perm = await readEffectiveNotificationPermission();
    const granted = perm === 'granted';
    setNotificationsGranted(granted);
    return granted;
  }, []);

  const notifResolved =
    notifMode === 'while_using' ||
    notifMode === 'denied' ||
    (notificationsGranted && (!pushChecked || pushSynced));
  const soundResolved =
    soundMode !== null || (soundEnabled && (soundConfirmedFlag || notificationsGranted));
  const bgResolved =
    bgMode !== null || (bgKeepaliveEnabled && (bgConfirmedFlag || notificationsGranted));
  const locationMissing =
    user?.role === 'courier' &&
    isNativeApp() &&
    nativePermsReady.checked &&
    (!nativePermsReady.fg || !nativePermsReady.bg);
  const batteryMissing =
    (user?.role === 'courier' || user?.role === 'client') &&
    isNativeApp() &&
    nativePermsReady.checked &&
    !nativePermsReady.battery;

  const permissionsNeedsAttention = !(
    notifResolved &&
    soundResolved &&
    bgResolved &&
    !locationMissing &&
    !batteryMissing
  );
  const browserNotifBlocked =
    !notificationsGranted &&
    typeof window !== 'undefined' &&
    'Notification' in window &&
    Notification.permission === 'denied' &&
    notifMode !== 'while_using' &&
    notifMode !== 'denied';

  const missingPermissionLabels: string[] = [];
  if (locationMissing) missingPermissionLabels.push('Localização sempre');
  if (!notifResolved) {
    missingPermissionLabels.push(
      notificationsGranted && pushChecked && !pushSynced ? 'Push em 2º plano' : 'Notificações'
    );
  }
  if (!soundResolved) missingPermissionLabels.push('Som');
  if (!bgResolved) missingPermissionLabels.push('Segundo plano');
  if (batteryMissing) missingPermissionLabels.push('Bateria irrestrita');

  const [adminSidebarOpen, setAdminSidebarOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('superexpress_admin_sidebar_open');
      if (saved === '0') return false;
      if (saved === '1') return true;
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined') {
      return window.innerWidth >= 1024;
    }
    return true;
  });

  function handleToggleAdminSidebar() {
    setAdminSidebarOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('superexpress_admin_sidebar_open', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  }

  function handleToggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    setSoundEnabledState(next);
    if (next) {
      unlockAudioContext();
      markSoundConfirmed(true);
      refreshConfirmedFlags();
      playNoticeChime(true);
    } else {
      stopAllAlertSounds();
      setBackgroundAudioKeepalive(false);
    }
  }

  // notification & sound refs declared above openOrderFromNotification

  useEffect(() => {
    setCurrentAudioUserRole(user?.role ?? null);
    if (user && isNativeApp()) {
      syncNativeAlertConfig({
        ...getAlertAudioConfig(),
        soundEnabled: getSoundEnabled(),
        userRole: user.role,
        userId: user.id,
        isOnline: user.is_online === 1,
      }).catch(() => {});
    }
  }, [user?.role, user?.id, user?.is_online, soundEnabled]);

  const syncedRingtoneName =
    settings?.custom_ringtone_name !== undefined
      ? settings.custom_ringtone_name
      : publicInfo?.custom_ringtone_name;
  const syncedRingtoneUpdatedAt =
    settings?.custom_ringtone_updated_at !== undefined
      ? settings.custom_ringtone_updated_at
      : publicInfo?.custom_ringtone_updated_at;

  useEffect(() => {
    if (syncedRingtoneName === undefined && syncedRingtoneUpdatedAt === undefined) return;
    syncAppCustomRingtone(syncedRingtoneName ?? null, syncedRingtoneUpdatedAt ?? null).catch(() => {});
  }, [syncedRingtoneName, syncedRingtoneUpdatedAt]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('se_theme', dark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [dark]);

  useEffect(() => {
    cleanupLocalCachesWeekly();
    const onPageHide = () => {
      cleanupTransientCachesOnClose();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      cleanupTransientCachesOnClose();
      const activeUser = userRef.current;
      if (!activeUser || allowDirectCloseRef.current) return;
      if (
        stayAwakeRef.current ||
        continuousPlayingRef.current ||
        (activeUser.role === 'courier' && activeUser.is_online === 1) ||
        activeUser.role === 'admin'
      ) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    registerServiceWorkerAndNotifications(
      (orderId) => {
        openOrderFromNotification(orderId);
      },
      () => {
        if (userRef.current) {
          loadRoleDataRef.current(userRef.current).catch(() => {});
        }
      },
      () => setUpdateAvailable(true)
    );
    if (isNativeApp()) {
      initNativePushAndListeners({
        onRidePushReceived: (data) => {
          if (data?.eventType === 'chat_message' && userRef.current) {
            playChatMessageSound();
          }
          if (userRef.current) {
            loadRoleDataRef.current(userRef.current).catch(() => {});
          }
        },
        onRidePushAction: (orderId) => {
          openOrderFromNotification(orderId);
        },
        onTokenSynced: (ok) => {
          if (ok) {
            setPushSynced(true);
            setPushChecked(true);
          }
        },
      }).catch(() => {});
      consumePendingNativeRideOpen()
        .then((pendingId) => {
          if (pendingId != null) {
            openOrderFromNotification(pendingId);
          }
        })
        .catch(() => {});
    }
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [openOrderFromNotification]);

  // Intercept hardware/browser Back button when logged in so app asks before closing
  useEffect(() => {
    if (!user) return;
    try {
      if (window.history.state?.seAppRootGuard !== true) {
        window.history.pushState({ seAppRootGuard: true }, '');
      }
    } catch {
      // ignore history errors
    }

    const handleBackPress = () => {
      if (!userRef.current || allowDirectCloseRef.current) return;
      const now = Date.now();
      if (now - lastBackHandledAtRef.current < 450) return;
      lastBackHandledAtRef.current = now;

      if (permissionsModalOpenRef.current) {
        setPermissionsModalOpen(false);
        return;
      }
      if (exitModalOpenRef.current) {
        return;
      }
      // Se o usuário já confirmou "SIM — Manter aberto em segundo plano", não reexibir o pop-up repetidamente
      if (keepBgAlwaysRef.current) {
        if (isNativeApp()) {
          minimizeNativeApp().catch(() => {});
        }
        return;
      }
      setExitModalOpen(true);
    };

    const onPopState = () => {
      handleBackPress();
      try {
        window.history.pushState({ seAppRootGuard: true }, '');
      } catch {
        // ignore
      }
    };

    window.addEventListener('popstate', onPopState);
    const unsubNativeBack = setupNativeBackButtonHandler(() => {
      handleBackPress();
    });
    return () => {
      window.removeEventListener('popstate', onPopState);
      unsubNativeBack();
    };
  }, [user?.id]);

  // Re-unlock audio, re-sync notification permission & re-acquire wake lock on gesture or foreground return
  useEffect(() => {
    let permStatusObj: PermissionStatus | null = null;
    syncNotificationPermissionState().catch(() => {});

    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'notifications' as PermissionName })
        .then((status) => {
          permStatusObj = status;
          status.onchange = () => {
            syncNotificationPermissionState()
              .then((granted) => {
                if (granted && userRef.current) {
                  syncPushSubscriptionNow().catch(() => {});
                } else {
                  setPushSynced(false);
                  setPushChecked(true);
                }
              })
              .catch(() => {});
          };
        })
        .catch(() => {});
    }

    const onFirstGesture = () => {
      unlockAudioContext();
    };
    const kickRealtimeIfStale = () => {
      if (!userRef.current) return;
      const wsOpen = wsClientRef.current?.readyState === WebSocket.OPEN;
      if (!wsOpen || !realtimeAliveRef.current.sse) {
        const now = Date.now();
        if (now - lastReconnectKickRef.current >= 2000) {
          lastReconnectKickRef.current = now;
          setSseReconnectNonce((n) => n + 1);
        }
      }
    };
    const onFocus = () => {
      syncNotificationPermissionState()
        .then((granted) => {
          if (granted && userRef.current) {
            syncPushSubscriptionNow().catch(() => {});
          }
        })
        .catch(() => {});
      kickRealtimeIfStale();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        unlockAudioContext();
        syncNotificationPermissionState()
          .then((granted) => {
            if (granted && userRef.current) {
              syncPushSubscriptionNow().catch(() => {});
            }
          })
          .catch(() => {});
        if (userRef.current) {
          if (soundEnabled || stayAwakeRef.current) {
            requestScreenWakeLock().catch(() => {});
            if (stayAwakeRef.current) {
              setBackgroundAudioKeepalive(true);
            }
          }
          if (isNativeApp()) {
            consumePendingNativeRideOpen()
              .then((pendingId) => {
                if (pendingId != null) {
                  openOrderFromNotification(pendingId);
                }
              })
              .catch(() => {});
          }
          kickRealtimeIfStale();
          loadRoleDataRef.current(userRef.current).catch(() => {});
        }
      }
    };
    const onOnline = async () => {
      if (userRef.current) {
        await Promise.allSettled([
          flushOfflineOrders(),
          flushOfflineActions(),
          syncPushSubscriptionNow(),
        ]);
        if (!realtimeAliveRef.current.sse || !realtimeAliveRef.current.ws) {
          setSseReconnectNonce((n) => n + 1);
        }
        loadRoleDataRef.current(userRef.current).catch(() => {});
      }
    };
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    const unsubNativeNetwork = setupNativeNetworkReconnect(() => {
      onOnline().catch(() => {});
    });
    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubNativeNetwork();
      if (permStatusObj) {
        permStatusObj.onchange = null;
      }
    };
  }, [soundEnabled, syncNotificationPermissionState]);

  const refreshChatThreads = useCallback(async () => {
    try {
      const res = await apiFetch<{ threads: ChatThread[] }>('/api/chat/threads');
      setChatThreads(res.threads || []);
    } catch {
      // ignore
    }
  }, []);

  const fetchRoleScopes = useCallback(
    async (
      activeUser: UserProfile,
      scopes: Set<'orders' | 'history' | 'notices' | 'payments' | 'users' | 'alerts' | 'zones' | 'chat'>
    ) => {
      if (scopes.size === 0) return;
      type ScopeTask = { key: string; promise: Promise<any> };
      const tasks: ScopeTask[] = [];
      if (scopes.has('orders')) {
        tasks.push({ key: 'orders', promise: apiFetch<{ orders: Order[] }>('/api/orders') });
      }
      if (scopes.has('notices')) {
        tasks.push({ key: 'notices', promise: apiFetch<{ notices: Notice[] }>('/api/notices') });
      }
      if (scopes.has('history')) {
        tasks.push({
          key: 'history',
          promise: apiFetch<{ history: OrderHistoryEvent[] }>('/api/history'),
        });
      }
      if (scopes.has('chat')) {
        tasks.push({
          key: 'chat',
          promise: apiFetch<{ threads: ChatThread[] }>('/api/chat/threads'),
        });
      }
      if (activeUser.role === 'admin') {
        if (scopes.has('users')) {
          tasks.push({ key: 'users', promise: apiFetch<{ users: UserProfile[] }>('/api/users') });
        }
        if (scopes.has('zones')) {
          tasks.push({ key: 'zones', promise: apiFetch<{ zones: Zone[] }>('/api/zones') });
        }
        if (scopes.has('payments')) {
          tasks.push({
            key: 'payments',
            promise: apiFetch<{ payments: ClientPayment[] }>('/api/client-payments'),
          });
        }
        if (scopes.has('alerts')) {
          tasks.push({
            key: 'alerts',
            promise: apiFetch<{ alerts: SecurityAlert[] }>('/api/security-alerts'),
          });
        }
      } else if (activeUser.role === 'client' && scopes.has('payments')) {
        tasks.push({
          key: 'payments',
          promise: apiFetch<{ payments: ClientPayment[] }>('/api/client-payments'),
        });
      }

      if (tasks.length === 0) return;
      const results = await Promise.allSettled(tasks.map((t) => t.promise));
      if (userRef.current && userRef.current.id !== activeUser.id) return;

      tasks.forEach((task, idx) => {
        const res = results[idx];
        if (res.status !== 'fulfilled' || !res.value) return;
        switch (task.key) {
          case 'orders':
            setOrders((prev) =>
              mergeOrdersPreservingFresherLocation(prev, res.value.orders || [])
            );
            break;
          case 'notices':
            setNotices(res.value.notices || []);
            break;
          case 'history':
            setHistory(res.value.history || []);
            break;
          case 'chat':
            setChatThreads(res.value.threads || []);
            break;
          case 'users':
            setUsers((prev) =>
              mergeUsersPreservingFresherLocation(prev, res.value.users || [])
            );
            break;
          case 'zones':
            setZones(res.value.zones || []);
            break;
          case 'payments':
            setPayments(res.value.payments || []);
            break;
          case 'alerts':
            setSecurityAlerts(res.value.alerts || []);
            break;
        }
      });
    },
    [mergeOrdersPreservingFresherLocation, mergeUsersPreservingFresherLocation]
  );

  const scheduleScopedSync = useCallback(
    (
      scopes: Array<'orders' | 'history' | 'notices' | 'payments' | 'users' | 'alerts' | 'zones' | 'chat'>,
      delayMs = 300
    ) => {
      for (const s of scopes) {
        pendingSyncScopesRef.current.add(s);
      }
      if (scopedSyncTimerRef.current) return;
      scopedSyncTimerRef.current = setTimeout(() => {
        scopedSyncTimerRef.current = null;
        const active = userRef.current;
        if (!active) {
          pendingSyncScopesRef.current.clear();
          return;
        }
        const batch = new Set(pendingSyncScopesRef.current);
        pendingSyncScopesRef.current.clear();
        fetchRoleScopes(active, batch).catch(() => {});
      }, delayMs);
    },
    [fetchRoleScopes]
  );

  const loadRoleData = useCallback(
    async (activeUser: UserProfile) => {
      if (inflightRoleLoadRef.current?.userId === activeUser.id) {
        return inflightRoleLoadRef.current.promise;
      }
      if (scopedSyncTimerRef.current) {
        clearTimeout(scopedSyncTimerRef.current);
        scopedSyncTimerRef.current = null;
        pendingSyncScopesRef.current.clear();
      }
      const allScopes = new Set<
        'orders' | 'history' | 'notices' | 'payments' | 'users' | 'alerts' | 'zones' | 'chat'
      >(['orders', 'notices', 'history', 'chat', 'users', 'zones', 'payments', 'alerts']);
      const promise = fetchRoleScopes(activeUser, allScopes).finally(() => {
        if (inflightRoleLoadRef.current?.promise === promise) {
          inflightRoleLoadRef.current = null;
        }
      });
      inflightRoleLoadRef.current = { userId: activeUser.id, promise };
      return promise;
    },
    [fetchRoleScopes]
  );
  loadRoleDataRef.current = loadRoleData;

  const refreshUsers = useCallback(async () => {
    const active = userRef.current;
    if (!active || active.role !== 'admin') return;
    const res = await apiFetch<{ users: UserProfile[] }>('/api/users');
    if (Array.isArray(res?.users)) {
      setUsers((prev) => mergeUsersPreservingFresherLocation(prev, res.users));
    }
  }, [mergeUsersPreservingFresherLocation]);

  const refreshAll = useCallback(async () => {
    const active = userRef.current;
    if (!active) return;
    if (inflightRefreshAllRef.current) {
      return inflightRefreshAllRef.current;
    }
    const promise = (async () => {
      const me = await apiFetch<{ user: UserProfile; settings: AppSettings }>('/api/auth/me');
      setUser(me.user);
      setSettings(me.settings);
      await loadRoleData(me.user);
    })().finally(() => {
      if (inflightRefreshAllRef.current === promise) {
        inflightRefreshAllRef.current = null;
      }
    });
    inflightRefreshAllRef.current = promise;
    return promise;
  }, [loadRoleData]);

  // Initial session check
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const pub = await apiFetch<Partial<AppSettings>>('/api/public/info');
        if (mounted) setPublicInfo(pub);
      } catch {
        // ignore
      }

      try {
        const me = await apiFetch<{ user: UserProfile; settings: AppSettings }>('/api/auth/me');
        if (!mounted) return;
        setUser(me.user);
        setSettings(me.settings);
        await Promise.allSettled([flushOfflineOrders(), flushOfflineActions()]);
        await loadRoleData(me.user);
        syncPushSubscriptionNow().catch(() => {});
      } catch {
        setStoredToken(null);
      } finally {
        if (mounted) setBooting(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [loadRoleData, syncPushSubscriptionNow]);

  // Apply any pending notification ride open once user logs in or boots
  useEffect(() => {
    if (!user?.id) return;
    if (pendingFocusOrderIdRef.current != null) {
      const targetId = pendingFocusOrderIdRef.current;
      pendingFocusOrderIdRef.current = null;
      openOrderFromNotification(targetId);
    }
    if (isNativeApp()) {
      consumePendingNativeRideOpen()
        .then((pendingId) => {
          if (pendingId != null) {
            openOrderFromNotification(pendingId);
          }
        })
        .catch(() => {});
    }
  }, [user?.id, openOrderFromNotification]);

  // First-access unified permissions onboarding for approved couriers and clients (never nags again after completion)
  useEffect(() => {
    if (!user) return;
    if (user.role !== 'courier' && user.role !== 'client') return;
    let cancelled = false;

    (async () => {
      try {
        if (!getPermissionMode('notifications')) setPermissionMode('notifications', 'always');
        if (!getPermissionMode('sound') && getSoundEnabled()) setPermissionMode('sound', 'always');
        if (!getPermissionMode('background') && getBackgroundKeepaliveEnabled()) {
          setPermissionMode('background', 'always');
        }
      } catch {
        // ignore
      }

      const granted = await syncNotificationPermissionState();
      if (cancelled) return;

      let pushOk = false;
      if (granted) {
        pushOk = await syncPushSubscriptionNow().catch(() => false);
      }
      if (cancelled) return;

      const nativeSt = await refreshNativePermsStatus().catch(() => ({
        checked: true,
        fg: true,
        bg: true,
        battery: true,
      }));
      if (cancelled) return;

      if (
        isPermissionsOnboardingCompleted(user.id) ||
        hasDismissedOnboardingThisSession(user.id)
      ) {
        return;
      }

      if (getPermissionMode('notifications') === 'denied') return;

      let webGeoOk = true;
      if (user.role === 'courier' && !isNativeApp()) {
        if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
          try {
            const geoPerm = await navigator.permissions.query({
              name: 'geolocation' as PermissionName,
            });
            webGeoOk = geoPerm.state === 'granted';
          } catch {
            webGeoOk = false;
          }
        } else {
          webGeoOk = false;
        }
      }
      if (cancelled) return;

      const notifOk = isNativeApp() ? granted : granted && pushOk;
      const soundOk = getSoundEnabled();
      const bgOk = getBackgroundKeepaliveEnabled();
      const locOk =
        user.role === 'courier'
          ? isNativeApp()
            ? nativeSt.fg && nativeSt.bg
            : webGeoOk
          : true;
      const batteryOk = isNativeApp() ? nativeSt.battery : true;

      if (notifOk && soundOk && bgOk && locOk && batteryOk) {
        markPermissionsOnboardingCompleted(user.id, true);
        return;
      }

      setPermissionsModalOpen(true);
    })().catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [
    user?.id,
    user?.role,
    syncNotificationPermissionState,
    syncPushSubscriptionNow,
    refreshNativePermsStatus,
  ]);

  const readCurrentBatteryLevel = useCallback(async (): Promise<number | null> => {
    const nativeBat = await getNativeBatteryStatus().catch(() => null);
    if (nativeBat && Number.isFinite(nativeBat.level)) {
      return nativeBat.level;
    }
    const navAny = typeof navigator !== 'undefined' ? (navigator as any) : null;
    if (navAny && typeof navAny.getBattery === 'function') {
      try {
        const bat = await navAny.getBattery();
        if (bat && typeof bat.level === 'number' && Number.isFinite(bat.level)) {
          return Math.max(0, Math.min(100, Math.round(Number(bat.level) * 100)));
        }
      } catch {
        // ignore
      }
    }
    return null;
  }, []);

  // Courier battery telemetry reporting (Native Android + Web Battery API + periodic heartbeat)
  useEffect(() => {
    if (!user || user.role !== 'courier') {
      syncNativeTelemetrySession(false).catch(() => {});
      return;
    }

    let cancelled = false;
    let batteryObj: any = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let lastSentPct: number | null = null;
    let lastSentAt = 0;
    let sending = false;

    syncNativeTelemetrySession(true, {
      userId: user.id,
      isOnline: user.is_online === 1,
    }).catch(() => {});

    const sendLevel = async (lvl: number, force = false) => {
      if (cancelled || !Number.isFinite(lvl)) return;
      const pct = Math.max(0, Math.min(100, Math.round(lvl)));
      const now = Date.now();
      if (!force && lastSentPct === pct && now - lastSentAt < 45000) return;
      if (sending) return;
      sending = true;
      lastSentPct = pct;
      lastSentAt = now;
      try {
        const res = await apiFetch<{ user?: UserProfile }>('/api/courier/telemetry', {
          method: 'POST',
          body: JSON.stringify({ battery_level: pct }),
        });
        if (!cancelled && res?.user) {
          setUser((prev) => (prev && prev.id === res.user!.id ? { ...prev, ...res.user } : prev));
        }
      } catch {
        lastSentAt = 0;
      } finally {
        sending = false;
      }
    };

    const pollAndReport = async (force = false) => {
      if (cancelled) return;
      const lvl = await readCurrentBatteryLevel();
      if (!cancelled && lvl !== null) {
        await sendLevel(lvl, force);
      }
    };

    pollAndReport(true).catch(() => {});

    const unsubNative = subscribeNativeBatteryChanges((info) => {
      sendLevel(info.level, false).catch(() => {});
    });

    const handleWebBatteryChange = () => {
      if (!batteryObj || cancelled) return;
      const pct = Math.max(0, Math.min(100, Math.round(Number(batteryObj.level) * 100)));
      sendLevel(pct, false).catch(() => {});
    };

    const navAny = typeof navigator !== 'undefined' ? (navigator as any) : null;
    if (navAny && typeof navAny.getBattery === 'function') {
      navAny
        .getBattery()
        .then((b: any) => {
          if (cancelled || !b) return;
          batteryObj = b;
          handleWebBatteryChange();
          if (typeof b.addEventListener === 'function') {
            b.addEventListener('levelchange', handleWebBatteryChange);
            b.addEventListener('chargingchange', handleWebBatteryChange);
          }
        })
        .catch(() => {});
    }

    const onVisibleOrFocus = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        syncNativeTelemetrySession(true, {
          userId: user.id,
          isOnline: user.is_online === 1,
        }).catch(() => {});
        pollAndReport(true).catch(() => {});
      }
    };
    window.addEventListener('focus', onVisibleOrFocus);
    document.addEventListener('visibilitychange', onVisibleOrFocus);
    timer = setInterval(() => {
      pollAndReport(false).catch(() => {});
    }, 25000);

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      unsubNative();
      window.removeEventListener('focus', onVisibleOrFocus);
      document.removeEventListener('visibilitychange', onVisibleOrFocus);
      if (batteryObj && typeof batteryObj.removeEventListener === 'function') {
        batteryObj.removeEventListener('levelchange', handleWebBatteryChange);
        batteryObj.removeEventListener('chargingchange', handleWebBatteryChange);
      }
    };
  }, [user?.id, user?.role, user?.is_online, readCurrentBatteryLevel]);

  // Real-time dual-channel (SSE + WebSocket) connection for instant automatic updates (< 1s)
  useEffect(() => {
    if (!user) return;
    const token = getStoredToken();
    const rawSsePath = token ? `/api/events?token=${encodeURIComponent(token)}` : '/api/events';
    const url = resolveApiUrl(rawSsePath);
    const es = new EventSource(url, { withCredentials: !isNativeApp() });
    const handledEvtSeqs = new Set<string>();
    let currentBootId: string | null = null;
    let sseHasConnectedOnce = false;
    let wsHasConnectedOnce = false;

    const claimEvtSeq = (eventName: string, payload: any): boolean => {
      // Location updates are idempotent & timestamped; never drop them due to sequence resets
      if (eventName === 'courier_location') return true;
      const bootId = typeof payload?._bootId === 'string' && payload._bootId ? payload._bootId : null;
      if (bootId && currentBootId && bootId !== currentBootId) {
        handledEvtSeqs.clear();
      }
      if (bootId) currentBootId = bootId;
      const seq = Number(payload?._evtSeq);
      if (!Number.isFinite(seq) || seq <= 0) return true;
      const key = `${bootId || 'legacy'}:${seq}`;
      if (handledEvtSeqs.has(key)) return false;
      handledEvtSeqs.add(key);
      if (handledEvtSeqs.size > 500) {
        const first = handledEvtSeqs.values().next().value;
        if (first !== undefined) handledEvtSeqs.delete(first);
      }
      return true;
    };

    const upsertOrderLocal = (order: Order) => {
      setOrders((prev) => {
        const idx = prev.findIndex((o) => o.id === order.id);
        if (idx >= 0) {
          const prevOrd = prev[idx];
          const sameCourier = order.courier_id != null && prevOrd.courier_id === order.courier_id;
          const prevLocMs = prevOrd.courier_location_updated_at
            ? Date.parse(prevOrd.courier_location_updated_at)
            : 0;
          const incLocMs = order.courier_location_updated_at
            ? Date.parse(order.courier_location_updated_at)
            : 0;
          const keepPrevLoc =
            sameCourier &&
            prevOrd.courier_lat != null &&
            prevOrd.courier_lng != null &&
            (order.courier_lat == null ||
              order.courier_lng == null ||
              (prevLocMs > 0 && prevLocMs > incLocMs));
          const mergedOrder: Order = {
            ...order,
            courier_lat: keepPrevLoc ? prevOrd.courier_lat : order.courier_lat,
            courier_lng: keepPrevLoc ? prevOrd.courier_lng : order.courier_lng,
            courier_location_updated_at: keepPrevLoc
              ? prevOrd.courier_location_updated_at
              : order.courier_location_updated_at,
          };
          const next = [...prev];
          next[idx] = mergedOrder;
          return next;
        }
        return [order, ...prev];
      });
    };

    const handleIncomingChat = (payload: { thread_key: string; message: ChatMessage }) => {
      const msg = payload?.message;
      if (!msg || !payload.thread_key) return;
      if (msg.id <= lastHandledChatIdRef.current) return;
      lastHandledChatIdRef.current = msg.id;
      setLatestIncomingMessage(payload);
      refreshChatThreads().catch(() => {});

      const cur = userRef.current;
      if (cur && msg.sender_id !== cur.id) {
        recentChatAlertAtRef.current.set(payload.thread_key, Date.now());
        playChatMessageSound();
        setChatToast({ sender: msg.sender_name, preview: msg.message });
        setTimeout(() => {
          setChatToast((prev) => (prev?.preview === msg.message ? null : prev));
        }, 6000);
        if (!isNativeApp()) {
          showPushNotification(
            `Nova mensagem no Chat — ${msg.sender_name}`,
            msg.message,
            undefined,
            undefined,
            { urgent: false }
          );
        }
      }
    };

    const handleOrderAlert = (eventName: string, payload: any, isAssignedDirect: boolean) => {
      const order: Order | undefined = payload?.order;
      const cur = userRef.current;
      if (!cur || !order) return;

      if (
        cur.role === 'courier' &&
        ((order.courier_id != null && order.courier_id !== cur.id) ||
          order.excluded_courier_ids?.includes(cur.id))
      ) {
        nativeStartedOrderIdsRef.current.delete(order.id);
        nativeStartedAtMapRef.current.delete(order.id);
        stopAllAlertSounds();
        markOrderSeen(order.id);
        setLoudBannerOrder((prev) => (prev?.id === order.id ? null : prev));
        setOrders((prev) => prev.filter((o) => o.id !== order.id));
        scheduleScopedSync(['orders', 'history']);
        return;
      }

      upsertOrderLocal(order);

      const valorFmt = formatCurrency(Number(order.total_amount || 0));
      const destino = order.delivery_neighborhood || 'Curitiba';
      const coleta = order.pickup_neighborhood || 'Curitiba';
      const routeKm =
        order.pickup_lat != null &&
        order.pickup_lng != null &&
        order.delivery_lat != null &&
        order.delivery_lng != null
          ? haversineKm(order.pickup_lat, order.pickup_lng, order.delivery_lat, order.delivery_lng)
          : null;
      const distLabel = routeKm != null && Number.isFinite(routeKm) ? ` · Dist.: ~${routeKm.toFixed(1)} km` : '';
      const courierShareAmt =
        order.courier_amount && order.courier_amount > 0
          ? Number(order.courier_amount)
          : Number(((Number(order.total_amount || 0) * (cur.courier_percent || 75)) / 100).toFixed(2));
      const shareFmt = formatCurrency(courierShareAmt);
      const isRepeatAlert = eventName === 'order_alert_repeat' && !payload?.reactivated;
      const isSirenRide = order.is_full === 1 || order.is_scheduled === 1;
      const sirenTitle =
        order.is_full === 1 && order.is_scheduled === 1
          ? '🚨 SIRENE FULL AGENDADA — Super Express!'
          : order.is_full === 1
          ? '🚨 SIRENE CORRIDA FULL — Super Express!'
          : order.is_scheduled === 1
          ? '🚨 SIRENE CORRIDA AGENDADA — Super Express!'
          : '🔔 Nova Corrida — Super Express';
      const curAlertCfg = getAlertAudioConfig();
      const isAndroidNative = isNativeApp() && getNativePlatform() === 'android';

      if (cur.role === 'courier' && cur.is_online === 1) {
        const matchesCourier = order.courier_id == null || order.courier_id === cur.id;
        const isTarget = isAssignedDirect
          ? payload.targetCourierId === cur.id || order.courier_id === cur.id
          : matchesCourier;
        if (isTarget && order.status === 'waiting' && !order.rejected_by_couriers?.includes(cur.id)) {
          if (isRepeatAlert) {
            const repeatBody = `Aguardando aceite (30s)! Destino: ${destino}${distLabel} · Seu ganho: ${shareFmt} (Total ${valorFmt}) · Coleta: ${coleta} (${order.order_code})`;
            const lastNativeAt = nativeStartedAtMapRef.current.get(order.id) || 0;
            const canReplayNative =
              !nativeStartedOrderIdsRef.current.has(order.id) ||
              (!seenOrderIdsRef.current.has(order.id) && Date.now() - lastNativeAt >= 50000);
            if (!isAndroidNative || canReplayNative) {
              nativeStartedOrderIdsRef.current.add(order.id);
              nativeStartedAtMapRef.current.set(order.id, Date.now());
              playNewRideAlert(false, order.id, undefined, isSirenRide, {
                title: sirenTitle,
                body: repeatBody,
                maxRepeats: curAlertCfg.maxRepeats,
                repeatIntervalSec: curAlertCfg.repeatIntervalSec,
              });
            }
            if (!isNativeApp()) {
              showPushNotification(
                sirenTitle,
                repeatBody,
                order.id,
                (oid) => {
                  markOrderSeen(oid);
                  setFocusedOrderId(oid);
                  setLoudBannerOrder(null);
                },
                { soundMode: isSirenRide ? 'loud' : 'repeat', urgent: true, tag: `order-${order.id}` }
              );
            }
          } else {
            const initialBody = `${order.is_full === 1 ? '[FULL] ' : ''}Destino: ${destino}${distLabel} · Seu ganho: ${shareFmt} (Total ${valorFmt}) · Tempo para aceitar: 30s · Coleta: ${coleta} (${order.order_code})`;
            seenOrderIdsRef.current.delete(order.id);
            knownAlertedOrderIdsRef.current.add(order.id);
            nativeStartedOrderIdsRef.current.add(order.id);
            nativeStartedAtMapRef.current.set(order.id, Date.now());
            setSeenTick((t) => t + 1);
            playNewRideAlert(false, order.id, undefined, isSirenRide, {
              title: sirenTitle,
              body: initialBody,
              maxRepeats: curAlertCfg.maxRepeats,
              repeatIntervalSec: curAlertCfg.repeatIntervalSec,
            });
            setLoudBannerReceivedAt(Date.now());
            setLoudBannerNowMs(Date.now());
            setLoudBannerOrder(order);
            if (!isNativeApp()) {
              showPushNotification(
                sirenTitle,
                initialBody,
                order.id,
                (oid) => {
                  markOrderSeen(oid);
                  setFocusedOrderId(oid);
                  setLoudBannerOrder(null);
                },
                { soundMode: 'loud', urgent: true, tag: `order-${order.id}` }
              );
            }
          }
        }
      } else if (cur.role === 'admin' && (eventName === 'order_created' || eventName === 'scheduled_opened')) {
        knownAlertedOrderIdsRef.current.add(order.id);
        const adminBody = `${order.is_full === 1 ? '[FULL] ' : ''}Destino: ${destino} · Valor: ${valorFmt} · ${order.client_name} (${order.order_code})`;
        playCentralTwoShotAlert(false, order.id, isSirenRide, {
          title: sirenTitle,
          body: adminBody,
        });
        setLoudBannerOrder(order);
        if (!isNativeApp()) {
          showPushNotification(
            sirenTitle,
            adminBody,
            order.id,
            undefined,
            { soundMode: 'loud', urgent: true, tag: `order-${order.id}` }
          );
        }
      }
      scheduleScopedSync(['orders', 'history']);
    };

    const dispatchRealtimeEvent = (eventName: string, payload: any) => {
      if (!claimEvtSeq(eventName, payload)) return;
      const cur = userRef.current;
      if (!cur) return;

      switch (eventName) {
        case 'order_created':
        case 'order_alert_repeat':
          handleOrderAlert(eventName, payload, false);
          break;
        case 'order_assigned':
          handleOrderAlert(eventName, payload, true);
          break;
        case 'scheduled_opened':
          if (payload?.order) {
            setScheduleBanner(
              `🚨 Horário marcado! Corrida agendada ${payload.order.order_code} aberta como disponível agora.`
            );
          }
          handleOrderAlert(eventName, payload, false);
          break;
        case 'order_scheduled': {
          const order: Order | undefined = payload?.order;
          if (order) {
            upsertOrderLocal(order);
            const schedLabel = order.scheduled_for
              ? new Date(order.scheduled_for).toLocaleString('pt-BR')
              : '';
            const schedTitle =
              order.is_full === 1
                ? '🚨 SIRENE FULL AGENDADA — Super Express!'
                : '🚨 SIRENE CORRIDA AGENDADA — Super Express!';
            const schedBody = `${order.client_name}: ${order.pickup_neighborhood} → ${order.delivery_neighborhood} (${schedLabel})`;
            const curAlertCfg = getAlertAudioConfig();

            if (cur.role === 'admin') {
              knownAlertedOrderIdsRef.current.add(order.id);
              playCentralTwoShotAlert(false, order.id, true, {
                title: schedTitle,
                body: schedBody,
              });
              setLoudBannerOrder(order);
            } else if (
              cur.role === 'courier' &&
              cur.is_online === 1 &&
              !order.excluded_courier_ids?.includes(cur.id)
            ) {
              nativeStartedOrderIdsRef.current.add(order.id);
              playPrioritySirenAlert(false, order.id, undefined, {
                title: schedTitle,
                body: schedBody,
                maxRepeats: curAlertCfg.maxRepeats,
                repeatIntervalSec: curAlertCfg.repeatIntervalSec,
              });
              setLoudBannerOrder(order);
            }
            if (cur.role === 'admin' || (cur.role === 'courier' && cur.is_online === 1)) {
              setScheduleBanner(
                `🚨 Nova corrida agendada — Super Express! Nova corrida! (${order.order_code} · ${schedLabel})`
              );
              if (!isNativeApp()) {
                showPushNotification(
                  schedTitle,
                  schedBody,
                  order.id,
                  undefined,
                  { urgent: true, soundMode: 'loud', tag: `order-${order.id}` }
                );
              }
            }
            scheduleScopedSync(['orders', 'history']);
          }
          break;
        }
        case 'scheduled_reminder': {
          if (payload?.order && (cur.role === 'admin' || (cur.role === 'courier' && cur.is_online === 1))) {
            const mins = Number(payload.minutesLeft || 20);
            const remTitle = '🚨 SIRENE: Corrida Agendada — Super Express!';
            const remBody =
              payload.message || `Faltam ${mins} minutos para a corrida ${payload.order.order_code}`;
            const curAlertCfg = getAlertAudioConfig();

            if (cur.role === 'admin') {
              playCentralTwoShotAlert(false, payload.order.id, true, {
                title: remTitle,
                body: remBody,
              });
            } else {
              nativeStartedOrderIdsRef.current.add(payload.order.id);
              playPrioritySirenAlert(false, payload.order.id, undefined, {
                title: remTitle,
                body: remBody,
                maxRepeats: curAlertCfg.maxRepeats,
                repeatIntervalSec: curAlertCfg.repeatIntervalSec,
              });
            }
            setScheduleBanner(
              payload.message || `🚨 Aviso de corrida agendada (${payload.order.order_code})`
            );
            if (!isNativeApp()) {
              showPushNotification(
                remTitle,
                remBody,
                payload.order.id,
                undefined,
                { urgent: true, soundMode: 'loud', tag: `sched-${payload.order.id}-${mins}` }
              );
            }
            scheduleScopedSync(['orders', 'history']);
          }
          break;
        }
        case 'order_updated':
          if (payload?.order) {
            const incomingOrder = payload.order as Order;
            const prevOrder = ordersRef.current.find((o) => o.id === incomingOrder.id);
            const noLongerAvailableForCourier =
              incomingOrder.status !== 'waiting' ||
              (cur.role === 'courier' &&
                ((incomingOrder.courier_id != null && incomingOrder.courier_id !== cur.id) ||
                  incomingOrder.rejected_by_couriers?.includes(cur.id) ||
                  incomingOrder.excluded_courier_ids?.includes(cur.id)));
            if (noLongerAvailableForCourier) {
              nativeStartedOrderIdsRef.current.delete(incomingOrder.id);
              stopAllAlertSounds(incomingOrder.id);
              markOrderSeen(incomingOrder.id);
              setLoudBannerOrder((prev) => (prev?.id === incomingOrder.id ? null : prev));
            }
            if (
              cur.role === 'client' &&
              incomingOrder.status === 'accepted' &&
              prevOrder?.status === 'waiting'
            ) {
              playNoticeChime();
              if (!isNativeApp()) {
                showPushNotification(
                  `Motoboy aceitou a corrida ${incomingOrder.order_code}!`,
                  `${incomingOrder.courier_name || 'Um motoboy'} está a caminho da coleta.`,
                  incomingOrder.id,
                  undefined,
                  { urgent: false, soundMode: 'soft' }
                );
              }
            }
            upsertOrderLocal(incomingOrder);
            const paidChanged =
              incomingOrder.pix_payment_status === 'paid' || incomingOrder.is_paid === 1;
            scheduleScopedSync(
              paidChanged ? ['orders', 'history', 'payments'] : ['orders', 'history']
            );
          } else {
            scheduleScopedSync(['orders', 'history']);
          }
          break;
        case 'order_deleted':
          if (payload?.orderId) {
            const delId = Number(payload.orderId);
            nativeStartedOrderIdsRef.current.delete(delId);
            stopAllAlertSounds(delId);
            dismissOrderNotifications(delId).catch(() => {});
            setLoudBannerOrder((prev) => (prev?.id === delId ? null : prev));
            setOrders((prev) => prev.filter((o) => o.id !== delId));
          }
          scheduleScopedSync(['orders', 'history']);
          break;
        case 'orders_refresh':
        case 'history_updated':
          scheduleScopedSync(['orders', 'history']);
          break;
        case 'payment_recorded':
          scheduleScopedSync(['orders', 'history', 'payments', 'users']);
          break;
        case 'profile_updated':
          if (payload?.user) {
            const incomingUser = payload.user as UserProfile;
            if (incomingUser.id === cur.id) {
              setUser((prev) => (prev ? { ...prev, ...incomingUser } : incomingUser));
            }
            if (cur.role === 'admin') {
              setUsers((prev) => {
                const idx = prev.findIndex((u) => u.id === incomingUser.id);
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = incomingUser;
                  return next;
                }
                return [incomingUser, ...prev];
              });
            }
          } else if (payload?.deletedUserId && cur.role === 'admin') {
            const delUid = Number(payload.deletedUserId);
            setUsers((prev) => prev.filter((u) => u.id !== delUid));
          }
          scheduleScopedSync(cur.role === 'admin' ? ['users', 'orders'] : ['orders']);
          break;
        case 'courier_location': {
          const cid = Number(payload?.userId);
          const lat = Number(payload?.lat);
          const lng = Number(payload?.lng);
          if (Number.isFinite(cid) && Number.isFinite(lat) && Number.isFinite(lng)) {
            const locAt =
              typeof payload?.location_updated_at === 'string'
                ? payload.location_updated_at
                : typeof payload?.updated_at === 'string'
                ? payload.updated_at
                : new Date().toISOString();
            const hasBatt =
              payload?.battery_level !== undefined &&
              payload?.battery_level !== null &&
              Number.isFinite(Number(payload.battery_level));
            const battVal = hasBatt ? Number(payload.battery_level) : undefined;
            const battAt =
              typeof payload?.battery_updated_at === 'string'
                ? payload.battery_updated_at
                : undefined;

            setUsers((prev) => {
              let changed = false;
              const next = prev.map((u) => {
                if (u.id !== cid) return u;
                if (
                  u.lat === lat &&
                  u.lng === lng &&
                  u.location_updated_at === locAt &&
                  (battVal === undefined || u.battery_level === battVal)
                ) {
                  return u;
                }
                changed = true;
                return {
                  ...u,
                  lat,
                  lng,
                  location_updated_at: locAt,
                  ...(battVal !== undefined
                    ? {
                        battery_level: battVal,
                        ...(battAt ? { battery_updated_at: battAt } : {}),
                      }
                    : {}),
                };
              });
              return changed ? next : prev;
            });

            if (cid === cur.id) {
              setUser((prev) =>
                prev
                  ? {
                      ...prev,
                      lat,
                      lng,
                      location_updated_at: locAt,
                      ...(battVal !== undefined
                        ? {
                            battery_level: battVal,
                            ...(battAt ? { battery_updated_at: battAt } : {}),
                          }
                        : {}),
                    }
                  : prev
              );
            }

            setOrders((prev) => {
              let changed = false;
              const next = prev.map((o) => {
                if (o.courier_id !== cid) return o;
                if (
                  o.courier_lat === lat &&
                  o.courier_lng === lng &&
                  o.courier_location_updated_at === locAt
                ) {
                  return o;
                }
                changed = true;
                return {
                  ...o,
                  courier_lat: lat,
                  courier_lng: lng,
                  courier_location_updated_at: locAt,
                };
              });
              return changed ? next : prev;
            });
          }
          break;
        }
        case 'courier_status':
          if (payload?.user) {
            let statusChanged = false;
            setUsers((prev) => {
              let found = false;
              const next = prev.map((u) => {
                if (u.id === payload.user.id) {
                  found = true;
                  if (payload.user.is_online !== undefined && u.is_online !== payload.user.is_online) {
                    statusChanged = true;
                  }
                  return { ...u, ...payload.user };
                }
                return u;
              });
              if (!found && cur.role === 'admin') statusChanged = true;
              return next;
            });
            if (payload.user.id === cur.id) {
              setUser((prev) => (prev ? { ...prev, ...payload.user } : prev));
            }
            if (payload.user.lat != null && payload.user.lng != null) {
              setOrders((prev) => {
                let changed = false;
                const next = prev.map((o) => {
                  if (o.courier_id !== payload.user.id) return o;
                  const nextLat = payload.user.lat ?? o.courier_lat;
                  const nextLng = payload.user.lng ?? o.courier_lng;
                  if (o.courier_lat === nextLat && o.courier_lng === nextLng) return o;
                  changed = true;
                  return {
                    ...o,
                    courier_lat: nextLat,
                    courier_lng: nextLng,
                  };
                });
                return changed ? next : prev;
              });
            }
            if (cur.role === 'admin' && statusChanged) {
              scheduleScopedSync(['users', 'orders']);
            }
          }
          break;
        case 'settings_updated':
          if (payload?.settings) {
            setSettings(payload.settings);
          }
          break;
        case 'chat_message':
          handleIncomingChat(payload);
          break;
        case 'chat_message_deleted':
          if (payload?.message_id && payload?.thread_key) {
            setLatestDeletedMessage({
              thread_key: payload.thread_key,
              message_id: Number(payload.message_id),
            });
            refreshChatThreads().catch(() => {});
          }
          break;
        case 'force_logout':
          setForcedLogoutMsg(payload?.reason || 'Acesso bloqueado pela Central.');
          setCurrentAudioUserRole(null);
          unsubscribeWebPush().catch(() => {});
          setStoredToken(null);
          setUser(null);
          setOrders([]);
          setHistory([]);
          setUsers([]);
          setChatThreads([]);
          break;
        case 'security_alert':
          if (cur.role === 'admin') {
            const isEmergency =
              payload?.alert?.alert_type === 'client_emergency' ||
              payload?.alert?.alert_type === 'courier_help';
            if (isEmergency) {
              playEmergencySiren(true);
            } else {
              playNoticeChime();
            }
            if (payload?.alert) {
              setSecurityAlerts((prev) =>
                prev.some((a) => a.id === payload.alert.id) ? prev : [payload.alert, ...prev]
              );
              if (!isNativeApp()) {
                showPushNotification(
                  isEmergency ? '🚨 EMERGÊNCIA — Super Express!' : 'Alerta de Segurança',
                  payload.alert.message
                );
              }
            }
            scheduleScopedSync(['alerts', 'history']);
          }
          break;
        case 'notice_created':
          if (payload?.notice) {
            setNotices((prev) =>
              prev.some((n) => n.id === payload.notice.id)
                ? prev
                : [{ ...payload.notice, is_read: false }, ...prev]
            );
            if (cur.role === 'courier') {
              playNoticeChime();
              if (!isNativeApp()) {
                showPushNotification(
                  payload.notice.title || 'Motoboy',
                  payload.notice.message,
                  undefined,
                  undefined,
                  { urgent: false }
                );
              }
            }
          }
          scheduleScopedSync(['notices']);
          break;
        case 'whatsapp_client_update':
          if (cur.role === 'admin' && payload?.item) {
            setLatestWhatsAppItem(payload.item as WhatsAppOutboxItem);
          }
          break;
        case 'whatsapp_courier_status':
          if (cur.role === 'admin' && payload?.status) {
            setLiveCourierWaStatus(payload.status as CourierWhatsAppStatus);
          }
          break;
        case 'whatsapp_courier_dispatch':
          if (cur.role === 'admin' && payload?.item) {
            setLatestCourierWaDispatch(payload.item as CourierWhatsAppDispatchLog);
          }
          break;
        case 'order_delayed':
          if (cur.role === 'admin' && payload?.order) {
            const dOrd = payload.order as Order;
            const dMins = Number(payload.delay_minutes || 0);
            const nowDelayMs = Date.now();
            const liveOrder = ordersRef.current.find((o) => o.id === dOrd.id) || dOrd;
            const liveCourier =
              liveOrder.courier_id != null
                ? usersRef.current.find((u) => u.id === liveOrder.courier_id)
                : undefined;
            const freshestLocMs = Math.max(
              liveOrder.courier_location_updated_at
                ? Date.parse(liveOrder.courier_location_updated_at) || 0
                : 0,
              liveCourier?.location_updated_at
                ? Date.parse(liveCourier.location_updated_at) || 0
                : 0
            );
            const hasRecentLoc =
              liveOrder.status !== 'waiting' &&
              freshestLocMs > 0 &&
              nowDelayMs - freshestLocMs < 20 * 60 * 1000;
            const lastNotifiedAt = lastDelayedAlertByOrderRef.current.get(dOrd.id) || 0;
            if (dMins < 20 || hasRecentLoc || (lastNotifiedAt > 0 && nowDelayMs - lastNotifiedAt < 20 * 60 * 1000)) {
              break;
            }
            lastDelayedAlertByOrderRef.current.set(dOrd.id, nowDelayMs);
            setLatestDelayedEvent({
              order: dOrd,
              delay_minutes: dMins,
              reason: String(payload.reason || 'Corrida atrasada'),
              at: new Date(nowDelayMs).toISOString(),
            });
            playNoticeChime();
            if (!isNativeApp()) {
              showPushNotification(
                `⏰ Corrida Atrasada (${dOrd.order_code})`,
                String(payload.reason || 'Verifique o andamento desta corrida na Central.'),
                dOrd.id,
                undefined,
                { urgent: true, soundMode: 'soft', tag: `delay-${dOrd.id}` }
              );
            }
          }
          break;
        default:
          break;
      }
    };

    const sseEventTypes = [
      'order_created',
      'order_alert_repeat',
      'order_assigned',
      'scheduled_opened',
      'order_scheduled',
      'scheduled_reminder',
      'order_updated',
      'order_deleted',
      'orders_refresh',
      'history_updated',
      'profile_updated',
      'courier_location',
      'courier_status',
      'payment_recorded',
      'settings_updated',
      'chat_message',
      'chat_message_deleted',
      'force_logout',
      'security_alert',
      'notice_created',
      'whatsapp_client_update',
      'whatsapp_courier_status',
      'whatsapp_courier_dispatch',
      'order_delayed',
    ];

    for (const evtType of sseEventTypes) {
      es.addEventListener(evtType, (e) => {
        try {
          const data = JSON.parse((e as MessageEvent).data);
          dispatchRealtimeEvent(evtType, data);
        } catch {
          // ignore
        }
      });
    }

    es.addEventListener('connected', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data || '{}');
        if (typeof parsed?._bootId === 'string' && parsed._bootId !== currentBootId) {
          handledEvtSeqs.clear();
          currentBootId = parsed._bootId;
        }
      } catch {
        // ignore
      }
      realtimeAliveRef.current.sse = true;
      setRealtimeStatus({ ...realtimeAliveRef.current });
      if (sseHasConnectedOnce && userRef.current) {
        scheduleScopedSync(
          ['orders', 'history', 'notices', 'chat', 'users', 'payments', 'alerts', 'zones'],
          150
        );
      }
      sseHasConnectedOnce = true;
    });
    es.onerror = () => {
      realtimeAliveRef.current.sse = false;
      setRealtimeStatus({ ...realtimeAliveRef.current });
    };

    // Dedicated WebSocket connection for instant (< 1s) redundant real-time rides, status & location
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let connectWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let closed = false;

    const connectWs = () => {
      if (closed) return;
      if (isNativeApp() && !token) return;
      const wsPath = token ? `/ws/chat?token=${encodeURIComponent(token)}` : '/ws/chat';
      const wsUrl = resolveWsUrl(wsPath);
      try {
        ws = new WebSocket(wsUrl);
        wsClientRef.current = ws;
      } catch {
        reconnectTimer = setTimeout(connectWs, 2000);
        return;
      }

      const activeWs = ws;
      if (connectWatchdogTimer) clearTimeout(connectWatchdogTimer);
      connectWatchdogTimer = setTimeout(() => {
        if (activeWs.readyState === WebSocket.CONNECTING) {
          try {
            activeWs.close();
          } catch {
            // ignore
          }
        }
      }, 8000);

      activeWs.onopen = () => {
        if (connectWatchdogTimer) {
          clearTimeout(connectWatchdogTimer);
          connectWatchdogTimer = null;
        }
        wsClientRef.current = activeWs;
        wsLastHealthyAtRef.current = Date.now();
        realtimeAliveRef.current.ws = true;
        setRealtimeStatus({ ...realtimeAliveRef.current });
        if (wsHasConnectedOnce && userRef.current) {
          scheduleScopedSync(
            ['orders', 'history', 'notices', 'chat', 'users', 'payments', 'alerts', 'zones'],
            150
          );
        } else {
          refreshChatThreads().catch(() => {});
        }
        wsHasConnectedOnce = true;
        let lastWsMessageAt = Date.now();
        pingTimer = setInterval(() => {
          if (Date.now() - lastWsMessageAt > 24000) {
            try {
              activeWs.close();
            } catch {
              // ignore
            }
            return;
          }
          if (activeWs.readyState === WebSocket.OPEN) {
            activeWs.send(JSON.stringify({ type: 'ping' }));
          }
        }, 10000);
        activeWs.onmessage = (event) => {
          const nowMsg = Date.now();
          lastWsMessageAt = nowMsg;
          wsLastHealthyAtRef.current = nowMsg;
          try {
            const parsed = JSON.parse(String(event.data));
            if (parsed?.type && parsed.type !== 'pong') {
              dispatchRealtimeEvent(parsed.type, parsed);
            }
          } catch {
            // ignore
          }
        };
      };

      activeWs.onerror = () => {
        try {
          activeWs.close();
        } catch {
          // ignore
        }
      };

      activeWs.onclose = () => {
        if (connectWatchdogTimer) {
          clearTimeout(connectWatchdogTimer);
          connectWatchdogTimer = null;
        }
        if (wsClientRef.current === activeWs) {
          wsClientRef.current = null;
        }
        wsLastHealthyAtRef.current = 0;
        realtimeAliveRef.current.ws = false;
        setRealtimeStatus({ ...realtimeAliveRef.current });
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closed) {
          reconnectTimer = setTimeout(connectWs, 1200);
        }
      };
    };

    connectWs();

    return () => {
      closed = true;
      if (wsClientRef.current === ws) {
        wsClientRef.current = null;
      }
      wsLastHealthyAtRef.current = 0;
      realtimeAliveRef.current = { sse: false, ws: false };
      setRealtimeStatus({ sse: false, ws: false });
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (connectWatchdogTimer) clearTimeout(connectWatchdogTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (scopedSyncTimerRef.current) {
        clearTimeout(scopedSyncTimerRef.current);
        scopedSyncTimerRef.current = null;
      }
      ws?.close();
      es.close();
    };
  }, [user?.id, sseReconnectNonce, scheduleScopedSync, refreshChatThreads]);

  // Battery-friendly sync: instant via SSE/WS (<1s), 5s polling fallback ONLY when disconnected, or 15s safety check while visible
  useEffect(() => {
    if (!user) return;
    let lastSyncAt = Date.now();
    const syncNow = (force = false) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      const rtAlive = realtimeAliveRef.current.sse || realtimeAliveRef.current.ws;
      if (force) {
        if (now - lastSyncAt < 2000) return;
      } else if (rtAlive && now - lastSyncAt < 15000) {
        return;
      }
      lastSyncAt = now;

      if (user.role === 'admin') {
        apiFetch<{ users: UserProfile[] }>('/api/users')
          .then((res) => {
            if (Array.isArray(res?.users)) {
              setUsers((prev) => mergeUsersPreservingFresherLocation(prev, res.users));
            }
          })
          .catch(() => {});
      }
      apiFetch<{ orders: Order[] }>('/api/orders')
        .then((res) => {
          if (Array.isArray(res?.orders)) {
            setOrders((prev) => mergeOrdersPreservingFresherLocation(prev, res.orders));
          }
        })
        .catch(() => {});
      apiFetch<{ threads: ChatThread[] }>('/api/chat/threads')
        .then((res) => {
          if (Array.isArray(res?.threads)) {
            setChatThreads(res.threads);
          }
        })
        .catch(() => {});
    };
    const onFocusOrVisible = () => syncNow(true);
    const timer = setInterval(() => syncNow(false), 5000);
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [user?.id, user?.role]);

  // Immediate sound fallback: if a brand-new waiting order arrives via polling/sync (even when SSE reconnects), fire alert immediately
  useEffect(() => {
    if (!user || (user.role !== 'admin' && user.role !== 'courier')) {
      ordersBaselineUserRef.current = null;
      knownAlertedOrderIdsRef.current.clear();
      return;
    }
    if (ordersBaselineUserRef.current !== user.id) {
      ordersBaselineUserRef.current = user.id;
      knownAlertedOrderIdsRef.current = new Set(orders.map((o) => o.id));
      return;
    }
    const nowMs = Date.now();
    const freshWaiting: Order[] = [];
    for (const o of orders) {
      if (knownAlertedOrderIdsRef.current.has(o.id)) continue;
      knownAlertedOrderIdsRef.current.add(o.id);
      if (o.status !== 'waiting' || o.is_deleted === 1) continue;
      const createdMs = new Date(o.created_at).getTime();
      if (Number.isFinite(createdMs) && nowMs - createdMs > 10 * 60 * 1000) continue;
      if (user.role === 'courier') {
        if (user.is_online !== 1) continue;
        if (o.courier_id != null && o.courier_id !== user.id) continue;
        if (o.rejected_by_couriers?.includes(user.id)) continue;
        if (o.excluded_courier_ids?.includes(user.id)) continue;
      }
      freshWaiting.push(o);
    }
    if (freshWaiting.length === 0 || !soundEnabled) return;

    const newest = freshWaiting[0];
    const isSirenRide = newest.is_full === 1 || newest.is_scheduled === 1;
    const valorFmt = formatCurrency(Number(newest.total_amount || 0));
    const destino = newest.delivery_neighborhood || 'Curitiba';
    const coleta = newest.pickup_neighborhood || 'Curitiba';
    const title = isSirenRide
      ? '🚨 SIRENE NOVA CORRIDA — Super Express!'
      : '🔔 Nova Corrida — Super Express';

    if (user.role === 'admin') {
      const adminBody = `${newest.is_full === 1 ? '[FULL] ' : ''}Destino: ${destino} · Valor: ${valorFmt} · ${newest.client_name} (${newest.order_code})`;
      playCentralTwoShotAlert(false, newest.id, isSirenRide, { title, body: adminBody });
      setLoudBannerOrder(newest);
      if (!isNativeApp()) {
        showPushNotification(title, adminBody, newest.id, undefined, {
          soundMode: 'loud',
          urgent: true,
          tag: `order-${newest.id}`,
        });
      }
    } else if (user.role === 'courier') {
      const curAlertCfg = getAlertAudioConfig();
      const body = `${newest.is_full === 1 ? '[FULL] ' : ''}Destino: ${destino} · Valor: ${valorFmt} · Coleta: ${coleta} (${newest.order_code})`;
      seenOrderIdsRef.current.delete(newest.id);
      nativeStartedOrderIdsRef.current.add(newest.id);
      nativeStartedAtMapRef.current.set(newest.id, Date.now());
      setSeenTick((t) => t + 1);
      playNewRideAlert(false, newest.id, undefined, isSirenRide, {
        title,
        body,
        maxRepeats: curAlertCfg.maxRepeats,
        repeatIntervalSec: curAlertCfg.repeatIntervalSec,
      });
      setLoudBannerOrder(newest);
      if (!isNativeApp()) {
        showPushNotification(
          title,
          body,
          newest.id,
          (oid) => {
            markOrderSeen(oid);
            setFocusedOrderId(oid);
            setLoudBannerOrder(null);
          },
          { soundMode: 'loud', urgent: true, tag: `order-${newest.id}` }
        );
      }
    }
  }, [orders, user?.id, user?.role, user?.is_online, soundEnabled, markOrderSeen]);

  // Light sound fallback for ANY new chat message discovered via polling/sync (when SSE/WS was reconnecting)
  useEffect(() => {
    if (!user?.id) {
      chatBaselineUserRef.current = null;
      knownChatUnreadRef.current.clear();
      recentChatAlertAtRef.current.clear();
      return;
    }
    if (chatBaselineUserRef.current !== user.id) {
      chatBaselineUserRef.current = user.id;
      const initialMap = new Map<string, { unread: number; lastMessageAt: string }>();
      for (const t of chatThreads) {
        initialMap.set(t.thread_key, {
          unread: Number(t.unread_count || 0),
          lastMessageAt: String(t.last_message_at || ''),
        });
      }
      knownChatUnreadRef.current = initialMap;
      return;
    }

    const nowMs = Date.now();
    let newestUnreadThread: ChatThread | null = null;
    const nextMap = new Map(knownChatUnreadRef.current);

    for (const t of chatThreads) {
      const curUnread = Number(t.unread_count || 0);
      const curAt = String(t.last_message_at || '');
      const prev = knownChatUnreadRef.current.get(t.thread_key);
      nextMap.set(t.thread_key, { unread: curUnread, lastMessageAt: curAt });

      const hasNewUnread =
        curUnread > 0 &&
        (!prev || curUnread > prev.unread || (curAt !== '' && curAt !== prev.lastMessageAt));
      if (!hasNewUnread) continue;

      const lastAlerted = recentChatAlertAtRef.current.get(t.thread_key) || 0;
      if (nowMs - lastAlerted > 4000) {
        recentChatAlertAtRef.current.set(t.thread_key, nowMs);
        newestUnreadThread = t;
      }
    }
    knownChatUnreadRef.current = nextMap;

    if (newestUnreadThread && soundEnabled) {
      playChatMessageSound();
      const previewText = newestUnreadThread.last_message || 'Nova mensagem no chat';
      setChatToast({ sender: newestUnreadThread.title, preview: previewText });
      setTimeout(() => {
        setChatToast((prev) => (prev?.preview === previewText ? null : prev));
      }, 6000);
    }
  }, [chatThreads, user?.id, soundEnabled]);

  // Couriers: repeat alert + vibration until viewed/accepted, strictly honoring repeat limit
  const unseenRepeatableCourierOrders = useMemo(() => {
    if (!user || !soundEnabled) return [] as Order[];
    if (user.role !== 'courier' || user.is_online !== 1) return [] as Order[];
    return orders.filter(
      (o) =>
        o.status === 'waiting' &&
        o.is_deleted !== 1 &&
        (o.is_scheduled !== 1 || o.schedule_opened === 1) &&
        (!o.courier_id || o.courier_id === user.id) &&
        !o.rejected_by_couriers?.includes(user.id) &&
        !seenOrderIdsRef.current.has(o.id) &&
        (orderRepeatCountsRef.current.get(o.id) || 0) < alertAudioCfg.maxRepeats
    );
  }, [user, soundEnabled, orders, seenTick, alertAudioCfg.maxRepeats]);

  const hasCourierWaitingOpenRide = unseenRepeatableCourierOrders.length > 0;

  const hasCourierPrioritySirenRide = useMemo(() => {
    return unseenRepeatableCourierOrders.some(
      (o) => o.is_full === 1 || o.is_scheduled === 1
    );
  }, [unseenRepeatableCourierOrders]);

  const unseenOrdersRef = useRef<Order[]>([]);
  unseenOrdersRef.current = unseenRepeatableCourierOrders;
  const hasCourierPrioritySirenRideRef = useRef(false);
  hasCourierPrioritySirenRideRef.current = hasCourierPrioritySirenRide;

  const hasWaitingOpenRide = useMemo(() => {
    if (!user || !soundEnabled) return false;
    if (user.role === 'admin') {
      return orders.some(
        (o) =>
          o.status === 'waiting' &&
          o.is_deleted !== 1 &&
          (o.is_scheduled !== 1 || o.schedule_opened === 1)
      );
    }
    return hasCourierWaitingOpenRide;
  }, [user, soundEnabled, orders, hasCourierWaitingOpenRide]);

  const shouldKeepAudioAlive =
    Boolean(user) &&
    (stayAwakeBackground ||
      continuousPlaying ||
      (soundEnabled &&
        (hasWaitingOpenRide ||
          (user?.role === 'courier' && user?.is_online === 1 && bgKeepaliveEnabled))));

  // Keep background audio session + Wake Lock alive while open waiting rides exist, continuous audio plays, online courier awaits rides, or user chose "Manter em segundo plano"
  useEffect(() => {
    if (!shouldKeepAudioAlive) {
      setBackgroundAudioKeepalive(false);
      return;
    }
    setBackgroundAudioKeepalive(true);
    return () => {
      setBackgroundAudioKeepalive(false);
    };
  }, [shouldKeepAudioAlive]);

  // Couriers only: repeat [Sound -> speech] + vibrate until viewed/accepted or repeat limit reached
  useEffect(() => {
    if (!hasCourierWaitingOpenRide) {
      return;
    }
    const isAndroidNative = isNativeApp() && getNativePlatform() === 'android';
    const intervalMs = Math.max(4000, alertAudioCfg.repeatIntervalSec * 1000);
    const minGapMs = Math.max(2200, intervalMs - 1500);
    const stopWorker = startBackgroundRepeatWorker(2500, () => {
      const candidates = unseenOrdersRef.current.filter(
        (o) =>
          !seenOrderIdsRef.current.has(o.id) &&
          (orderRepeatCountsRef.current.get(o.id) || 0) < alertAudioCfg.maxRepeats
      );
      if (candidates.length === 0) {
        setSeenTick((t) => t + 1);
        return;
      }
      if (isAndroidNative) {
        const notYetStarted = candidates.filter((o) => !nativeStartedOrderIdsRef.current.has(o.id));
        if (notYetStarted.length === 0) {
          return;
        }
        const target = notYetStarted[0];
        for (const ord of notYetStarted) {
          nativeStartedOrderIdsRef.current.add(ord.id);
          nativeStartedAtMapRef.current.set(ord.id, Date.now());
          orderRepeatCountsRef.current.set(
            ord.id,
            (orderRepeatCountsRef.current.get(ord.id) || 0) + 1
          );
        }
        setSeenTick((t) => t + 1);
        const isTargetSiren =
          target.is_full === 1 || target.is_scheduled === 1 || hasCourierPrioritySirenRideRef.current;
        playNewRideAlert(false, target.id, undefined, isTargetSiren, {
          title: isTargetSiren ? '🚨 SIRENE — Super Express!' : '🔔 Nova Corrida — Super Express!',
          body: `${target.is_full === 1 ? '[FULL] ' : ''}Destino: ${
            target.delivery_neighborhood || 'Curitiba'
          } · Coleta: ${target.pickup_neighborhood || 'Curitiba'} (${target.order_code})`,
          maxRepeats: alertAudioCfg.maxRepeats,
          repeatIntervalSec: alertAudioCfg.repeatIntervalSec,
        });
        return;
      }

      if (!isRideAlertPlaying() && Date.now() - getLastRideAlertFinishedAt() >= minGapMs) {
        const target = candidates[0];
        for (const ord of candidates) {
          orderRepeatCountsRef.current.set(
            ord.id,
            (orderRepeatCountsRef.current.get(ord.id) || 0) + 1
          );
        }
        setSeenTick((t) => t + 1);
        const isTargetSiren = hasCourierPrioritySirenRideRef.current;
        playNewRideAlert(false, target.id, undefined, isTargetSiren, {
          title: isTargetSiren ? '🚨 SIRENE — Super Express!' : '🔔 Nova Corrida — Super Express!',
          body: `Aguardando aceite! Destino: ${
            target.delivery_neighborhood || 'Curitiba'
          } · Coleta: ${target.pickup_neighborhood || 'Curitiba'} (${target.order_code})`,
        });
      }
    });
    return () => {
      stopWorker();
    };
  }, [hasCourierWaitingOpenRide, alertAudioCfg.maxRepeats, alertAudioCfg.repeatIntervalSec]);

  async function handleLogout(customForcedMessage?: string) {
    allowDirectCloseRef.current = true;
    nativeStartedOrderIdsRef.current.clear();
    nativeStartedAtMapRef.current.clear();
    knownAlertedOrderIdsRef.current.clear();
    ordersBaselineUserRef.current = null;
    chatBaselineUserRef.current = null;
    knownChatUnreadRef.current.clear();
    recentChatAlertAtRef.current.clear();
    stopAllAlertSounds();
    stopContinuousAudio();
    stopNativeStandbyService().catch(() => {});
    stopNativeRideTracking().catch(() => {});
    setStayAwakeBackground(false);
    try {
      sessionStorage.removeItem('se_stay_awake_bg');
    } catch {
      // ignore
    }
    setBackgroundAudioKeepalive(false);
    await releaseScreenWakeLock().catch(() => {});
    await Promise.allSettled([unsubscribeWebPush(), unregisterNativePushFromServer()]);
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    if (customForcedMessage) {
      setForcedLogoutMsg(customForcedMessage);
    }
    setCurrentAudioUserRole(null);
    setStoredToken(null);
    setPushSynced(false);
    setPushChecked(false);
    setUser(null);
    setOrders([]);
    setHistory([]);
    setUsers([]);
    setNotices([]);
    setChatThreads([]);
    setSecurityAlerts([]);
    setLatestIncomingMessage(null);
    setChatToast(null);
    setLoudBannerOrder(null);
    setScheduleBanner('');
    setBackgroundActiveToast('');
  }

  async function handleKeepInBackground() {
    setExitBusy(true);
    // Fecha o pop-up imediatamente e memoriza a escolha para não ficar reaparecendo
    keepBgAlwaysRef.current = true;
    lastBackHandledAtRef.current = Date.now();
    exitModalOpenRef.current = false;
    setExitModalOpen(false);
    try {
      localStorage.setItem('se_keep_bg_always', '1');
      sessionStorage.setItem('se_stay_awake_bg', '1');
    } catch {
      // ignore storage errors
    }

    try {
      allowDirectCloseRef.current = false;
      unlockAudioContext();
      setSoundEnabled(true);
      setSoundEnabledState(true);
      markSoundConfirmed(true);
      setPermissionMode('sound', 'always');

      setBackgroundKeepaliveEnabled(true);
      setBgKeepaliveEnabledState(true);
      markBackgroundConfirmed(true);
      setPermissionMode('background', 'always');

      setStayAwakeBackground(true);
      setBackgroundAudioKeepalive(true);
      await requestScreenWakeLock().catch(() => {});

      if (
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'default'
      ) {
        const perm = await requestNotificationPermission().catch(() => Notification.permission);
        setNotificationsGranted(perm === 'granted');
      }
      await syncPushSubscriptionNow().catch(() => {});
      refreshConfirmedFlags();

      if (typeof document !== 'undefined' && document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }

      if (isNativeApp()) {
        const minRes = await minimizeNativeApp();
        setBackgroundActiveToast(
          minRes?.iosHomeHint
            ? '✅ App ativo no iPhone! Aperte o botão Início ou bloqueie a tela — notificações Time-Sensitive seguem ativas.'
            : '✅ App minimizado e ativo em segundo plano! Você continuará recebendo corridas e voz mesmo com a tela desligada.'
        );
      } else {
        setBackgroundActiveToast(
          '✅ App mantido acordado em segundo plano! Agora basta apertar o botão Início (Home) ou bloquear a tela — notificações e som seguem ativos.'
        );
      }
      setTimeout(() => {
        setBackgroundActiveToast('');
      }, 6000);
    } finally {
      setExitBusy(false);
    }
  }

  async function handleCloseAndStopAll() {
    setExitBusy(true);
    allowDirectCloseRef.current = true;
    keepBgAlwaysRef.current = false;
    try {
      localStorage.removeItem('se_keep_bg_always');
      sessionStorage.removeItem('se_stay_awake_bg');
    } catch {
      // ignore storage errors
    }
    try {
      setBackgroundKeepaliveEnabled(false);
      setBgKeepaliveEnabledState(false);
      await handleLogout(
        'Aplicativo encerrado. Todos os avisos e alertas em segundo plano foram parados.'
      );
      setExitModalOpen(false);
      try {
        window.close();
      } catch {
        // ignore when browser restricts script-initiated tab closing
      }
    } finally {
      setExitBusy(false);
    }
  }

  async function handleAcknowledgeSecurityAlert(id: number) {
    try {
      await apiFetch(`/api/security-alerts/${id}/acknowledge`, { method: 'POST' });
      setSecurityAlerts((prev) =>
        prev.map((a) => (a.id === id ? { ...a, is_acknowledged: 1 } : a))
      );
    } catch {
      // ignore
    }
  }

  async function handleToggleCourierOnline() {
    if (!user || user.role !== 'courier') return;
    setTogglingOnline(true);
    try {
      const nextOnline = user.is_online !== 1;
      let currentCoords: { lat?: number; lng?: number } = {};
      if (nextOnline) {
        unlockAudioContext();
        setBackgroundKeepaliveEnabled(true);
        setBgKeepaliveEnabledState(true);
        markBackgroundConfirmed(true);
        if (getPermissionMode('background') !== 'denied') {
          setPermissionMode('background', 'always');
        }
        if (getPermissionMode('sound') !== 'denied') {
          setSoundEnabled(true);
          setSoundEnabledState(true);
          markSoundConfirmed(true);
          setPermissionMode('sound', 'always');
        }
        if (getPermissionMode('notifications') !== 'denied') {
          setPermissionMode('notifications', 'always');
        }
        refreshConfirmedFlags();
        const alreadyGranted = await syncNotificationPermissionState();
        if (isNativeApp()) {
          if (!alreadyGranted) {
            const nativeRes = await requestAndSyncNativePush().catch(() => null);
            if (nativeRes?.granted) {
              setNotificationsGranted(true);
              setPushSynced(true);
              setPushChecked(true);
            }
          } else {
            syncPushSubscriptionNow().catch(() => {});
          }
        } else if (
          !alreadyGranted &&
          typeof window !== 'undefined' &&
          'Notification' in window &&
          Notification.permission === 'default'
        ) {
          const perm = await requestNotificationPermission();
          if (perm === 'granted') {
            setNotificationsGranted(true);
            ensureWebPushSubscribed().catch(() => {});
          }
        } else if (alreadyGranted) {
          ensureWebPushSubscribed().catch(() => {});
        }
        if (isNativeApp()) {
          const nativeLoc = await getNativeCurrentLocation().catch(() => null);
          if (nativeLoc) {
            currentCoords = { lat: nativeLoc.lat, lng: nativeLoc.lng };
          }
        }
        if (
          currentCoords.lat == null &&
          typeof navigator !== 'undefined' &&
          navigator.geolocation
        ) {
          currentCoords = await new Promise<{ lat?: number; lng?: number }>((resolve) => {
            navigator.geolocation.getCurrentPosition(
              (pos) => {
                if (pos.timestamp && Date.now() - pos.timestamp > 45_000) {
                  resolve({});
                  return;
                }
                resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
              },
              () => resolve({}),
              { enableHighAccuracy: true, maximumAge: 2000, timeout: 4000 }
            );
          });
        }
      }
      const batteryLevel = await readCurrentBatteryLevel().catch(() => null);
      const res = await apiFetch<{ user: UserProfile }>('/api/courier/status', {
        method: 'POST',
        body: JSON.stringify({
          is_online: nextOnline,
          ...currentCoords,
          ...(batteryLevel !== null ? { battery_level: batteryLevel } : {}),
        }),
      });
      setUser(res.user);
      await loadRoleData(res.user);
    } catch {
      // ignore
    } finally {
      setTogglingOnline(false);
    }
  }

  async function handleMarkNoticeRead(id: number) {
    try {
      await apiFetch(`/api/notices/${id}/read`, { method: 'POST' });
      setNotices((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
    } catch {
      // ignore
    }
  }

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 text-sm text-zinc-600 dark:text-zinc-300">
        Carregando Motoboy...
      </div>
    );
  }

  if (!user || !settings) {
    return (
      <>
        <OfflineIndicator />
        {updateAvailable && <UpdatePromptBanner onDismiss={() => setUpdateAvailable(false)} />}
        <LoginView
          dark={dark}
          onToggleDark={() => setDark(!dark)}
          publicInfo={publicInfo}
          forcedMessage={forcedLogoutMsg}
          onLoginSuccess={(loggedUser, appSettings) => {
            allowDirectCloseRef.current = false;
            setForcedLogoutMsg('');
            setUser(loggedUser);
            setSettings(appSettings);
            loadRoleData(loggedUser).catch(() => {});
            syncPushSubscriptionNow().catch(() => {});
          }}
        />
      </>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      <OfflineIndicator />
      {updateAvailable && <UpdatePromptBanner onDismiss={() => setUpdateAvailable(false)} />}
      <BrandHeader
        user={user}
        dark={dark}
        onToggleDark={() => setDark(!dark)}
        soundEnabled={soundEnabled}
        onToggleSound={handleToggleSound}
        onLogout={() => handleLogout()}
        onRequestExit={() => setExitModalOpen(true)}
        onToggleCourierOnline={user.role === 'courier' ? handleToggleCourierOnline : undefined}
        togglingOnline={togglingOnline}
        onOpenPermissions={() => setPermissionsModalOpen(true)}
        permissionsNeedsAttention={permissionsNeedsAttention}
        onOpenAudioCenter={() => setAudioCenterOpen(true)}
        continuousAudioPlaying={continuousPlaying}
        sidebarOpen={user.role === 'admin' ? adminSidebarOpen : undefined}
        onToggleSidebar={user.role === 'admin' ? handleToggleAdminSidebar : undefined}
      />

      <ExitBackgroundModal
        open={exitModalOpen}
        busy={exitBusy}
        onConfirmKeepBackground={handleKeepInBackground}
        onConfirmCloseAll={handleCloseAndStopAll}
        onCancel={() => setExitModalOpen(false)}
      />

      {permissionsModalOpen && (
        <Suspense fallback={null}>
          <PermissionsSetupModal
            open={permissionsModalOpen}
            onClose={() => {
              refreshConfirmedFlags();
              syncNotificationPermissionState().catch(() => {});
              refreshNativePermsStatus().catch(() => {});
              setPermissionsModalOpen(false);
            }}
            userRole={user.role}
            userId={user.id}
            onOnboardingComplete={() => {
              refreshConfirmedFlags();
              syncNotificationPermissionState().catch(() => {});
              syncPushSubscriptionNow().catch(() => {});
              refreshNativePermsStatus().catch(() => {});
              if (user.role === 'courier' && user.is_online === 1 && isNativeApp()) {
                startNativeStandbyService({ userId: user.id, isOnline: true }).catch(() => {});
              }
            }}
            onOpenAudioCenter={() => setAudioCenterOpen(true)}
            onSoundEnabledChange={(enabled) => {
              setSoundEnabledState(enabled);
              refreshConfirmedFlags();
            }}
            onBgKeepaliveChange={(enabled) => {
              setBgKeepaliveEnabledState(enabled);
              refreshConfirmedFlags();
            }}
            onNotificationPermissionChange={(granted) => {
              setNotificationsGranted(granted);
            }}
            onPushSyncedChange={(synced) => {
              setPushSynced(synced);
              setPushChecked(true);
            }}
            onConfirmedFlagsChange={() => {
              refreshConfirmedFlags();
              refreshNativePermsStatus().catch(() => {});
            }}
          />
        </Suspense>
      )}

      {audioCenterOpen && (
        <Suspense fallback={null}>
          <BackgroundAudioCenterModal
            open={audioCenterOpen}
            onClose={() => setAudioCenterOpen(false)}
            onOpenPermissions={() => {
              setAudioCenterOpen(false);
              setPermissionsModalOpen(true);
            }}
            soundEnabled={soundEnabled}
            onToggleSound={handleToggleSound}
            realtimeConnected={realtimeStatus}
            activeRepeatOrderId={unseenRepeatableCourierOrders[0]?.id ?? null}
            activeRepeatCount={
              unseenRepeatableCourierOrders[0]
                ? orderRepeatCountsRef.current.get(unseenRepeatableCourierOrders[0].id) || 0
                : 0
            }
            onAcknowledgeActiveAlert={() => {
              for (const ord of unseenRepeatableCourierOrders) {
                markOrderSeen(ord.id);
              }
              setLoudBannerOrder(null);
            }}
            userRole={user.role}
          />
        </Suspense>
      )}

      {backgroundActiveToast && (
        <div className="bg-emerald-700 text-white px-4 py-2.5 border-b border-emerald-800">
          <div className="max-w-[1200px] mx-auto flex items-center justify-between gap-3 text-xs sm:text-sm font-semibold">
            <span>{backgroundActiveToast}</span>
            <button
              type="button"
              onClick={() => setBackgroundActiveToast('')}
              aria-label="Fechar aviso"
              className="p-1 hover:bg-emerald-800 rounded shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Clear actionable banner shown ONLY when one or more permissions still need setup or are blocked */}
      {(user.role === 'courier' || user.role === 'admin') &&
        permissionsNeedsAttention &&
        !permBannerDismissed && (
          <div className="bg-amber-500 text-zinc-950 px-4 py-2.5 border-b border-amber-600">
            <div className="max-w-[1200px] mx-auto flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-bold min-w-0">
                <Bell className="w-4 h-4 shrink-0" />
                <span>
                  {isEmbeddedIframe()
                    ? 'Preview incorporado: abra o link direto no navegador para liberar notificações na tela desligada.'
                    : browserNotifBlocked
                    ? 'Notificações bloqueadas no navegador — toque em "Configurar Permissões" para ver o passo a passo ou escolher outra opção.'
                    : `Permissões pendentes (${missingPermissionLabels.join(', ')}) — toque para liberar "Permitir sempre" (padrão recomendado) e tocar com a tela apagada.`}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setPermissionsModalOpen(true)}
                  className="px-3 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 text-white text-xs font-bold transition-colors"
                >
                  Configurar Permissões
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPermBannerDismissed(true);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-zinc-900/30 bg-amber-400/60 hover:bg-amber-400 text-zinc-950 text-xs font-semibold transition-colors"
                >
                  Agora não
                </button>
              </div>
            </div>
          </div>
        )}

      {/* Urgent In-App Alert Banner (High-visibility red pulsing Siren for Full / Scheduled rides; orange for normal rides) */}
      {loudBannerOrder &&
        (user.role === 'courier' || user.role === 'admin') && (() => {
          const isSirenBanner =
            loudBannerOrder.is_full === 1 || loudBannerOrder.is_scheduled === 1;
          const bannerRouteKm =
            loudBannerOrder.pickup_lat != null &&
            loudBannerOrder.pickup_lng != null &&
            loudBannerOrder.delivery_lat != null &&
            loudBannerOrder.delivery_lng != null
              ? haversineKm(
                  loudBannerOrder.pickup_lat,
                  loudBannerOrder.pickup_lng,
                  loudBannerOrder.delivery_lat,
                  loudBannerOrder.delivery_lng
                )
              : null;
          const bannerCourierShare =
            loudBannerOrder.courier_amount && loudBannerOrder.courier_amount > 0
              ? Number(loudBannerOrder.courier_amount)
              : Number(
                  ((Number(loudBannerOrder.total_amount || 0) * (user.courier_percent || 75)) / 100).toFixed(2)
                );
          const refStartMs = loudBannerOrder.assigned_at
            ? new Date(loudBannerOrder.assigned_at).getTime()
            : loudBannerReceivedAt;
          const secLeft = Math.max(0, Math.ceil((30000 - (loudBannerNowMs - refStartMs)) / 1000));
          const bannerLabel =
            loudBannerOrder.is_full === 1 && loudBannerOrder.is_scheduled === 1
              ? '🚨 SIRENE CORRIDA FULL AGENDADA — Super Express! Nova corrida!'
              : loudBannerOrder.is_full === 1
              ? '🚨 SIRENE CORRIDA FULL — Super Express! Nova corrida!'
              : loudBannerOrder.is_scheduled === 1
              ? '🚨 SIRENE CORRIDA AGENDADA — Super Express! Nova corrida!'
              : '🔔 Nova Corrida — Super Express';
          return (
            <div
              className={`px-4 py-3 text-white ${
                isSirenBanner
                  ? 'bg-red-600 border-b-2 border-red-800 shadow-lg'
                  : 'bg-orange-600 border-b border-orange-700'
              }`}
            >
              <div className="max-w-[1200px] mx-auto flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    markOrderSeen(loudBannerOrder.id);
                    if (user.role === 'courier') {
                      setFocusedOrderId(loudBannerOrder.id);
                    }
                    setLoudBannerOrder(null);
                  }}
                  className="flex items-center gap-3 text-left"
                >
                  {isSirenBanner ? (
                    <Siren className="w-6 h-6 shrink-0 animate-bounce text-amber-200" />
                  ) : (
                    <Bell className="w-5 h-5 shrink-0" />
                  )}
                  <div>
                    <div className="font-display font-extrabold text-sm sm:text-base flex flex-wrap items-center gap-2">
                      <span>
                        {bannerLabel} ({loudBannerOrder.order_code})
                      </span>
                      {user.role === 'courier' && (
                        <span className="px-2 py-0.5 rounded bg-zinc-950/70 text-amber-300 text-[11px] font-mono font-black tabular-nums">
                          ⏱ {secLeft > 0 ? `${secLeft}s para aceitar` : 'Disponível'}
                        </span>
                      )}
                      {isSirenBanner && (
                        <span className="px-2 py-0.5 rounded bg-amber-300 text-red-950 text-[10px] font-black uppercase tracking-wider animate-pulse">
                          Prioridade
                        </span>
                      )}
                    </div>
                    <div className={`text-xs ${isSirenBanner ? 'text-red-100' : 'text-orange-100'}`}>
                      Destino: {loudBannerOrder.delivery_neighborhood}
                      {bannerRouteKm != null ? ` · Dist.: ~${bannerRouteKm.toFixed(1)} km` : ''} ·{' '}
                      {user.role === 'courier'
                        ? `Seu ganho: ${formatCurrency(bannerCourierShare)} (Total ${formatCurrency(
                            Number(loudBannerOrder.total_amount || 0)
                          )})`
                        : `Valor: ${formatCurrency(Number(loudBannerOrder.total_amount || 0))}`}{' '}
                      · Coleta: {loudBannerOrder.pickup_neighborhood}
                      {user.role === 'courier' ? ' · Toque para abrir' : ''}
                    </div>
                  </div>
                </button>
                <div className="flex items-center gap-2 shrink-0">
                  {user.role === 'courier' && (
                    <button
                      type="button"
                      onClick={() => {
                        markOrderSeen(loudBannerOrder.id);
                        setFocusedOrderId(loudBannerOrder.id);
                        setLoudBannerOrder(null);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-white text-orange-700 hover:bg-orange-50 text-xs font-black uppercase shadow-sm"
                    >
                      Ver / Aceitar
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      markOrderSeen(loudBannerOrder.id);
                      setLoudBannerOrder(null);
                    }}
                    className={`p-1 rounded ${
                      isSirenBanner ? 'hover:bg-red-700' : 'hover:bg-orange-700'
                    }`}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Scheduled Ride Alert Banner */}
      {scheduleBanner && (
        <div className="bg-blue-700 text-white px-4 py-2.5 border-b border-blue-800">
          <div className="max-w-[1200px] mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs sm:text-sm font-semibold">
              <Siren className="w-4 h-4 text-amber-300 animate-pulse shrink-0" />
              <CalendarClock className="w-4 h-4 shrink-0" />
              <span>{scheduleBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setScheduleBanner('')}
              className="p-1 hover:bg-blue-800 rounded"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* New Chat Message Toast Banner */}
      {chatToast && (
        <div className="bg-purple-800 text-white px-4 py-2.5 border-b border-purple-900">
          <div className="max-w-[1200px] mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs sm:text-sm min-w-0">
              <MessageCircle className="w-4 h-4 text-orange-400 shrink-0" />
              <span className="truncate">
                <strong>Nova mensagem no Chat ({chatToast.sender}):</strong> {chatToast.preview}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setChatToast(null)}
              className="p-1 hover:bg-purple-900 rounded shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <main className="flex-1">
        <Suspense
          fallback={
            <div className="max-w-[1200px] mx-auto px-4 py-16 flex flex-col items-center justify-center gap-3 text-zinc-500">
              <div className="w-8 h-8 rounded-full border-4 border-orange-500 border-t-transparent animate-spin" />
              <span className="text-sm font-semibold">Carregando painel...</span>
            </div>
          }
        >
          {user.role === 'client' && (
            <ClientDashboard
              user={user}
              settings={settings}
              orders={orders}
              history={history}
              payments={payments}
              notices={notices}
              chatThreads={chatThreads}
              latestIncomingMessage={latestIncomingMessage}
              latestDeletedMessage={latestDeletedMessage}
              onRefreshChatThreads={refreshChatThreads}
              onRefresh={refreshAll}
              onMarkNoticeRead={handleMarkNoticeRead}
              onUserUpdated={(u) => setUser(u)}
              onOpenPermissions={() => setPermissionsModalOpen(true)}
              onOpenAudioCenter={() => setAudioCenterOpen(true)}
            />
          )}

          {user.role === 'courier' && (
            <CourierDashboard
              user={user}
              settings={settings}
              dark={dark}
              onToggleDark={() => setDark(!dark)}
              onToggleCourierOnline={handleToggleCourierOnline}
              togglingOnline={togglingOnline}
              onUserUpdated={(u) => setUser(u)}
              orders={orders}
              history={history}
              notices={notices}
              chatThreads={chatThreads}
              latestIncomingMessage={latestIncomingMessage}
              latestDeletedMessage={latestDeletedMessage}
              onRefreshChatThreads={refreshChatThreads}
              focusedOrderId={focusedOrderId}
              soundEnabled={soundEnabled}
              onToggleSound={handleToggleSound}
              onClearFocusOrder={() => setFocusedOrderId(null)}
              onRefresh={refreshAll}
              onMarkNoticeRead={handleMarkNoticeRead}
              onOpenPermissions={() => setPermissionsModalOpen(true)}
              permissionsNeedsAttention={permissionsNeedsAttention}
              onOpenAudioCenter={() => setAudioCenterOpen(true)}
              onSendLocationWs={sendCourierLocationViaWs}
            />
          )}

          {user.role === 'admin' && (
            <AdminDashboard
              user={user}
              settings={settings}
              orders={orders}
              history={history}
              users={users}
              zones={zones}
              payments={payments}
              notices={notices}
              chatThreads={chatThreads}
              latestIncomingMessage={latestIncomingMessage}
              latestDeletedMessage={latestDeletedMessage}
              securityAlerts={securityAlerts}
              onAcknowledgeSecurityAlert={handleAcknowledgeSecurityAlert}
              onRefreshChatThreads={refreshChatThreads}
              onRefreshUsers={refreshUsers}
              onRefresh={refreshAll}
              onOpenPermissions={() => setPermissionsModalOpen(true)}
              onOpenAudioCenter={() => setAudioCenterOpen(true)}
              latestWhatsAppItem={latestWhatsAppItem}
              liveCourierWaStatus={liveCourierWaStatus}
              latestCourierWaDispatch={latestCourierWaDispatch}
              latestDelayedEvent={latestDelayedEvent}
              sidebarOpen={adminSidebarOpen}
              onToggleSidebar={handleToggleAdminSidebar}
            />
          )}
        </Suspense>
      </main>

      <AppFooter settings={settings} />
    </div>
  );
}
