import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  AlertTriangle,
  Ban,
  BarChart3,
  BatteryWarning,
  Bell,
  Calendar,
  CalendarClock,
  Camera,
  Check,
  CheckCircle2,
  ClipboardList,
  ClipboardPaste,
  Clock,
  Copy,
  Database,
  DollarSign,
  Download,
  Eye,
  FileSpreadsheet,
  Filter,
  History,
  Image as ImageIcon,
  KeyRound,
  Lock,
  Map as MapIcon,
  MapPin,
  Menu,
  MessageCircle,
  Navigation,
  Pencil,
  PlusSquare,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings,
  Share2,
  ShieldCheck,
  Siren,
  Smartphone,
  Trash2,
  Trophy,
  Unlock,
  UserCheck,
  Users,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch, getStoredToken } from '../utils/api';
import { isNativeApp, resolveApiUrl } from '../utils/nativeBridge';
import { BUSINESS_HOURS_SUMMARY, getBusinessHoursStatus } from '../utils/businessHours';
import { maskPhone } from '../utils/masks';
import {
  formatClientPaymentSummary,
  formatCurrency,
  formatDateBR,
  formatDateTime,
  formatPaymentMethodLabel,
  formatShortTimeOrDate,
  isPeriodicPaymentMethod,
  haversineKm,
} from '../utils/geo';
import {
  MAIN_RINGTONE_ID,
  MAIN_RINGTONE_NAME,
  clearPersonalCustomRingtone,
  getActiveRingtoneSummary,
  playNewOrderVoiceAlert,
  playNoticeChime,
  playPrioritySirenAlert,
  setAppCustomRingtoneCache,
  subscribeRingtoneChanges,
  unlockAudioContext,
  validateAndReadAudioFile,
} from '../utils/audio';
import { exportRowsToCsv, printReportTable } from '../utils/tableImportExport';
import { useChatMenuBadgeCount, useSeenTokenCounts } from '../utils/menuSeen';
import { compressImageFile } from '../utils/imageCompress';
import AddressPicker, { type SelectedAddressValue } from './AddressPicker';
import AudioFilePicker from './AudioFilePicker';
import ChatPanel from './ChatPanel';
import OsmMap from './OsmMap';
import PasswordInput from './PasswordInput';
import SearchableSelect from './SearchableSelect';
import PersonDetailModal from './admin/PersonDetailModal';
import ZonesPanel from './admin/ZonesPanel';
const CourierPayoutsPanel = lazy(() => import('./admin/CourierPayoutsPanel'));
const CourierRankingPanel = lazy(() => import('./admin/CourierRankingPanel'));
const DailyReportPanel = lazy(() => import('./admin/DailyReportPanel'));
import type {
  AppSettings,
  ChatMessage,
  ChatThread,
  ClientPayment,
  CourierWhatsAppConfig,
  CourierWhatsAppDispatchLog,
  CourierWhatsAppStatus,
  GeocodeSuggestion,
  Notice,
  Order,
  OrderExtraStop,
  OrderHistoryEvent,
  PaymentMethod,
  SecurityAlert,
  UserProfile,
  WhatsAppAutoConfig,
  WhatsAppNotifyStage,
  WhatsAppOutboxItem,
  Zone,
} from '../types';

type AdminSection =
  | 'home'
  | 'pending_approvals'
  | 'orders'
  | 'manual_order'
  | 'clients'
  | 'couriers'
  | 'finance'
  | 'courier_report'
  | 'courier_payouts'
  | 'courier_ranking'
  | 'daily_report'
  | 'history'
  | 'trash'
  | 'chat'
  | 'zones'
  | 'notices'
  | 'settings';

interface AdminDashboardProps {
  user: UserProfile;
  settings: AppSettings;
  orders: Order[];
  history: OrderHistoryEvent[];
  users: UserProfile[];
  zones: Zone[];
  payments: ClientPayment[];
  notices: Notice[];
  chatThreads: ChatThread[];
  latestIncomingMessage: { thread_key: string; message: ChatMessage } | null;
  latestDeletedMessage?: { thread_key: string; message_id: number } | null;
  latestWhatsAppItem?: WhatsAppOutboxItem | null;
  liveCourierWaStatus?: CourierWhatsAppStatus | null;
  latestCourierWaDispatch?: CourierWhatsAppDispatchLog | null;
  latestDelayedEvent?: { order: Order; delay_minutes: number; reason: string; at: string } | null;
  securityAlerts: SecurityAlert[];
  onAcknowledgeSecurityAlert: (id: number) => Promise<void>;
  onRefreshChatThreads: () => Promise<void>;
  onRefreshUsers?: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onOpenPermissions?: () => void;
  onOpenAudioCenter?: () => void;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

function getLocalDatetimeMin(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function AdminDashboard({
  user,
  settings,
  orders,
  history,
  users,
  zones,
  payments,
  notices,
  chatThreads,
  latestIncomingMessage,
  latestDeletedMessage,
  latestWhatsAppItem,
  liveCourierWaStatus,
  latestCourierWaDispatch,
  latestDelayedEvent,
  securityAlerts,
  onAcknowledgeSecurityAlert,
  onRefreshChatThreads,
  onRefreshUsers,
  onRefresh,
  onOpenPermissions,
  onOpenAudioCenter,
  sidebarOpen,
  onToggleSidebar,
}: AdminDashboardProps) {
  const [section, setSection] = useState<AdminSection>('home');
  const activeSecurityAlerts = securityAlerts.filter((a) => a.is_acknowledged === 0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const isSidebarOpen = sidebarOpen !== undefined ? sidebarOpen : mobileMenuOpen;
  const toggleSidebar = onToggleSidebar ?? (() => setMobileMenuOpen((v) => !v));

  // Home sub-tab (includes the single Live Map)
  const [homeTab, setHomeTab] = useState<'overview' | 'live_map'>('overview');
  const [liveFocusCourierId, setLiveFocusCourierId] = useState<number | null>(null);
  const [liveFocusNonce, setLiveFocusNonce] = useState(0);
  const [liveFitAllNonce, setLiveFitAllNonce] = useState(0);

  // Orders filter + rapid filter controls
  const [ordersTab, setOrdersTab] = useState<'pending' | 'finished'>('pending');
  const [ordersSubFilter, setOrdersSubFilter] = useState<'all' | 'waiting' | 'in_progress' | 'overdue'>('all');
  const [orderFilterSearch, setOrderFilterSearch] = useState('');
  const [orderFilterClientId, setOrderFilterClientId] = useState('all');
  const [orderFilterCourierId, setOrderFilterCourierId] = useState('all');
  const [orderFilterDate, setOrderFilterDate] = useState('');
  const [orderFilterStatus, setOrderFilterStatus] = useState<string>('all');

  // Assign courier modal
  const [assignModalOrder, setAssignModalOrder] = useState<Order | null>(null);
  const [assignCourierSearch, setAssignCourierSearch] = useState('');

  // Edit order value & courier instructions modal
  const [editOrderModal, setEditOrderModal] = useState<Order | null>(null);
  const [editOrderAmount, setEditOrderAmount] = useState('');
  const [editOrderCourierAmount, setEditOrderCourierAmount] = useState('');
  const [editOrderCourierManual, setEditOrderCourierManual] = useState(false);
  const [editOrderReason, setEditOrderReason] = useState('');
  const [editOrderInstructions, setEditOrderInstructions] = useState('');
  const [savingOrderEdit, setSavingOrderEdit] = useState(false);

  // Cancel order modal with reason
  const [cancelOrderModal, setCancelOrderModal] = useState<Order | null>(null);
  const [cancelOrderReason, setCancelOrderReason] = useState('');
  const [copiedOrderId, setCopiedOrderId] = useState<number | null>(null);

  // Manual delivery / Dar Baixa modal (Central marks any open ride as delivered)
  const [deliverOrderModal, setDeliverOrderModal] = useState<Order | null>(null);
  const [deliverCourierId, setDeliverCourierId] = useState('');
  const [deliverReceiverName, setDeliverReceiverName] = useState('');
  const [deliverPhotoData, setDeliverPhotoData] = useState('');
  const [deliverNote, setDeliverNote] = useState('');
  const [deliveringOrder, setDeliveringOrder] = useState(false);

  // Inline delivery proof fields on ride card (foto da entrega + nome de quem recebeu)
  const [proofDraftByOrderId, setProofDraftByOrderId] = useState<
    Record<number, { receiver_name?: string; delivery_photo_data?: string | null }>
  >({});
  const [savingProofOrderId, setSavingProofOrderId] = useState<number | null>(null);
  const [previewPhotoUrl, setPreviewPhotoUrl] = useState<string | null>(null);

  // Inline Motoboy Designado name for Central-accepted rides (external / WhatsApp dispatch)
  const [courierDraftByOrderId, setCourierDraftByOrderId] = useState<Record<number, string>>({});
  const [savingCourierOrderId, setSavingCourierOrderId] = useState<number | null>(null);

  // Smart WhatsApp sharing (avoid opening duplicate WhatsApp Web tabs)
  const waWindowRef = useRef<Window | null>(null);
  const [waShareMode, setWaShareMode] = useState<'ask' | 'reuse_open_tab' | 'desktop_app'>(() => {
    try {
      const saved = localStorage.getItem('superexpress_wa_share_mode');
      if (saved === 'reuse_open_tab' || saved === 'desktop_app') return saved;
    } catch {
      // ignore
    }
    return 'ask';
  });
  const [waSharePrompt, setWaSharePrompt] = useState<{
    orderCode: string;
    text: string;
    url: string;
  } | null>(null);
  const [waToastActionUrl, setWaToastActionUrl] = useState<string | null>(null);

  // Manual map pin adjustment modal on existing rides (Central only)
  const [pinOrderModal, setPinOrderModal] = useState<Order | null>(null);
  const [pinPickupLat, setPinPickupLat] = useState<number>(-25.4372);
  const [pinPickupLng, setPinPickupLng] = useState<number>(-49.27);
  const [pinPickupNeighborhood, setPinPickupNeighborhood] = useState('');
  const [pinPickupCity, setPinPickupCity] = useState('Curitiba');
  const [pinDeliveryLat, setPinDeliveryLat] = useState<number>(-25.4422);
  const [pinDeliveryLng, setPinDeliveryLng] = useState<number>(-49.2845);
  const [pinDeliveryNeighborhood, setPinDeliveryNeighborhood] = useState('');
  const [pinDeliveryCity, setPinDeliveryCity] = useState('Curitiba');
  const [pinEditActive, setPinEditActive] = useState<'pickup' | 'delivery'>('delivery');
  const [pinMapFitKey, setPinMapFitKey] = useState('');
  const [savePickupOverridePin, setSavePickupOverridePin] = useState(false);
  const [saveDeliveryOverridePin, setSaveDeliveryOverridePin] = useState(true);
  const [recalcPinLoading, setRecalcPinLoading] = useState<'pickup' | 'delivery' | null>(null);
  const [savingOrderPin, setSavingOrderPin] = useState(false);

  // Confirm delete order modal (moves ride to Lixeira for 30 days)
  const [confirmDeleteOrder, setConfirmDeleteOrder] = useState<Order | null>(null);

  // Lixeira de corridas (soft-deleted rides kept for 30 days)
  const [trashOrders, setTrashOrders] = useState<Order[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashRetentionDays, setTrashRetentionDays] = useState(30);
  const [trashSearch, setTrashSearch] = useState('');
  const [restoringOrderId, setRestoringOrderId] = useState<number | null>(null);
  const [confirmPermanentDeleteOrder, setConfirmPermanentDeleteOrder] = useState<Order | null>(null);
  const [deletingPermanentId, setDeletingPermanentId] = useState<number | null>(null);

  // Confirm delete history entry modal (Central only)
  const [confirmDeleteHistory, setConfirmDeleteHistory] = useState<OrderHistoryEvent | null>(null);

  // Confirm delete user (client, courier, or pending registration) & block/unblock user (Central only)
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<UserProfile | null>(null);
  const [confirmBlockUser, setConfirmBlockUser] = useState<UserProfile | null>(null);
  const [processingUserAction, setProcessingUserAction] = useState(false);

  // Person detail modal (clickable names & phones)
  const [selectedPerson, setSelectedPerson] = useState<UserProfile | null>(null);

  // Approval modal (with Forma de pagamento + Vencimento + Zona/Preço for client, % split for courier)
  const [approvingUser, setApprovingUser] = useState<UserProfile | null>(null);
  const [approvePaymentMethod, setApprovePaymentMethod] = useState<PaymentMethod>('dinheiro');
  const [approveDueDate, setApproveDueDate] = useState<string>('');
  const [approveZoneId, setApproveZoneId] = useState<string>('');
  const [approvePixSlot, setApprovePixSlot] = useState<1 | 2 | 3>(1);
  const [approveCourierPercentStr, setApproveCourierPercentStr] = useState<string>('75');
  const [approveAdminPercentStr, setApproveAdminPercentStr] = useState<string>('25');
  const [approvingSaving, setApprovingSaving] = useState(false);

  // Search clients / couriers
  const [clientSearch, setClientSearch] = useState('');
  const [courierSearch, setCourierSearch] = useState('');
  const [manualExcludeCourierSearch, setManualExcludeCourierSearch] = useState('');

  // Courier Report filters
  const [reportCourierId, setReportCourierId] = useState<string>('all');
  const [reportStartDate, setReportStartDate] = useState<string>('');
  const [reportEndDate, setReportEndDate] = useState<string>('');

  // History filters (Event, Period, Payment Method, Search)
  const [historyFilter, setHistoryFilter] = useState<string>('all');
  const [historyPeriod, setHistoryPeriod] = useState<'all' | 'today' | 'week' | 'month' | 'custom'>('all');
  const [historyStartDate, setHistoryStartDate] = useState<string>('');
  const [historyEndDate, setHistoryEndDate] = useState<string>('');
  const [historyPaymentFilter, setHistoryPaymentFilter] = useState<'all' | PaymentMethod>('all');
  const [historySearch, setHistorySearch] = useState<string>('');

  // Finance monthly receivables filter
  const [financeSelectedMonth, setFinanceSelectedMonth] = useState<string>(() =>
    new Date().toISOString().slice(0, 7)
  );

  // Manual Order State
  const [manualRegNum, setManualRegNum] = useState('');
  const [manualClientName, setManualClientName] = useState('');
  const [manualClientPhone, setManualClientPhone] = useState('');
  const [manualPaymentMethod, setManualPaymentMethod] = useState<PaymentMethod>('dinheiro');
  const [manualCourierInstructions, setManualCourierInstructions] = useState('');
  const [manualLinkedClientId, setManualLinkedClientId] = useState<number | null>(null);
  const [manualPickup, setManualPickup] = useState<SelectedAddressValue | null>(null);
  const [manualDelivery, setManualDelivery] = useState<SelectedAddressValue | null>(null);
  const [manualPickupText, setManualPickupText] = useState('');
  const [manualDeliveryText, setManualDeliveryText] = useState('');
  const [manualPrice, setManualPrice] = useState('');
  const [manualPriceManualOverride, setManualPriceManualOverride] = useState(false);
  const [manualAvulsoZoneId, setManualAvulsoZoneId] = useState('');
  const [manualIsFull, setManualIsFull] = useState(false);
  const [manualHasReturn, setManualHasReturn] = useState(false);
  const [manualIsScheduled, setManualIsScheduled] = useState(false);
  const [manualScheduledFor, setManualScheduledFor] = useState('');
  const [manualNotes, setManualNotes] = useState('');
  const [manualExtraStops, setManualExtraStops] = useState<
    Array<Pick<OrderExtraStop, 'id' | 'type' | 'address' | 'neighborhood' | 'city' | 'note'>>
  >([]);
  const [creatingTrackOrderId, setCreatingTrackOrderId] = useState<number | null>(null);
  const [trackTokensByOrderId, setTrackTokensByOrderId] = useState<Record<number, string>>({});
  const [openWaMenuOrderId, setOpenWaMenuOrderId] = useState<number | null>(null);
  const [manualCourierId, setManualCourierId] = useState('');
  const [manualExcludedCourierIds, setManualExcludedCourierIds] = useState<number[]>([]);
  const [manualPreviewOpen, setManualPreviewOpen] = useState(false);
  const [manualActiveMapPin, setManualActiveMapPin] = useState<'pickup' | 'delivery'>('pickup');
  const [manualRouteDistance, setManualRouteDistance] = useState<{
    distanceKm: number;
    straightKm: number;
    source: 'osrm' | 'haversine' | 'same_point';
  } | null>(null);
  const [loadingManualDistance, setLoadingManualDistance] = useState(false);
  const [savingPickupPin, setSavingPickupPin] = useState(false);
  const [savedPickupPinMsg, setSavedPickupPinMsg] = useState('');
  const [quickCancellingOrderId, setQuickCancellingOrderId] = useState<number | null>(null);
  const [acceptingOrderId, setAcceptingOrderId] = useState<number | null>(null);
  const [manualFormError, setManualFormError] = useState('');
  const [creatingManual, setCreatingManual] = useState(false);
  const [confirmDuplicateManualModal, setConfirmDuplicateManualModal] = useState<{
    message: string;
    recordOnly: boolean;
  } | null>(null);
  const [manualQuote, setManualQuote] = useState<{
    zoneId?: number | null;
    zoneName?: string;
    missingClientZone?: boolean;
    baseAmount: number;
    returnAmount: number;
    fullAmount: number;
    totalAmount: number;
    distanceKm?: number;
    kmRate?: number;
    pricingRule?: string;
  } | null>(null);

  // Send Notice State
  const [noticeTargetType, setNoticeTargetType] = useState<
    'all' | 'all_clients' | 'all_couriers' | 'client' | 'courier'
  >('all');
  const [noticeTargetUserId, setNoticeTargetUserId] = useState('');
  const [noticeTitle, setNoticeTitle] = useState('Aviso da Central');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [sendingNotice, setSendingNotice] = useState(false);
  const [noticeConfirmation, setNoticeConfirmation] = useState<{
    recipientLabel: string;
    title: string;
    message: string;
    sentAt: string;
    open: boolean;
  } | null>(null);

  // Settings & Discrete Admin Password Change & Sound Settings & Daily Backups & WhatsApp Auto
  const [settingsSubTab, setSettingsSubTab] = useState<'general' | 'sound' | 'whatsapp' | 'security' | 'backups'>('general');
  const [waConfig, setWaConfig] = useState<WhatsAppAutoConfig>({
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
  });
  const [waOutbox, setWaOutbox] = useState<WhatsAppOutboxItem[]>([]);
  const [loadingWaConfig, setLoadingWaConfig] = useState(false);
  const [savingWaConfig, setSavingWaConfig] = useState(false);
  const [testingWa, setTestingWa] = useState(false);
  const [waTestPhone, setWaTestPhone] = useState('');
  const [waLiveBannerQueue, setWaLiveBannerQueue] = useState<WhatsAppOutboxItem[]>([]);
  const [courierWaConfig, setCourierWaConfig] = useState<CourierWhatsAppConfig>({
    enabled: true,
    sender_phone: '(41) 99735-2699',
    send_text: true,
    send_audio: true,
  });
  const [courierWaStatus, setCourierWaStatus] = useState<CourierWhatsAppStatus | null>(null);
  const [courierWaOutbox, setCourierWaOutbox] = useState<CourierWhatsAppDispatchLog[]>([]);
  const [connectingCourierWa, setConnectingCourierWa] = useState(false);
  const [savingCourierWaConfig, setSavingCourierWaConfig] = useState(false);
  const [testingCourierWa, setTestingCourierWa] = useState(false);
  const [courierWaTestPhone, setCourierWaTestPhone] = useState('(41) 99735-2699');
  const [dismissedCourierWaPrompt, setDismissedCourierWaPrompt] = useState(false);
  const [dismissedDelayedBanner, setDismissedDelayedBanner] = useState(false);
  const alertedDelayedIdsRef = useRef<Map<number, number>>(new Map());
  const [companyName, setCompanyName] = useState(settings.company_name);
  const [companyPhone, setCompanyPhone] = useState(settings.company_phone);
  const [pixKey1, setPixKey1] = useState(settings.pix_key_1);
  const [pixKey2, setPixKey2] = useState(settings.pix_key_2);
  const [pixKey3, setPixKey3] = useState(settings.pix_key_3 || '');
  const [pixKey3Label, setPixKey3Label] = useState(settings.pix_key_3_label || 'Chave PIX 3');
  const [fullExtraPercent, setFullExtraPercent] = useState(String(settings.full_extra_percent));
  const [defaultCancelFee, setDefaultCancelFee] = useState(String(settings.default_cancel_fee));
  const [savingSettings, setSavingSettings] = useState(false);
  const [uploadingRingtone, setUploadingRingtone] = useState(false);
  const [, setRingtoneTick] = useState(0);

  useEffect(() => {
    setPixKey1(settings.pix_key_1);
    setPixKey2(settings.pix_key_2);
    setPixKey3(settings.pix_key_3 || '');
    setPixKey3Label(settings.pix_key_3_label || 'Chave PIX 3');
  }, [settings.pix_key_1, settings.pix_key_2, settings.pix_key_3, settings.pix_key_3_label]);

  useEffect(() => {
    return subscribeRingtoneChanges(() => setRingtoneTick((t) => t + 1));
  }, []);

  const [backupsList, setBackupsList] = useState<
    Array<{ filename: string; size_bytes: number; created_at: string }>
  >([]);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [runningBackup, setRunningBackup] = useState(false);

  const [currentAdminPass, setCurrentAdminPass] = useState('');
  const [newAdminPass, setNewAdminPass] = useState('');
  const [confirmAdminPass, setConfirmAdminPass] = useState('');

  const [toast, setToast] = useState('');
  const [errToast, setErrToast] = useState('');
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [overdueModalOpen, setOverdueModalOpen] = useState(false);
  const [dismissedMondayKey, setDismissedMondayKey] = useState<string>(() => {
    try {
      return localStorage.getItem('motoboy_monday_closing_dismissed') || '';
    } catch {
      return '';
    }
  });

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [refreshingUsers, setRefreshingUsers] = useState(false);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const refreshUsersFromDb = async () => {
    setRefreshingUsers(true);
    try {
      await onRefresh();
    } catch (err: any) {
      notifyErr(err?.message || 'Erro ao consultar cadastros no servidor.');
    } finally {
      setRefreshingUsers(false);
    }
  };

  useEffect(() => {
    const intervalMs = section === 'home' && homeTab === 'live_map' ? 2000 : 30000;
    const timer = setInterval(() => setNowTick(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [section, homeTab]);

  useEffect(() => {
    if (section === 'home') {
      onRefresh().catch(() => {});
    } else if (
      section === 'pending_approvals' ||
      section === 'clients' ||
      section === 'couriers'
    ) {
      if (onRefreshUsers) {
        onRefreshUsers().catch(() => {});
      } else {
        onRefresh().catch(() => {});
      }
    } else if (section === 'trash') {
      fetchTrashOrders(false).catch(() => {});
    }
  }, [section, onRefresh, onRefreshUsers]);

  useEffect(() => {
    fetchTrashOrders(true).catch(() => {});
  }, []);

  useEffect(() => {
    if (section === 'settings' && settingsSubTab === 'backups') {
      setLoadingBackups(true);
      apiFetch<{ backups: Array<{ filename: string; size_bytes: number; created_at: string }> }>(
        '/api/admin/backups'
      )
        .then((res) => setBackupsList(res.backups || []))
        .catch(() => {})
        .finally(() => setLoadingBackups(false));
    }
  }, [section, settingsSubTab]);

  useEffect(() => {
    apiFetch<{
      status: CourierWhatsAppStatus;
      config: CourierWhatsAppConfig;
      outbox: CourierWhatsAppDispatchLog[];
    }>('/api/admin/whatsapp-courier/status')
      .then((res) => {
        if (res.status) setCourierWaStatus(res.status);
        if (res.config) setCourierWaConfig(res.config);
        if (Array.isArray(res.outbox)) setCourierWaOutbox(res.outbox);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (section === 'settings' && settingsSubTab === 'whatsapp') {
      setLoadingWaConfig(true);
      Promise.all([
        apiFetch<{ config: WhatsAppAutoConfig; outbox: WhatsAppOutboxItem[] }>(
          '/api/admin/whatsapp-config'
        )
          .then((res) => {
            if (res.config) setWaConfig(res.config);
            if (Array.isArray(res.outbox)) setWaOutbox(res.outbox);
          })
          .catch(() => {}),
        apiFetch<{
          status: CourierWhatsAppStatus;
          config: CourierWhatsAppConfig;
          outbox: CourierWhatsAppDispatchLog[];
        }>('/api/admin/whatsapp-courier/status')
          .then((res) => {
            if (res.status) setCourierWaStatus(res.status);
            if (res.config) setCourierWaConfig(res.config);
            if (Array.isArray(res.outbox)) setCourierWaOutbox(res.outbox);
          })
          .catch(() => {}),
      ]).finally(() => setLoadingWaConfig(false));
    }
  }, [section, settingsSubTab]);

  useEffect(() => {
    if (liveCourierWaStatus) {
      setCourierWaStatus(liveCourierWaStatus);
    }
  }, [liveCourierWaStatus]);

  useEffect(() => {
    if (!latestCourierWaDispatch) return;
    setCourierWaOutbox((prev) => {
      if (prev.some((x) => x.id === latestCourierWaDispatch.id)) return prev;
      return [latestCourierWaDispatch, ...prev].slice(0, 50);
    });
  }, [latestCourierWaDispatch]);

  useEffect(() => {
    if (!latestWhatsAppItem) return;
    setWaOutbox((prev) => {
      if (prev.some((x) => x.id === latestWhatsAppItem.id)) return prev;
      return [latestWhatsAppItem, ...prev].slice(0, 60);
    });
    if (!latestWhatsAppItem.sent_via_webhook && latestWhatsAppItem.wa_url) {
      setWaLiveBannerQueue((prev) => {
        if (prev.some((x) => x.id === latestWhatsAppItem.id)) return prev;
        return [latestWhatsAppItem, ...prev].slice(0, 4);
      });
    }
  }, [latestWhatsAppItem]);

  function notify(msg: string, opts?: { waActionUrl?: string | null; durationMs?: number }) {
    setErrToast('');
    setToast(msg);
    setWaToastActionUrl(opts?.waActionUrl ?? null);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast('');
      setWaToastActionUrl(null);
    }, opts?.durationMs ?? 4000);
  }

  function notifyErr(msg: string) {
    setToast('');
    setWaToastActionUrl(null);
    setErrToast(msg);
  }

  const nowMs = nowTick;
  const toLocalDateKey = (isoOrMs: string | number) => {
    const d = new Date(isoOrMs);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  };
  const todayDateKey = toLocalDateKey(nowMs);
  const currentLocalDate = new Date(nowMs);
  const isMondayClosingReminder =
    currentLocalDate.getDay() === 1 &&
    currentLocalDate.getHours() >= 12 &&
    dismissedMondayKey !== todayDateKey;

  const clients = useMemo(() => users.filter((u) => u.role === 'client'), [users]);
  const couriers = useMemo(() => users.filter((u) => u.role === 'courier'), [users]);
  const approvedClients = useMemo(
    () => clients.filter((c) => c.approval_status === 'approved'),
    [clients]
  );
  const approvedCouriers = useMemo(
    () => couriers.filter((c) => c.approval_status === 'approved'),
    [couriers]
  );
  const overdueClients = useMemo(
    () => approvedClients.filter((c) => Boolean(c.is_overdue)),
    [approvedClients]
  );
  const pendingUsers = useMemo(
    () => users.filter((u) => u.approval_status === 'pending'),
    [users]
  );
  const pendingClients = useMemo(
    () => pendingUsers.filter((u) => u.role === 'client'),
    [pendingUsers]
  );
  const pendingCouriers = useMemo(
    () => pendingUsers.filter((u) => u.role === 'courier'),
    [pendingUsers]
  );

  const waitingOrders = useMemo(
    () => orders.filter((o) => o.status === 'waiting'),
    [orders]
  );
  const inProgressOrders = useMemo(
    () =>
      orders.filter(
        (o) => o.status === 'accepted' || o.status === 'collected' || o.status === 'in_transit'
      ),
    [orders]
  );
  const finishedOrders = useMemo(
    () => orders.filter((o) => o.status === 'delivered' || o.status === 'cancelled'),
    [orders]
  );
  const overdue20Orders = useMemo(
    () =>
      waitingOrders.filter((o) => nowMs - new Date(o.created_at).getTime() >= 20 * 60 * 1000),
    [waitingOrders, nowMs]
  );
  const pixAwaitingOrders = useMemo(
    () => orders.filter((o) => o.pix_payment_status === 'awaiting_confirmation'),
    [orders]
  );

  const todayActiveOrders = useMemo(
    () =>
      orders.filter(
        (o) => o.status !== 'cancelled' && toLocalDateKey(o.created_at) === todayDateKey
      ),
    [orders, todayDateKey]
  );
  const todayTotalAmount = useMemo(
    () => todayActiveOrders.reduce((acc, o) => acc + Number(o.total_amount || 0), 0),
    [todayActiveOrders]
  );
  const todayCourierPayable = useMemo(
    () =>
      todayActiveOrders
        .filter((o) => o.status !== 'waiting' && o.courier_id != null)
        .reduce((acc, o) => acc + Number(o.courier_amount || 0), 0),
    [todayActiveOrders]
  );
  const totalCourierPayable = useMemo(
    () =>
      orders
        .filter((o) => o.status !== 'cancelled' && o.status !== 'waiting' && o.courier_id != null)
        .reduce((acc, o) => acc + Number(o.courier_amount || 0), 0),
    [orders]
  );

  const courierLocationUpdatedMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const c of couriers) {
      if (c.location_updated_at) {
        const ms = new Date(c.location_updated_at).getTime();
        if (!Number.isNaN(ms) && ms > 0) map.set(c.id, ms);
      }
    }
    return map;
  }, [couriers]);

  const getOrderIdleMinutes = (o: Order): number => {
    if (!['waiting', 'accepted', 'collected', 'in_transit'].includes(o.status)) return 0;
    if (o.is_scheduled === 1 && o.schedule_opened !== 1) return 0;
    let refMs = new Date(
      o.status === 'waiting'
        ? o.created_at
        : o.started_at || o.collected_at || o.accepted_at || o.updated_at || o.created_at
    ).getTime();
    if (Number.isNaN(refMs)) refMs = 0;
    if (o.status !== 'waiting') {
      const updMs = o.updated_at ? new Date(o.updated_at).getTime() : 0;
      if (!Number.isNaN(updMs) && updMs > refMs) refMs = updMs;
      const ordLocMs = o.courier_location_updated_at
        ? new Date(o.courier_location_updated_at).getTime()
        : 0;
      if (!Number.isNaN(ordLocMs) && ordLocMs > refMs) refMs = ordLocMs;
      const userLocMs = o.courier_id ? courierLocationUpdatedMap.get(o.courier_id) || 0 : 0;
      if (userLocMs > refMs) refMs = userLocMs;
    }
    if (refMs <= 0) return 0;
    return Math.max(0, Math.floor((nowMs - refMs) / 60000));
  };

  const stalledOrders = useMemo(
    () => orders.filter((o) => getOrderIdleMinutes(o) >= 20),
    [orders, nowMs, courierLocationUpdatedMap]
  );

  const delayedOrders = useMemo(
    () =>
      orders.filter((o) => {
        if (!['waiting', 'accepted', 'collected', 'in_transit'].includes(o.status)) return false;
        if (o.is_scheduled === 1 && o.schedule_opened !== 1 && o.scheduled_for) {
          const schedMs = new Date(o.scheduled_for).getTime();
          return !Number.isNaN(schedMs) && nowMs - schedMs >= 20 * 60 * 1000;
        }
        return getOrderIdleMinutes(o) >= 20;
      }),
    [orders, nowMs, courierLocationUpdatedMap]
  );

  useEffect(() => {
    if (delayedOrders.length === 0) {
      setDismissedDelayedBanner(false);
      return;
    }
    let hasNewDelayed = false;
    for (const o of delayedOrders) {
      const lastAt = alertedDelayedIdsRef.current.get(o.id) || 0;
      if (!lastAt || nowMs - lastAt >= 20 * 60 * 1000) {
        alertedDelayedIdsRef.current.set(o.id, nowMs);
        hasNewDelayed = true;
      }
    }
    if (hasNewDelayed) {
      setDismissedDelayedBanner(false);
      playNoticeChime();
      notify(`⏰ Atenção: ${delayedOrders.length} corrida(s) sem atualização há 20+ min precisa(m) de verificação!`);
    }
  }, [delayedOrders]);

  useEffect(() => {
    if (!latestDelayedEvent?.order) return;
    const matchedOrder =
      orders.find((o) => o.id === latestDelayedEvent.order.id) || latestDelayedEvent.order;
    if (latestDelayedEvent.delay_minutes < 20 || getOrderIdleMinutes(matchedOrder) < 20) {
      return;
    }
    setDismissedDelayedBanner(false);
    const nowEv = Date.now();
    const lastAt = alertedDelayedIdsRef.current.get(latestDelayedEvent.order.id) || 0;
    if (!lastAt || nowEv - lastAt >= 20 * 60 * 1000) {
      alertedDelayedIdsRef.current.set(latestDelayedEvent.order.id, nowEv);
      playNoticeChime();
      notify(
        `⏰ Corrida ${latestDelayedEvent.order.order_code} atrasada (${latestDelayedEvent.delay_minutes} min) — ${latestDelayedEvent.reason}`
      );
    }
  }, [latestDelayedEvent]);

  const activeCourierIdsSet = useMemo(
    () =>
      new Set(
        orders
          .filter(
            (o) =>
              o.courier_id != null &&
              (o.status === 'accepted' || o.status === 'collected' || o.status === 'in_transit')
          )
          .map((o) => o.courier_id as number)
      ),
    [orders]
  );

  const lowBatteryCouriers = useMemo(
    () =>
      approvedCouriers.filter(
        (c) =>
          c.battery_level != null &&
          c.battery_level <= 20 &&
          (c.is_online === 1 || activeCourierIdsSet.has(c.id))
      ),
    [approvedCouriers, activeCourierIdsSet]
  );

  const clientStatsMap = useMemo(() => {
    const map = new Map<number, { count: number; total: number }>();
    for (const o of orders) {
      if (!o.client_id) continue;
      const prev = map.get(o.client_id) || { count: 0, total: 0 };
      const val =
        o.status === 'cancelled'
          ? Number(o.cancel_fee || 0)
          : Number(o.total_amount || 0);
      map.set(o.client_id, {
        count: prev.count + 1,
        total: prev.total + val,
      });
    }
    return map;
  }, [orders]);

  const buildWhatsAppOrderText = (o: Order): string => {
    const pickupFull = `${o.pickup_address}${
      o.pickup_neighborhood ? ` — ${o.pickup_neighborhood}` : ''
    }${o.pickup_city ? `, ${o.pickup_city}` : ''}`;
    const deliveryFull = `${o.delivery_address}${
      o.delivery_neighborhood ? ` — ${o.delivery_neighborhood}` : ''
    }${o.delivery_city ? `, ${o.delivery_city}` : ''}`;
    const lines = [
      `*Corrida ${o.order_code}*`,
      `• *Cliente:* ${o.client_name}`,
      `• *Coleta:* ${pickupFull}`,
      `• *Entrega:* ${deliveryFull}`,
      `• *Valor:* ${formatCurrency(o.total_amount)}`,
    ];
    if (o.courier_name && o.courier_name !== 'Central (WhatsApp / Externo)') {
      lines.push(`• *Motoboy:* ${o.courier_name}`);
    }
    return lines.join('\n');
  };

  const buildWhatsAppOrderUrl = (o: Order): string => {
    return `https://wa.me/?text=${encodeURIComponent(buildWhatsAppOrderText(o))}`;
  };

  const filteredClients = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    if (!q) return approvedClients;
    return approvedClients.filter(
      (c) =>
        c.full_name.toLowerCase().includes(q) ||
        c.address.toLowerCase().includes(q) ||
        c.neighborhood.toLowerCase().includes(q) ||
        c.registration_number.toLowerCase().includes(q)
    );
  }, [approvedClients, clientSearch]);

  const filteredCouriers = useMemo(() => {
    const q = courierSearch.trim().toLowerCase();
    if (!q) return approvedCouriers;
    return approvedCouriers.filter(
      (c) =>
        c.full_name.toLowerCase().includes(q) ||
        c.plate.toLowerCase().includes(q) ||
        c.registration_number.toLowerCase().includes(q)
    );
  }, [approvedCouriers, courierSearch]);

  function populateManualFromClient(c: UserProfile) {
    setManualFormError('');
    setManualLinkedClientId(c.id);
    setManualAvulsoZoneId('');
    setManualPriceManualOverride(false);
    setManualRegNum(c.registration_number);
    setManualClientName(c.full_name);
    setManualClientPhone(c.phone || '');
    setManualPaymentMethod(c.payment_method || 'dinheiro');
    if (c.address) {
      setManualPickupText(c.address);
      setManualPickup({
        address: c.address,
        neighborhood: c.neighborhood || '',
        city: c.city || 'Curitiba',
        cep: '',
        lat: c.lat ?? -25.4372,
        lng: c.lng ?? -49.27,
        confirmed: true,
      });
    } else {
      setManualPickupText('');
      setManualPickup(null);
    }
  }

  useEffect(() => {
    const typedDelivery = manualDeliveryText.trim();
    const hasDeliveryTarget = Boolean(manualDelivery) || typedDelivery.length >= 4;
    if (section !== 'manual_order' || !hasDeliveryTarget) {
      setManualQuote(null);
      if (!manualPriceManualOverride && !hasDeliveryTarget) {
        setManualPrice('');
      }
      return;
    }
    const linkedClient = manualLinkedClientId
      ? approvedClients.find((c) => c.id === manualLinkedClientId) || null
      : null;
    const effectiveZoneId = linkedClient
      ? (linkedClient.assigned_zone_id ?? (manualAvulsoZoneId ? Number(manualAvulsoZoneId) : null))
      : manualAvulsoZoneId
      ? Number(manualAvulsoZoneId)
      : null;

    let active = true;
    const runQuote = () => {
      apiFetch<{
        zoneId?: number | null;
        zoneName?: string;
        missingClientZone?: boolean;
        baseAmount: number;
        returnAmount: number;
        fullAmount: number;
        totalAmount: number;
        distanceKm?: number;
        kmRate?: number;
        pricingRule?: string;
      }>('/api/orders/quote', {
        method: 'POST',
        body: JSON.stringify({
          client_id: linkedClient?.id ?? null,
          client_reg_number:
            !linkedClient && manualRegNum.trim() ? manualRegNum.trim().toUpperCase() : undefined,
          zone_id: effectiveZoneId,
          pickup_address: manualPickup?.address || manualPickupText || linkedClient?.address || '',
          pickup_neighborhood: manualPickup?.neighborhood || linkedClient?.neighborhood || '',
          pickup_city: manualPickup?.city || linkedClient?.city || 'Curitiba',
          pickup_cep: manualPickup?.cep || '',
          pickup_lat: manualPickup?.lat ?? linkedClient?.lat ?? null,
          pickup_lng: manualPickup?.lng ?? linkedClient?.lng ?? null,
          delivery_address: manualDelivery?.address || typedDelivery,
          delivery_neighborhood: manualDelivery?.neighborhood || '',
          delivery_city: manualDelivery?.city || 'Curitiba',
          delivery_cep: manualDelivery?.cep || '',
          delivery_lat: manualDelivery?.lat ?? null,
          delivery_lng: manualDelivery?.lng ?? null,
          has_return: manualHasReturn,
          is_full: manualIsFull,
        }),
      })
        .then((q) => {
          if (!active) return;
          setManualQuote(q);
          if (
            !manualPriceManualOverride &&
            (!linkedClient || Boolean(linkedClient.assigned_zone_id) || Boolean(manualAvulsoZoneId) || Boolean(q.zoneId))
          ) {
            setManualPrice(q.totalAmount.toFixed(2).replace('.', ','));
          }
        })
        .catch(() => {
          if (active) setManualQuote(null);
        });
    };

    const timer = manualDelivery ? null : window.setTimeout(runQuote, 450);
    if (manualDelivery) {
      runQuote();
    }
    return () => {
      active = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    section,
    manualLinkedClientId,
    manualRegNum,
    manualAvulsoZoneId,
    manualPriceManualOverride,
    manualPickup?.address,
    manualPickup?.neighborhood,
    manualPickup?.city,
    manualPickup?.cep,
    manualPickup?.lat,
    manualPickup?.lng,
    manualPickupText,
    manualDelivery?.address,
    manualDelivery?.neighborhood,
    manualDelivery?.city,
    manualDelivery?.cep,
    manualDelivery?.lat,
    manualDelivery?.lng,
    manualDeliveryText,
    manualHasReturn,
    manualIsFull,
    approvedClients,
  ]);

  useEffect(() => {
    if (!manualPickup || !manualDelivery) {
      setManualRouteDistance(null);
      setLoadingManualDistance(false);
      return;
    }
    const pLat = manualPickup.lat;
    const pLng = manualPickup.lng;
    const dLat = manualDelivery.lat;
    const dLng = manualDelivery.lng;
    if (
      !Number.isFinite(pLat) ||
      !Number.isFinite(pLng) ||
      !Number.isFinite(dLat) ||
      !Number.isFinite(dLng)
    ) {
      setManualRouteDistance(null);
      return;
    }
    let active = true;
    setLoadingManualDistance(true);
    const timer = window.setTimeout(() => {
      const qs = new URLSearchParams({
        pickup_lat: String(pLat),
        pickup_lng: String(pLng),
        delivery_lat: String(dLat),
        delivery_lng: String(dLng),
      });
      apiFetch<{ distanceKm: number; straightKm: number; source: 'osrm' | 'haversine' | 'same_point' }>(
        `/api/route-distance?${qs.toString()}`
      )
        .then((res) => {
          if (active) setManualRouteDistance(res);
        })
        .catch(() => {
          if (active) {
            const straightKm = Number(haversineKm(pLat, pLng, dLat, dLng).toFixed(2));
            setManualRouteDistance({ distanceKm: straightKm, straightKm, source: 'haversine' });
          }
        })
        .finally(() => {
          if (active) setLoadingManualDistance(false);
        });
    }, 320);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [manualPickup?.lat, manualPickup?.lng, manualDelivery?.lat, manualDelivery?.lng]);

  // Lookup client by Registration Number in Manual Order form
  async function handleLookupRegNumber(reg: string) {
    setManualFormError('');
    setManualRegNum(reg.toUpperCase());
    const cleaned = reg.trim().toUpperCase();
    if (cleaned.length < 4) {
      setManualLinkedClientId(null);
      return;
    }
    const localMatch = approvedClients.find(
      (c) => c.registration_number.toUpperCase() === cleaned
    );
    if (localMatch) {
      populateManualFromClient(localMatch);
      return;
    }
    try {
      const res = await apiFetch<{ user: UserProfile }>(
        `/api/users/lookup/${encodeURIComponent(cleaned)}`
      );
      populateManualFromClient(res.user);
    } catch {
      setManualLinkedClientId(null);
    }
  }

  const parsedManualTotal = (() => {
    const cleaned = manualPrice.replace(/[^\d.,]/g, '').trim();
    if (!cleaned) return 0;
    const normalized =
      cleaned.includes(',') && cleaned.includes('.')
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(',', '.');
    const num = parseFloat(normalized);
    return Number.isFinite(num) ? num : 0;
  })();
  const selectedManualCourier = useMemo(
    () =>
      manualCourierId
        ? approvedCouriers.find((c) => String(c.id) === manualCourierId) || null
        : null,
    [approvedCouriers, manualCourierId]
  );
  const manualCourierPercentPreview = selectedManualCourier
    ? Number(selectedManualCourier.courier_percent ?? 75)
    : 75;
  const manualHousePercentPreview = Number((100 - manualCourierPercentPreview).toFixed(2));
  const manualCourierShare = Number(
    ((parsedManualTotal * manualCourierPercentPreview) / 100).toFixed(2)
  );
  const manualHouseShare = Number((parsedManualTotal - manualCourierShare).toFixed(2));

  async function submitManualOrder(confirmDuplicate = false, recordOnly = false) {
    setManualFormError('');
    const failManual = (msg: string) => {
      setManualFormError(msg);
      notifyErr(msg);
    };

    const clientNameClean = manualClientName.trim();
    const regNumClean = manualRegNum.trim();
    if (!clientNameClean && !regNumClean) {
      failManual('Preencha o campo "Nome do Cliente" (ou informe o Número do Cliente / selecione na lista).');
      return;
    }

    if (parsedManualTotal <= 0) {
      failManual('Preencha o campo "Valor da Corrida (R$)" com um valor maior que zero.');
      return;
    }

    const resolvedPickup: SelectedAddressValue | null =
      manualPickup ||
      (manualPickupText.trim().length >= 3
        ? {
            address: manualPickupText.trim(),
            neighborhood: '',
            city: 'Curitiba',
            cep: '',
            lat: -25.4372,
            lng: -49.27,
            confirmed: true,
          }
        : null);

    if (!resolvedPickup) {
      failManual(
        'Preencha o "Endereço de Coleta" (digite pelo menos 3 caracteres, selecione na lista ou marque no mapa).'
      );
      return;
    }

    const resolvedDelivery: SelectedAddressValue | null =
      manualDelivery ||
      (manualDeliveryText.trim().length >= 3
        ? {
            address: manualDeliveryText.trim(),
            neighborhood: '',
            city: 'Curitiba',
            cep: '',
            lat: -25.4422,
            lng: -49.2845,
            confirmed: true,
          }
        : null);

    if (!resolvedDelivery) {
      failManual(
        'Preencha o "Endereço de Entrega" (digite pelo menos 3 caracteres, selecione na lista ou marque no mapa).'
      );
      return;
    }

    if (!recordOnly && manualIsScheduled) {
      if (!manualScheduledFor) {
        failManual('Informe a data e hora para agendar a corrida.');
        return;
      }
      const dt = new Date(manualScheduledFor);
      if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now()) {
        failManual('Não é permitido agendar corrida em horário anterior ao momento atual.');
        return;
      }
    }

    setCreatingManual(true);
    try {
      const res = await apiFetch<{ order: Order }>('/api/orders/manual', {
        method: 'POST',
        body: JSON.stringify({
          client_reg_number: regNumClean,
          client_id: manualLinkedClientId,
          zone_id: manualAvulsoZoneId ? Number(manualAvulsoZoneId) : null,
          use_client_table: Boolean((manualLinkedClientId || manualAvulsoZoneId) && !manualPriceManualOverride),
          client_name: clientNameClean,
          client_phone: manualClientPhone.trim(),
          payment_method: manualPaymentMethod,
          courier_instructions: manualCourierInstructions.trim(),
          courier_id: manualCourierId ? Number(manualCourierId) : null,
          excluded_courier_ids: manualCourierId ? [] : manualExcludedCourierIds,
          record_only: recordOnly,
          pickup_address: resolvedPickup.address,
          pickup_neighborhood: resolvedPickup.neighborhood,
          pickup_city: resolvedPickup.city,
          pickup_cep: resolvedPickup.cep,
          pickup_lat: resolvedPickup.lat,
          pickup_lng: resolvedPickup.lng,
          delivery_address: resolvedDelivery.address,
          delivery_neighborhood: resolvedDelivery.neighborhood,
          delivery_city: resolvedDelivery.city,
          delivery_cep: resolvedDelivery.cep,
          delivery_lat: resolvedDelivery.lat,
          delivery_lng: resolvedDelivery.lng,
          total_amount: parsedManualTotal,
          is_full: manualIsFull,
          has_return: manualHasReturn,
          is_scheduled: recordOnly ? false : manualIsScheduled,
          scheduled_for:
            !recordOnly && manualIsScheduled ? new Date(manualScheduledFor).toISOString() : null,
          notes: manualNotes,
          extra_stops: manualExtraStops
            .map((s) => ({
              id: s.id,
              type: s.type,
              address: s.address.trim(),
              neighborhood: (s.neighborhood || '').trim(),
              city: (s.city || 'Curitiba').trim(),
              note: (s.note || '').trim(),
            }))
            .filter((s) => s.address.length > 0),
          confirm_duplicate: confirmDuplicate,
        }),
      });
      setConfirmDuplicateManualModal(null);
      setManualFormError('');
      notify(
        recordOnly
          ? `Corrida ${res.order.order_code} salva e guardada no sistema (controle sem envio aos motoboys)!`
          : manualIsScheduled
          ? `Corrida agendada ${res.order.order_code} registrada!`
          : `Corrida manual ${res.order.order_code} criada e enviada aos motoboys!`
      );
      setManualRegNum('');
      setManualClientName('');
      setManualClientPhone('');
      setManualPaymentMethod('dinheiro');
      setManualCourierInstructions('');
      setManualCourierId('');
      setManualExcludedCourierIds([]);
      setManualPreviewOpen(false);
      setManualLinkedClientId(null);
      setManualAvulsoZoneId('');
      setManualPriceManualOverride(false);
      setManualPickup(null);
      setManualDelivery(null);
      setManualPickupText('');
      setManualDeliveryText('');
      setManualPrice('');
      setManualIsFull(false);
      setManualHasReturn(false);
      setManualIsScheduled(false);
      setManualScheduledFor('');
      setManualNotes('');
      setManualExtraStops([]);
      await onRefresh();
      setSection('orders');
      setOrdersTab(recordOnly ? 'finished' : 'pending');
    } catch (err: any) {
      if (err?.data?.code === 'DUPLICATE_ORDER_WARNING' && !confirmDuplicate) {
        setConfirmDuplicateManualModal({
          message:
            err.message ||
            'Já existe uma corrida cadastrada para este cliente neste mesmo dia e horário. Deseja criar mesmo assim?',
          recordOnly,
        });
      } else {
        failManual(err?.message || 'Erro ao criar corrida manual.');
      }
    } finally {
      setCreatingManual(false);
    }
  }

  function toggleManualExcludedCourier(courierId: number) {
    setManualExcludedCourierIds((prev) =>
      prev.includes(courierId) ? prev.filter((id) => id !== courierId) : [...prev, courierId]
    );
  }

  function openManualOrderPreview() {
    setManualFormError('');
    if (!manualClientName.trim()) {
      setManualFormError('Informe o "Nome do Cliente" antes de pré-visualizar.');
      return;
    }
    if (!parsedManualTotal || parsedManualTotal <= 0) {
      setManualFormError('Informe um "Valor Total" maior que zero antes de pré-visualizar.');
      return;
    }
    const pickupOk = Boolean(manualPickup?.address || manualPickupText.trim().length >= 3);
    if (!pickupOk) {
      setManualFormError('Preencha o "Endereço de Coleta" antes de pré-visualizar.');
      return;
    }
    const deliveryOk = Boolean(manualDelivery?.address || manualDeliveryText.trim().length >= 3);
    if (!deliveryOk) {
      setManualFormError('Preencha o "Endereço de Entrega" antes de pré-visualizar.');
      return;
    }
    if (manualIsScheduled) {
      if (!manualScheduledFor) {
        setManualFormError('Informe a data e hora para agendar a corrida.');
        return;
      }
      const dt = new Date(manualScheduledFor);
      if (Number.isNaN(dt.getTime()) || dt.getTime() <= Date.now()) {
        setManualFormError('Não é permitido agendar corrida em horário anterior ao momento atual.');
        return;
      }
    }
    setManualPreviewOpen(true);
  }

  async function handleCreateManualOrder(e: FormEvent) {
    e.preventDefault();
    await submitManualOrder(false, false);
  }

  function openApprovalModal(u: UserProfile) {
    setApprovingUser(u);
    setApprovePaymentMethod(u.payment_method || 'dinheiro');
    setApproveDueDate(u.payment_due_date ? u.payment_due_date.slice(0, 10) : '');
    setApproveZoneId(u.assigned_zone_id ? String(u.assigned_zone_id) : '');
    setApprovePixSlot(u.assigned_pix_slot || 1);
    setApproveCourierPercentStr(String(u.courier_percent ?? 75));
    setApproveAdminPercentStr(String(u.admin_percent ?? 25));
  }

  async function confirmApprovalModal(e: FormEvent) {
    e.preventDefault();
    if (!approvingUser) return;

    if (approvingUser.role === 'client' && !approveZoneId) {
      notifyErr('Selecione a Tabela de Preço deste cliente antes de aprovar.');
      return;
    }

    if (
      approvingUser.role === 'client' &&
      isPeriodicPaymentMethod(approvePaymentMethod) &&
      !approveDueDate.trim()
    ) {
      notifyErr('Informe a data de vencimento do primeiro pagamento.');
      return;
    }

    let courierSplitPayload: { courier_percent?: number; admin_percent?: number } = {};
    if (approvingUser.role === 'courier') {
      const cPct = parseFloat(approveCourierPercentStr.replace(',', '.'));
      const aPct = parseFloat(approveAdminPercentStr.replace(',', '.'));
      if (Number.isNaN(cPct) || cPct < 0 || cPct > 100 || Number.isNaN(aPct) || aPct < 0 || aPct > 100) {
        notifyErr('Informe porcentagens válidas entre 0% e 100%.');
        return;
      }
      const normalizedC = Number(cPct.toFixed(2));
      const normalizedA = Number((100 - normalizedC).toFixed(2));
      courierSplitPayload = {
        courier_percent: normalizedC,
        admin_percent: normalizedA,
      };
    }

    setApprovingSaving(true);
    try {
      await apiFetch(`/api/users/${approvingUser.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          approval_status: 'approved',
          ...(approvingUser.role === 'client'
            ? {
                payment_method: approvePaymentMethod,
                payment_due_date: isPeriodicPaymentMethod(approvePaymentMethod)
                  ? approveDueDate.trim()
                  : null,
                assigned_zone_id: approveZoneId ? Number(approveZoneId) : null,
                assigned_pix_slot: approvePixSlot,
              }
            : courierSplitPayload),
        }),
      });
      notify(
        `${approvingUser.role === 'client' ? 'Cliente' : 'Motoboy'} ${approvingUser.full_name} aprovado e ativo!`
      );
      setApprovingUser(null);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao aprovar cadastro.');
    } finally {
      setApprovingSaving(false);
    }
  }

  async function handleApproval(userId: number, status: 'approved' | 'rejected') {
    try {
      await apiFetch(`/api/users/${userId}`, {
        method: 'PUT',
        body: JSON.stringify({ approval_status: status }),
      });
      notify(
        status === 'approved'
          ? 'Cadastro aprovado!'
          : 'Cadastro recusado (será limpo em 30 minutos).'
      );
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao atualizar cadastro.');
    }
  }

  async function handleReactivateAlert(orderId: number) {
    try {
      await apiFetch(`/api/orders/${orderId}/reactivate`, { method: 'POST' });
      notify('Aviso reativado! Todos os motoboys online foram notificados novamente.');
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao reativar aviso.');
    }
  }

  async function handleAssignCourier(orderId: number, courierId: number) {
    try {
      await apiFetch(`/api/orders/${orderId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ courier_id: courierId }),
      });
      setAssignModalOrder(null);
      notify('Motoboy designado manualmente com sucesso!');
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao designar motoboy.');
    }
  }

  async function handleConfirmCancelOrder(e: FormEvent) {
    e.preventDefault();
    if (!cancelOrderModal) return;
    try {
      await apiFetch(`/api/orders/${cancelOrderModal.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelOrderReason.trim() }),
      });
      setCancelOrderModal(null);
      setCancelOrderReason('');
      notify('Corrida cancelada e alertas encerrados imediatamente.');
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao cancelar corrida.');
    }
  }

  async function handleQuickCancelOrder(order: Order) {
    if (quickCancellingOrderId === order.id) return;
    setQuickCancellingOrderId(order.id);
    try {
      await apiFetch(`/api/orders/${order.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: '' }),
      });
      notify(`Corrida ${order.order_code} cancelada rapidamente — todos os alertas foram parados!`);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao cancelar corrida.');
    } finally {
      setQuickCancellingOrderId(null);
    }
  }

  async function handleAdminAcceptOrder(order: Order) {
    if (acceptingOrderId === order.id) return;
    setAcceptingOrderId(order.id);
    try {
      await apiFetch(`/api/orders/${order.id}/admin-accept`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      notify(
        `Corrida ${order.order_code} aceita pela Central! Agora você já pode enviar no WhatsApp.`
      );
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao aceitar corrida pela Central.');
    } finally {
      setAcceptingOrderId(null);
    }
  }

  function openEditOrderModal(o: Order) {
    setEditOrderModal(o);
    setEditOrderAmount(String(Number(o.total_amount || 0).toFixed(2)));
    setEditOrderCourierAmount(String(Number(o.courier_amount || 0).toFixed(2)));
    setEditOrderCourierManual(false);
    setEditOrderReason('');
    setEditOrderInstructions(o.courier_instructions || '');
  }

  function handleEditOrderAmountChange(raw: string) {
    setEditOrderAmount(raw);
    if (!editOrderModal || editOrderCourierManual) return;
    const parsed = parseFloat(raw.replace(',', '.'));
    if (!Number.isNaN(parsed) && parsed >= 0) {
      const pct = Number(editOrderModal.courier_percent ?? 75);
      const calcCourier = Number(((parsed * pct) / 100).toFixed(2));
      setEditOrderCourierAmount(calcCourier.toFixed(2));
    }
  }

  async function handleSaveOrderEdit(e: FormEvent) {
    e.preventDefault();
    if (!editOrderModal) return;
    const parsedVal = parseFloat(editOrderAmount.replace(',', '.'));
    if (Number.isNaN(parsedVal) || parsedVal < 0) {
      notifyErr('Informe um valor total válido (maior ou igual a zero).');
      return;
    }
    const parsedCourier = parseFloat(editOrderCourierAmount.replace(',', '.'));
    if (editOrderCourierManual && (Number.isNaN(parsedCourier) || parsedCourier < 0 || parsedCourier > parsedVal)) {
      notifyErr('O valor do motoboy deve estar entre R$ 0,00 e o valor total da corrida.');
      return;
    }
    setSavingOrderEdit(true);
    try {
      await apiFetch(`/api/orders/${editOrderModal.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          courier_instructions: editOrderInstructions.trim(),
          total_amount: Number(parsedVal.toFixed(2)),
          ...(editOrderCourierManual ? { courier_amount: Number(parsedCourier.toFixed(2)) } : {}),
          ...(editOrderReason.trim() ? { price_edit_reason: editOrderReason.trim() } : {}),
        }),
      });
      setEditOrderModal(null);
      notify('Valor e dados da corrida atualizados para cliente, motoboy e Central!');
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao atualizar corrida.');
    } finally {
      setSavingOrderEdit(false);
    }
  }

  async function handleMarkOrderPaid(orderId: number) {
    try {
      await apiFetch(`/api/orders/${orderId}/mark-paid`, { method: 'POST' });
      notify('Corrida marcada como Paga e valor travado!');
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao marcar corrida como paga.');
    }
  }

  function extractImageFileFromClipboardEvent(e: ClipboardEvent): File | null {
    const items = e.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.type && item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            return new File([blob], 'comprovante.png', { type: blob.type || 'image/png' });
          }
        }
      }
    }
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      for (let i = 0; i < files.length; i += 1) {
        if (files[i].type.startsWith('image/')) return files[i];
      }
    }
    return null;
  }

  async function readClipboardImageFile(): Promise<File | null> {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') return null;
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          return new File([blob], 'comprovante.png', { type: imgType });
        }
      }
    } catch {
      // Clipboard permission not granted; caller informs user to press Ctrl+V
    }
    return null;
  }

  async function setOrderProofPhotoFromFile(orderId: number, file: File) {
    if (!file.type.startsWith('image/')) {
      notifyErr('Selecione ou cole uma imagem válida (JPG, PNG ou WebP).');
      return;
    }
    try {
      const compressed = await compressImageFile(file, 1024, 0.72);
      setProofDraftByOrderId((prev) => ({
        ...prev,
        [orderId]: { ...prev[orderId], delivery_photo_data: compressed },
      }));
    } catch (err: any) {
      notifyErr(err?.message || 'Erro ao processar foto da entrega.');
    }
  }

  async function handlePasteClipboardButtonForOrder(orderId: number) {
    const file = await readClipboardImageFile();
    if (file) {
      await setOrderProofPhotoFromFile(orderId, file);
      notify('Foto colada da área de transferência!');
    } else {
      notifyErr(
        'Nenhuma imagem detectada automaticamente. Clique/toque na caixa de colagem e use Ctrl+V (ou segure e toque em Colar).'
      );
    }
  }

  async function handleSaveOrderProof(o: Order) {
    if (savingProofOrderId === o.id) return;
    const draft = proofDraftByOrderId[o.id];
    const nextReceiver =
      draft?.receiver_name !== undefined ? draft.receiver_name : o.receiver_name || '';
    const nextPhoto =
      draft?.delivery_photo_data !== undefined
        ? draft.delivery_photo_data
        : o.delivery_photo_data || null;

    setSavingProofOrderId(o.id);
    try {
      await apiFetch(`/api/orders/${o.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          receiver_name: nextReceiver.trim(),
          delivery_photo_data: nextPhoto,
        }),
      });
      setProofDraftByOrderId((prev) => {
        const copy = { ...prev };
        delete copy[o.id];
        return copy;
      });
      notify(`Comprovante da corrida ${o.order_code} salvo!`);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err?.message || 'Erro ao salvar comprovante da entrega.');
    } finally {
      setSavingProofOrderId(null);
    }
  }

  async function handleSaveOrderCourierName(o: Order) {
    if (savingCourierOrderId === o.id) return;
    const rawDraft = courierDraftByOrderId[o.id];
    const currentClean =
      o.courier_name && o.courier_name !== 'Central (WhatsApp / Externo)' ? o.courier_name : '';
    const nextName = (rawDraft !== undefined ? rawDraft : currentClean).trim();

    setSavingCourierOrderId(o.id);
    try {
      await apiFetch(`/api/orders/${o.id}`, {
        method: 'PUT',
        body: JSON.stringify({ courier_name: nextName }),
      });
      setCourierDraftByOrderId((prev) => {
        const copy = { ...prev };
        delete copy[o.id];
        return copy;
      });
      notify(
        nextName
          ? `Motoboy "${nextName}" salvo na corrida ${o.order_code}!`
          : `Motoboy designado limpo na corrida ${o.order_code}.`
      );
      await onRefresh();
    } catch (err: any) {
      notifyErr(err?.message || 'Erro ao salvar nome do motoboy.');
    } finally {
      setSavingCourierOrderId(null);
    }
  }

  function openWhatsAppSingleWindow(url: string) {
    if (waShareMode === 'desktop_app') {
      const m = url.match(/^https:\/\/wa\.me\/(\d*)?\?text=(.+)$/);
      if (m) {
        const phone = m[1] || '';
        const textPart = m[2] || '';
        window.location.href = `whatsapp://send?${phone ? `phone=${phone}&` : ''}text=${textPart}`;
        return;
      }
    }
    try {
      if (waWindowRef.current && !waWindowRef.current.closed) {
        waWindowRef.current.location.href = url;
        waWindowRef.current.focus();
        return;
      }
    } catch {
      // Cross-origin COOP severed reference
    }
    const win = window.open(url, 'superexpress_whatsapp');
    if (win) {
      waWindowRef.current = win;
      try {
        sessionStorage.setItem('superexpress_wa_tab_opened', '1');
      } catch {
        // ignore
      }
      try {
        win.focus();
      } catch {
        // ignore
      }
    }
  }

  async function handleShareOrderWhatsApp(o: Order) {
    const text = buildWhatsAppOrderText(o);
    const url = buildWhatsAppOrderUrl(o);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      }
    } catch {
      // ignore clipboard permission fallback
    }

    // 1) If we hold a live window handle that wasn't closed or detached, reuse it directly
    try {
      if (waWindowRef.current && !waWindowRef.current.closed) {
        waWindowRef.current.location.href = url;
        waWindowRef.current.focus();
        notify(`Corrida ${o.order_code} enviada para a janela do WhatsApp já aberta!`);
        return;
      }
    } catch {
      // detached by COOP
    }

    // 2) Mobile / Native opens WhatsApp app directly without duplicate browser tabs
    const isMobileDevice =
      isNativeApp() || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    if (isMobileDevice) {
      openWhatsAppSingleWindow(url);
      return;
    }

    // 3) Desktop app mode
    if (waShareMode === 'desktop_app') {
      window.location.href = `whatsapp://send?text=${encodeURIComponent(text)}`;
      notify(`Corrida ${o.order_code} copiada e enviada ao WhatsApp Desktop!`);
      return;
    }

    // 4) Reuse already-open WhatsApp Web tab (copy only, no duplicate tab)
    let sessionOpened = false;
    try {
      sessionOpened = sessionStorage.getItem('superexpress_wa_tab_opened') === '1';
    } catch {
      sessionOpened = false;
    }
    if (waShareMode === 'reuse_open_tab' || sessionOpened) {
      notify(
        `Mensagem da corrida ${o.order_code} copiada! Cole (Ctrl+V) na aba do WhatsApp Web que já está aberta.`,
        { waActionUrl: url, durationMs: 7000 }
      );
      return;
    }

    // 5) First time in desktop session: let operator confirm if WhatsApp Web is already open
    setWaSharePrompt({ orderCode: o.order_code, text, url });
  }

  async function setDeliverPhotoFromFile(file: File) {
    if (!file.type.startsWith('image/')) {
      notifyErr('Selecione ou cole uma imagem válida (JPG, PNG ou WebP).');
      return;
    }
    try {
      const compressed = await compressImageFile(file, 1024, 0.72);
      setDeliverPhotoData(compressed);
    } catch (err: any) {
      notifyErr(err?.message || 'Erro ao processar foto da entrega.');
    }
  }

  function openDeliverOrderModal(o: Order) {
    const draft = proofDraftByOrderId[o.id];
    setDeliverOrderModal(o);
    setDeliverCourierId(o.courier_id ? String(o.courier_id) : '');
    setDeliverReceiverName(
      draft?.receiver_name !== undefined ? draft.receiver_name : o.receiver_name || ''
    );
    setDeliverPhotoData(
      (draft?.delivery_photo_data !== undefined
        ? draft.delivery_photo_data
        : o.delivery_photo_data) || ''
    );
    setDeliverNote('');
  }

  async function handleConfirmAdminDeliver(e: FormEvent) {
    e.preventDefault();
    if (!deliverOrderModal || deliveringOrder) return;
    setDeliveringOrder(true);
    try {
      await apiFetch(`/api/orders/${deliverOrderModal.id}/admin-deliver`, {
        method: 'POST',
        body: JSON.stringify({
          courier_id: deliverCourierId ? Number(deliverCourierId) : null,
          receiver_name: deliverReceiverName.trim(),
          delivery_photo_data: deliverPhotoData || null,
          note: deliverNote.trim(),
        }),
      });
      const doneId = deliverOrderModal.id;
      const code = deliverOrderModal.order_code;
      setDeliverOrderModal(null);
      setDeliverPhotoData('');
      setProofDraftByOrderId((prev) => {
        const copy = { ...prev };
        delete copy[doneId];
        return copy;
      });
      notify(`Corrida ${code} marcada como Entregue e finalizada!`);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao dar baixa na corrida.');
    } finally {
      setDeliveringOrder(false);
    }
  }

  function openPinOrderModal(o: Order, focusPin: 'pickup' | 'delivery' = 'delivery') {
    setPinOrderModal(o);
    setPinPickupLat(o.pickup_lat ?? -25.4372);
    setPinPickupLng(o.pickup_lng ?? -49.27);
    setPinPickupNeighborhood(o.pickup_neighborhood || '');
    setPinPickupCity(o.pickup_city || 'Curitiba');
    setPinDeliveryLat(o.delivery_lat ?? -25.4422);
    setPinDeliveryLng(o.delivery_lng ?? -49.2845);
    setPinDeliveryNeighborhood(o.delivery_neighborhood || '');
    setPinDeliveryCity(o.delivery_city || 'Curitiba');
    setPinEditActive(focusPin);
    setPinMapFitKey(`pin-modal-${o.id}-${Date.now()}`);
    setSavePickupOverridePin(false);
    setSaveDeliveryOverridePin(true);
  }

  async function handleRecalcPinFromAddress(which: 'pickup' | 'delivery') {
    if (!pinOrderModal || recalcPinLoading) return;
    setRecalcPinLoading(which);
    try {
      const address = which === 'pickup' ? pinOrderModal.pickup_address : pinOrderModal.delivery_address;
      const neighborhood = which === 'pickup' ? pinPickupNeighborhood : pinDeliveryNeighborhood;
      const city = which === 'pickup' ? pinPickupCity : pinDeliveryCity;
      const cep = which === 'pickup' ? pinOrderModal.pickup_cep : pinOrderModal.delivery_cep;
      const qs = new URLSearchParams({
        q: [address, neighborhood, city].filter(Boolean).join(', '),
      });
      if (neighborhood.trim()) qs.set('neighborhood', neighborhood.trim());
      if (city.trim()) qs.set('city', city.trim());
      if (cep) qs.set('cep', cep);
      const res = await apiFetch<{ results: GeocodeSuggestion[] }>(`/api/geocode?${qs.toString()}`);
      const best = res.results?.[0];
      if (!best || !Number.isFinite(best.lat) || !Number.isFinite(best.lng)) {
        notifyErr('Não foi possível localizar coordenadas automáticas. Arraste o alfinete no mapa manualmente.');
        return;
      }
      if (which === 'pickup') {
        setPinPickupLat(best.lat);
        setPinPickupLng(best.lng);
        if (!pinPickupNeighborhood.trim() && best.neighborhood) setPinPickupNeighborhood(best.neighborhood);
        setPinEditActive('pickup');
      } else {
        setPinDeliveryLat(best.lat);
        setPinDeliveryLng(best.lng);
        if (!pinDeliveryNeighborhood.trim() && best.neighborhood) setPinDeliveryNeighborhood(best.neighborhood);
        setPinEditActive('delivery');
      }
      setPinMapFitKey(`pin-recalc-${pinOrderModal.id}-${Date.now()}`);
      notify(`Ponto de ${which === 'pickup' ? 'Coleta' : 'Entrega'} recalculado — confira no mapa antes de salvar.`);
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao buscar localização do endereço.');
    } finally {
      setRecalcPinLoading(null);
    }
  }

  async function handleSaveOrderPin(e: FormEvent) {
    e.preventDefault();
    if (!pinOrderModal || savingOrderPin) return;
    setSavingOrderPin(true);
    try {
      await apiFetch(`/api/orders/${pinOrderModal.id}/coordinates`, {
        method: 'PUT',
        body: JSON.stringify({
          pickup_lat: pinPickupLat,
          pickup_lng: pinPickupLng,
          pickup_neighborhood: pinPickupNeighborhood.trim(),
          pickup_city: pinPickupCity.trim() || 'Curitiba',
          delivery_lat: pinDeliveryLat,
          delivery_lng: pinDeliveryLng,
          delivery_neighborhood: pinDeliveryNeighborhood.trim(),
          delivery_city: pinDeliveryCity.trim() || 'Curitiba',
          save_pickup_override: savePickupOverridePin,
          save_delivery_override: saveDeliveryOverridePin,
        }),
      });
      const code = pinOrderModal.order_code;
      setPinOrderModal(null);
      notify(`Alfinetes da corrida ${code} atualizados no mapa e no Waze/Google Maps do motoboy!`);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao salvar coordenadas da corrida.');
    } finally {
      setSavingOrderPin(false);
    }
  }

  function handleCopyOrderData(o: Order) {
    const text = [
      `Corrida: ${o.order_code}`,
      `Origem: ${o.pickup_address} — ${o.pickup_neighborhood}, ${o.pickup_city}`,
      `Destino: ${o.delivery_address} — ${o.delivery_neighborhood}, ${o.delivery_city}`,
      `Valor: ${formatCurrency(o.total_amount)}`,
      `Motoboy: ${o.courier_name || 'Aguardando'}`,
    ].join('\n');
    navigator.clipboard?.writeText(text);
    setCopiedOrderId(o.id);
    setTimeout(() => setCopiedOrderId((prev) => (prev === o.id ? null : prev)), 2500);
  }

  async function ensureOrderTrackingToken(o: Order): Promise<string | null> {
    const existing = trackTokensByOrderId[o.id] || o.tracking_token;
    if (existing) return existing;
    setCreatingTrackOrderId(o.id);
    try {
      const res = await apiFetch<{ token: string; order_code: string }>(
        `/api/orders/${o.id}/tracking-link`,
        { method: 'POST' }
      );
      if (res.token) {
        setTrackTokensByOrderId((prev) => ({ ...prev, [o.id]: res.token }));
        return res.token;
      }
      return null;
    } catch (err: any) {
      notifyErr(err.message || 'Não foi possível gerar link de rastreamento.');
      return null;
    } finally {
      setCreatingTrackOrderId(null);
    }
  }

  async function handleCopyTrackingLink(o: Order) {
    const token = await ensureOrderTrackingToken(o);
    if (!token) return;
    const url = `${window.location.origin}/?track=${encodeURIComponent(token)}`;
    try {
      await navigator.clipboard?.writeText(url);
      notify(`Link de rastreamento da corrida ${o.order_code} copiado!`);
    } catch {
      notify(`Link gerado: ${url}`);
    }
  }

  function buildOrderWhatsAppHref(o: Order, kind: 'status' | 'pix' | 'delivered'): string {
    const clientPhoneRaw =
      o.client_phone ||
      users.find((u) => u.id === o.client_id)?.phone ||
      '';
    const digits = clientPhoneRaw.replace(/\D/g, '');
    const waPhone = digits.length >= 10 ? (digits.startsWith('55') ? digits : `55${digits}`) : '';
    const token = trackTokensByOrderId[o.id] || o.tracking_token;
    const trackUrl = token ? `${window.location.origin}/?track=${encodeURIComponent(token)}` : '';
    const statusLabelMap: Record<string, string> = {
      waiting: 'aguardando motoboy',
      accepted: 'motoboy a caminho da retirada',
      collected: 'pedido coletado',
      in_transit: 'em rota de entrega',
      in_route: 'em rota de entrega',
      delivered: 'entregue',
      cancelled: 'cancelada',
    };
    const statusTxt = statusLabelMap[o.status] || o.status;

    let msg = '';
    if (kind === 'pix') {
      const pixKey =
        o.pix_key_used || settings.pix_key_1 || settings.pix_key_2 || settings.pix_key_3 || '';
      const pixLabel =
        o.pix_key_used && settings.pix_key_3 && o.pix_key_used === settings.pix_key_3
          ? settings.pix_key_3_label || 'Chave PIX 3'
          : o.pix_key_used && o.pix_key_used === settings.pix_key_2
          ? settings.pix_key_2_label
          : settings.pix_key_1_label || '';
      msg = [
        `Olá ${o.client_name || ''}!`,
        `Resumo da corrida *${o.order_code}* (${settings.company_name}):`,
        `• Valor: *${formatCurrency(o.total_amount)}*`,
        pixKey ? `• Chave PIX: ${pixKey}` : '',
        pixLabel ? `• Identificação: ${pixLabel}` : '',
        trackUrl ? `\nAcompanhe ao vivo: ${trackUrl}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    } else if (kind === 'delivered') {
      msg = [
        `Olá ${o.client_name || ''}!`,
        `Sua corrida *${o.order_code}* foi *ENTREGUE* com sucesso!`,
        o.receiver_name ? `• Recebido por: ${o.receiver_name}` : '',
        o.delivered_at ? `• Horário: ${formatDateTime(o.delivered_at)}` : '',
        `• Destino: ${o.delivery_address} (${o.delivery_neighborhood || o.delivery_city})`,
        `Obrigado por escolher a ${settings.company_name}!`,
      ]
        .filter(Boolean)
        .join('\n');
    } else {
      msg = [
        `Olá ${o.client_name || ''}!`,
        `Atualização da corrida *${o.order_code}* (${settings.company_name}):`,
        `• Status: *${statusTxt}*`,
        o.courier_name ? `• Motoboy: ${o.courier_name}` : '',
        `• Origem: ${o.pickup_neighborhood || o.pickup_address}`,
        `• Destino: ${o.delivery_neighborhood || o.delivery_address}`,
        trackUrl ? `\n📍 Acompanhe ao vivo no mapa:\n${trackUrl}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }

    const encoded = encodeURIComponent(msg);
    return waPhone ? `https://wa.me/${waPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  }

  async function handleSaveWaConfig(e: FormEvent) {
    e.preventDefault();
    setSavingWaConfig(true);
    try {
      const res = await apiFetch<{ config: WhatsAppAutoConfig }>('/api/admin/whatsapp-config', {
        method: 'PUT',
        body: JSON.stringify(waConfig),
      });
      if (res.config) setWaConfig(res.config);
      notify('Configurações de WhatsApp Automático salvas com sucesso!');
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao salvar configuração de WhatsApp.');
    } finally {
      setSavingWaConfig(false);
    }
  }

  async function handleTestWaConfig() {
    setTestingWa(true);
    try {
      const targetPhone = waTestPhone.trim() || settings.company_phone || '';
      const res = await apiFetch<{
        ok: boolean;
        sent_via_webhook: boolean;
        webhook_error?: string;
        wa_url: string;
        message: string;
      }>('/api/admin/whatsapp-test', {
        method: 'POST',
        body: JSON.stringify({
          phone: targetPhone,
        }),
      });
      const testItem: WhatsAppOutboxItem = {
        id: `test_${Date.now()}`,
        order_id: 0,
        order_code: 'TESTE',
        stage: 'created',
        client_name: 'Teste Central',
        phone: targetPhone,
        message: res.message,
        tracking_url: '',
        wa_url: res.wa_url,
        sent_via_webhook: res.sent_via_webhook,
        webhook_error: res.webhook_error,
        created_at: new Date().toISOString(),
      };
      setWaOutbox((prev) => [testItem, ...prev].slice(0, 60));
      if (res.sent_via_webhook) {
        notify('Mensagem de teste disparada via Webhook com sucesso!');
      } else if (res.webhook_error) {
        notifyErr(`Webhook falhou (${res.webhook_error}), mas o link manual foi gerado na fila.`);
        if (res.wa_url) setWaLiveBannerQueue((prev) => [testItem, ...prev].slice(0, 4));
      } else if (res.wa_url) {
        notify('Teste gerado na fila! Clique em "Enviar" ou "Abrir WhatsApp" para visualizar.');
        setWaLiveBannerQueue((prev) => [testItem, ...prev].slice(0, 4));
      }
    } catch (err: any) {
      notifyErr(err.message || 'Falha ao testar envio WhatsApp.');
    } finally {
      setTestingWa(false);
    }
  }

  async function handleSaveCourierWaConfig(e: FormEvent) {
    e.preventDefault();
    setSavingCourierWaConfig(true);
    try {
      const res = await apiFetch<{
        config: CourierWhatsAppConfig;
        status: CourierWhatsAppStatus;
      }>('/api/admin/whatsapp-courier/config', {
        method: 'PUT',
        body: JSON.stringify(courierWaConfig),
      });
      if (res.config) setCourierWaConfig(res.config);
      if (res.status) setCourierWaStatus(res.status);
      notify('Configuração de disparo WhatsApp para motoboys salva!');
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao salvar configuração de disparo para motoboys.');
    } finally {
      setSavingCourierWaConfig(false);
    }
  }

  async function handleConnectCourierWa(mode: 'qr' | 'pairing') {
    setConnectingCourierWa(true);
    try {
      const res = await apiFetch<{ status: CourierWhatsAppStatus }>(
        '/api/admin/whatsapp-courier/connect',
        {
          method: 'POST',
          body: JSON.stringify({
            mode,
            phone: courierWaConfig.sender_phone || '(41) 99735-2699',
          }),
        }
      );
      if (res.status) setCourierWaStatus(res.status);
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao iniciar conexão WhatsApp.');
    } finally {
      setConnectingCourierWa(false);
    }
  }

  async function handleDisconnectCourierWa() {
    setConnectingCourierWa(true);
    try {
      const res = await apiFetch<{ status: CourierWhatsAppStatus }>(
        '/api/admin/whatsapp-courier/disconnect',
        { method: 'POST' }
      );
      if (res.status) setCourierWaStatus(res.status);
      notify('WhatsApp da Central desconectado.');
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao desconectar WhatsApp.');
    } finally {
      setConnectingCourierWa(false);
    }
  }

  async function handleTestCourierWa(isSiren = false) {
    setTestingCourierWa(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        textSent: boolean;
        audioSent: boolean;
        error?: string;
        log?: CourierWhatsAppDispatchLog;
      }>('/api/admin/whatsapp-courier/test', {
        method: 'POST',
        body: JSON.stringify({
          phone: courierWaTestPhone || courierWaConfig.sender_phone || '(41) 99735-2699',
          isSiren,
        }),
      });
      if (res.log) {
        setCourierWaOutbox((prev) => [res.log!, ...prev].slice(0, 50));
      }
      if (res.ok) {
        notify(
          `Teste enviado pelo WhatsApp (${res.textSent ? 'Texto OK' : ''}${
            res.textSent && res.audioSent ? ' + ' : ''
          }${res.audioSent ? 'Áudio OK' : ''})!`
        );
      } else {
        notifyErr(res.error || 'Conecte o WhatsApp (41) 99735-2699 antes de testar.');
      }
    } catch (err: any) {
      notifyErr(err.message || 'Falha ao enviar teste pelo WhatsApp.');
    } finally {
      setTestingCourierWa(false);
    }
  }

  async function handleRunBackupNow() {
    setRunningBackup(true);
    try {
      const res = await apiFetch<{
        filename: string;
        backups: Array<{ filename: string; size_bytes: number; created_at: string }>;
      }>('/api/admin/backups/run', { method: 'POST' });
      setBackupsList(res.backups || []);
      notify(`Backup diário gerado: ${res.filename}`);
    } catch (err: any) {
      notifyErr(err.message || 'Falha ao gerar backup.');
    } finally {
      setRunningBackup(false);
    }
  }

  async function handleDownloadBackup(filename: string) {
    try {
      const token = getStoredToken();
      const headers: Record<string, string> = {};
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
        headers['X-Session-Token'] = token;
      }
      const res = await fetch(resolveApiUrl(`/api/admin/backups/${encodeURIComponent(filename)}`), {
        headers,
        credentials: isNativeApp() ? 'omit' : 'include',
      });
      if (!res.ok) throw new Error('Falha ao baixar backup.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao baixar arquivo de backup.');
    }
  }

  async function handleToggleReturn(orderId: number) {
    try {
      const res = await apiFetch<{ order: Order }>(`/api/orders/${orderId}/toggle-return`, {
        method: 'POST',
      });
      notify(
        res.order.has_return === 1
          ? `Corrida ${res.order.order_code} marcada com retorno!`
          : `Retorno removido da corrida ${res.order.order_code}.`
      );
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao atualizar retorno.');
    }
  }

  async function fetchTrashOrders(silent = false) {
    if (!silent) setTrashLoading(true);
    try {
      const res = await apiFetch<{ orders: Order[]; retention_days?: number }>('/api/orders/trash');
      setTrashOrders(res.orders || []);
      if (res.retention_days && Number.isFinite(res.retention_days)) {
        setTrashRetentionDays(Number(res.retention_days));
      }
    } catch (err: any) {
      if (!silent) notifyErr(err.message || 'Erro ao carregar a Lixeira.');
    } finally {
      if (!silent) setTrashLoading(false);
    }
  }

  async function handleDeleteOrder(orderId: number) {
    try {
      await apiFetch(`/api/orders/${orderId}`, { method: 'DELETE' });
      setConfirmDeleteOrder(null);
      notify('Corrida movida para a Lixeira! Você pode restaurá-la em até 30 dias.');
      await Promise.all([onRefresh(), fetchTrashOrders(true)]);
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao excluir corrida.');
    }
  }

  async function handleRestoreOrder(order: Order) {
    setRestoringOrderId(order.id);
    try {
      const res = await apiFetch<{ order: Order }>(`/api/orders/${order.id}/restore`, {
        method: 'POST',
      });
      setTrashOrders((prev) => prev.filter((item) => item.id !== order.id));
      notify(`Corrida ${res.order?.order_code || order.order_code} restaurada com sucesso!`);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao restaurar corrida.');
    } finally {
      setRestoringOrderId(null);
    }
  }

  async function handlePermanentDeleteOrder(order: Order) {
    setDeletingPermanentId(order.id);
    try {
      await apiFetch(`/api/orders/${order.id}/permanent`, { method: 'DELETE' });
      setTrashOrders((prev) => prev.filter((item) => item.id !== order.id));
      setConfirmPermanentDeleteOrder(null);
      notify(`Corrida ${order.order_code} apagada definitivamente da Lixeira.`);
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao apagar corrida definitivamente.');
    } finally {
      setDeletingPermanentId(null);
    }
  }

  async function handleDeleteHistoryEntry(historyId: number) {
    try {
      await apiFetch(`/api/history/${historyId}`, { method: 'DELETE' });
      setConfirmDeleteHistory(null);
      notify('Registro removido do histórico.');
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao excluir registro do histórico.');
    }
  }

  async function handleDeleteUser(target: UserProfile) {
    setProcessingUserAction(true);
    try {
      await apiFetch(`/api/users/${target.id}`, { method: 'DELETE' });
      setConfirmDeleteUser(null);
      if (selectedPerson?.id === target.id) setSelectedPerson(null);
      notify(`${target.full_name} excluído da lista e registrado no Histórico Geral.`);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao excluir cadastro.');
    } finally {
      setProcessingUserAction(false);
    }
  }

  async function handleToggleBlockUser(target: UserProfile) {
    setProcessingUserAction(true);
    try {
      const nextBlocked = target.is_blocked !== 1;
      await apiFetch(`/api/users/${target.id}/block`, {
        method: 'POST',
        body: JSON.stringify({ blocked: nextBlocked }),
      });
      setConfirmBlockUser(null);
      notify(
        nextBlocked
          ? `${target.role === 'courier' ? 'Motoboy' : 'Cliente'} ${target.full_name} bloqueado com sucesso.`
          : `${target.role === 'courier' ? 'Motoboy' : 'Cliente'} ${target.full_name} desbloqueado!`
      );
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao alterar bloqueio.');
    } finally {
      setProcessingUserAction(false);
    }
  }

  async function handlePixDecision(orderId: number, action: 'confirm' | 'reject') {
    try {
      await apiFetch(`/api/orders/${orderId}/pix-confirm`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      notify(
        action === 'confirm'
          ? 'Pagamento PIX confirmado! Corrida marcada como PAGA.'
          : 'Pagamento marcado como NÃO RECEBIDO.'
      );
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao atualizar PIX.');
    }
  }

  function formatNoticeRecipient(
    targetType: string,
    targetUserId: number | null | undefined
  ): string {
    if (targetType === 'all') {
      const total = approvedClients.length + approvedCouriers.length;
      return `Todo mundo ao mesmo tempo (${total} usuário${total === 1 ? '' : 's'})`;
    }
    if (targetType === 'all_clients') {
      return `Todos os clientes (${approvedClients.length})`;
    }
    if (targetType === 'all_couriers') {
      return `Todos os motoboys (${approvedCouriers.length})`;
    }
    if (targetType === 'client' || targetType === 'courier') {
      const rolePrefix = targetType === 'client' ? 'Cliente' : 'Motoboy';
      const found = users.find((u) => u.id === Number(targetUserId));
      if (found) {
        return `${rolePrefix}: ${found.full_name} (${found.registration_number})`;
      }
      return targetUserId ? `${rolePrefix} #${targetUserId}` : rolePrefix;
    }
    return targetType;
  }

  async function handleSendNotice(e: FormEvent) {
    e.preventDefault();
    const trimmedMessage = noticeMsg.trim();
    if (!trimmedMessage) return;
    const trimmedTitle = noticeTitle.trim() || 'Aviso da Central';
    const targetId =
      noticeTargetType === 'client' || noticeTargetType === 'courier'
        ? Number(noticeTargetUserId)
        : null;
    const recipientLabel = formatNoticeRecipient(noticeTargetType, targetId);

    setSendingNotice(true);
    try {
      await apiFetch('/api/notices', {
        method: 'POST',
        body: JSON.stringify({
          title: trimmedTitle,
          message: trimmedMessage,
          target_type: noticeTargetType,
          target_user_id: targetId,
        }),
      });
      const sentAt = new Date().toISOString();
      setNoticeMsg('');
      setNoticeConfirmation({
        recipientLabel,
        title: trimmedTitle,
        message: trimmedMessage,
        sentAt,
        open: true,
      });
      notify(`Aviso entregue com sucesso para: ${recipientLabel}`);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao enviar aviso.');
    } finally {
      setSendingNotice(false);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          company_name: companyName,
          company_phone: companyPhone,
          pix_key_1: pixKey1,
          pix_key_2: pixKey2,
          pix_key_3: pixKey3,
          pix_key_3_label: pixKey3Label.trim() || 'Chave PIX 3',
          full_extra_percent: parseFloat(fullExtraPercent) || 30,
          default_cancel_fee: parseFloat(defaultCancelFee) || 16,
          ringtone_id: MAIN_RINGTONE_ID,
        }),
      });
      notify('Configurações salvas!');
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao salvar configurações.');
    } finally {
      setSavingSettings(false);
    }
  }

  async function processAppRingtoneFile(file: File) {
    setUploadingRingtone(true);
    try {
      const { name, dataUrl, blob } = await validateAndReadAudioFile(file);
      const res = await apiFetch<{ settings: AppSettings }>('/api/settings/custom-ringtone', {
        method: 'PUT',
        body: JSON.stringify({ name, dataUrl }),
      });
      await clearPersonalCustomRingtone();
      await setAppCustomRingtoneCache(
        res.settings?.custom_ringtone_name || name,
        res.settings?.custom_ringtone_updated_at || new Date().toISOString(),
        blob
      );
      notify(`Som "${name}" salvo no aplicativo! Agora toca esse som e fala "Super Express".`);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Não foi possível enviar o arquivo de som.');
    } finally {
      setUploadingRingtone(false);
    }
  }

  async function handleResetAppRingtone() {
    setUploadingRingtone(true);
    try {
      await apiFetch('/api/settings/custom-ringtone', { method: 'DELETE' });
      await clearPersonalCustomRingtone();
      notify(`Som padrão restaurado (${MAIN_RINGTONE_NAME} + "Super Express").`);
      await onRefresh();
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao restaurar som padrão.');
    } finally {
      setUploadingRingtone(false);
    }
  }

  async function handleChangeAdminPassword(e: FormEvent) {
    e.preventDefault();
    if (newAdminPass !== confirmAdminPass) {
      notifyErr('As novas senhas não coincidem.');
      return;
    }
    try {
      await apiFetch('/api/admin/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentAdminPass,
          new_password: newAdminPass,
        }),
      });
      setCurrentAdminPass('');
      setNewAdminPass('');
      setConfirmAdminPass('');
      notify('Senha de acesso da Central alterada com sucesso.');
    } catch (err: any) {
      notifyErr(err.message || 'Erro ao trocar senha.');
    }
  }

  const activeCourierIds = useMemo(() => {
    const set = new Set<number>();
    for (const o of orders) {
      if (
        o.courier_id &&
        (o.status === 'accepted' || o.status === 'collected' || o.status === 'in_transit')
      ) {
        set.add(o.courier_id);
      }
    }
    return set;
  }, [orders]);

  // Online approved couriers sorted by proximity to assignModalOrder pickup (and filtered by quick search)
  const sortedOnlineCouriersForModal = useMemo(() => {
    if (!assignModalOrder) return [];
    const pLat = assignModalOrder.pickup_lat ?? -25.4372;
    const pLng = assignModalOrder.pickup_lng ?? -49.27;
    const q = assignCourierSearch.trim().toLowerCase();
    return approvedCouriers
      .filter((c) => c.is_online === 1)
      .filter(
        (c) =>
          !q ||
          c.full_name.toLowerCase().includes(q) ||
          c.plate.toLowerCase().includes(q) ||
          c.registration_number.toLowerCase().includes(q)
      )
      .map((c) => ({
        courier: c,
        distKm: haversineKm(pLat, pLng, c.lat ?? -25.4372, c.lng ?? -49.27),
      }))
      .sort((a, b) => a.distKm - b.distKm);
  }, [assignModalOrder, approvedCouriers, assignCourierSearch]);

  const displayedOrders = useMemo(() => {
    let base: Order[];
    if (ordersTab === 'finished') {
      base = finishedOrders;
    } else if (ordersSubFilter === 'waiting') {
      base = waitingOrders;
    } else if (ordersSubFilter === 'in_progress') {
      base = inProgressOrders;
    } else if (ordersSubFilter === 'overdue') {
      base = overdue20Orders;
    } else {
      base = [...waitingOrders, ...inProgressOrders];
    }

    const q = orderFilterSearch.trim().toLowerCase();
    const delayedIdSet = new Set(delayedOrders.map((d) => d.id));

    return base.filter((o) => {
      if (orderFilterClientId !== 'all' && String(o.client_id || '') !== orderFilterClientId) {
        return false;
      }
      if (orderFilterCourierId !== 'all') {
        if (orderFilterCourierId === 'unassigned') {
          if (o.courier_id != null) return false;
        } else if (String(o.courier_id || '') !== orderFilterCourierId) {
          return false;
        }
      }
      if (orderFilterDate) {
        const orderDateKey = toLocalDateKey(o.created_at);
        if (orderDateKey !== orderFilterDate) return false;
      }
      if (orderFilterStatus !== 'all') {
        if (orderFilterStatus === 'overdue') {
          if (!delayedIdSet.has(o.id)) return false;
        } else if (o.status !== orderFilterStatus) {
          return false;
        }
      }
      if (q) {
        const haystack = [
          o.order_code,
          o.client_name,
          o.courier_name || '',
          o.pickup_address,
          o.pickup_neighborhood,
          o.delivery_address,
          o.delivery_neighborhood,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    ordersTab,
    ordersSubFilter,
    waitingOrders,
    inProgressOrders,
    finishedOrders,
    overdue20Orders,
    delayedOrders,
    orderFilterClientId,
    orderFilterCourierId,
    orderFilterDate,
    orderFilterStatus,
    orderFilterSearch,
  ]);

  // Courier Report Filtered Orders
  const courierReportOrders = useMemo(() => {
    return orders.filter((o) => {
      if (o.status === 'cancelled' || o.status === 'waiting' || !o.courier_id) return false;
      if (reportCourierId !== 'all' && String(o.courier_id) !== reportCourierId) return false;
      const dStr = (o.delivered_at || o.accepted_at || o.created_at).slice(0, 10);
      if (reportStartDate && dStr < reportStartDate) return false;
      if (reportEndDate && dStr > reportEndDate) return false;
      return true;
    });
  }, [orders, reportCourierId, reportStartDate, reportEndDate]);

  const courierReportTotals = useMemo(() => {
    return courierReportOrders.reduce(
      (acc, o) => {
        acc.count += 1;
        acc.total += Number(o.total_amount || 0);
        acc.commission += Number(o.admin_amount || 0);
        acc.payout += Number(o.courier_amount || 0);
        return acc;
      },
      { count: 0, total: 0, commission: 0, payout: 0 }
    );
  }, [courierReportOrders]);

  const selectedReportCourier = useMemo(
    () =>
      reportCourierId !== 'all'
        ? approvedCouriers.find((c) => String(c.id) === reportCourierId) || null
        : null,
    [approvedCouriers, reportCourierId]
  );

  const orderById = useMemo(() => {
    const map = new Map<number, Order>();
    for (const o of orders) map.set(o.id, o);
    return map;
  }, [orders]);

  const matchesHistoryPeriod = (iso: string): boolean => {
    if (historyPeriod === 'all') return true;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return false;
    const dateKey = toLocalDateKey(iso);
    if (historyPeriod === 'today') return dateKey === todayDateKey;
    if (historyPeriod === 'week') {
      const nowD = new Date(nowMs);
      const day = nowD.getDay();
      const diffToMonday = day === 0 ? -6 : 1 - day;
      const monday = new Date(nowD);
      monday.setHours(0, 0, 0, 0);
      monday.setDate(nowD.getDate() + diffToMonday);
      return d.getTime() >= monday.getTime();
    }
    if (historyPeriod === 'month') {
      const nowD = new Date(nowMs);
      return d.getFullYear() === nowD.getFullYear() && d.getMonth() === nowD.getMonth();
    }
    if (historyPeriod === 'custom') {
      if (historyStartDate && dateKey < historyStartDate) return false;
      if (historyEndDate && dateKey > historyEndDate) return false;
      return true;
    }
    return true;
  };

  const formatHistoryDetailsText = (rawDetails: string): string => {
    const trimmed = String(rawDetails || '').trim();
    if (!trimmed) return '—';
    if (/^baixa manual\s*\(marcada como entregue\)/i.test(trimmed)) {
      const obsMatch = trimmed.match(/Obs\.:\s*(.+)$/i);
      return obsMatch?.[1] ? `✅ Entregue · Obs.: ${obsMatch[1].trim()}` : '✅ Entregue';
    }
    return trimmed;
  };

  const extractHistoryReceiverName = (h: OrderHistoryEvent, ord?: Order): string => {
    const direct = String(ord?.receiver_name || h.receiver_name || '').trim();
    if (direct) return direct;
    const legacyMatch = String(h.details || '').match(
      /Recebido por:\s*([^·(]+?)(?:\s*\(Total:|\s*·|$)/i
    );
    return legacyMatch?.[1]?.trim() || '';
  };

  const getHistoryOrderValue = (h: OrderHistoryEvent, ord?: Order): number | null => {
    const status = ord?.status || h.order_status || null;
    const total = ord
      ? Number(ord.total_amount || 0)
      : h.total_amount != null
      ? Number(h.total_amount)
      : null;
    const cancelFee = ord
      ? Number(ord.cancel_fee || 0)
      : h.cancel_fee != null
      ? Number(h.cancel_fee)
      : 0;
    if (total == null && cancelFee <= 0) return null;
    if (status === 'cancelled') return cancelFee;
    return total;
  };

  async function handleOpenHistoryDeliveryPhoto(h: OrderHistoryEvent, ord?: Order) {
    if (ord?.delivery_photo_data) {
      setPreviewPhotoUrl(ord.delivery_photo_data);
      return;
    }
    if (!h.order_id || !h.has_delivery_photo) return;
    try {
      const data = await apiFetch<{ delivery_photo_data: string }>(
        `/api/history/order-photo/${h.order_id}`
      );
      if (data?.delivery_photo_data) {
        setPreviewPhotoUrl(data.delivery_photo_data);
      } else {
        notifyErr('Foto da entrega não encontrada.');
      }
    } catch (err: any) {
      notifyErr(err?.message || 'Erro ao carregar foto da entrega.');
    }
  }

  // Filtered History
  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return history.filter((h) => {
      if (historyFilter !== 'all' && h.event_type !== historyFilter) return false;
      if (!matchesHistoryPeriod(h.created_at)) return false;
      const ord = h.order_id != null ? orderById.get(h.order_id) : undefined;
      if (historyPaymentFilter !== 'all') {
        if (!ord || ord.payment_method !== historyPaymentFilter) return false;
      }
      if (!q) return true;
      const clientName = (ord?.client_name || h.client_name || '').toLowerCase();
      const clientReg = (ord?.client_reg_number || h.client_reg_number || '').toLowerCase();
      const pickupAddr = (ord?.pickup_address || h.pickup_address || '').toLowerCase();
      const pickupNeigh = (ord?.pickup_neighborhood || h.pickup_neighborhood || '').toLowerCase();
      const deliveryAddr = (ord?.delivery_address || h.delivery_address || '').toLowerCase();
      const deliveryNeigh = (ord?.delivery_neighborhood || h.delivery_neighborhood || '').toLowerCase();
      const receiverName = extractHistoryReceiverName(h, ord).toLowerCase();
      return (
        h.order_code.toLowerCase().includes(q) ||
        h.actor_name.toLowerCase().includes(q) ||
        h.details.toLowerCase().includes(q) ||
        clientName.includes(q) ||
        clientReg.includes(q) ||
        pickupAddr.includes(q) ||
        pickupNeigh.includes(q) ||
        deliveryAddr.includes(q) ||
        deliveryNeigh.includes(q) ||
        receiverName.includes(q)
      );
    });
  }, [
    history,
    historyFilter,
    historyPeriod,
    historyStartDate,
    historyEndDate,
    historyPaymentFilter,
    historySearch,
    orderById,
    nowMs,
    todayDateKey,
  ]);

  const filteredTrashOrders = useMemo(() => {
    const q = trashSearch.trim().toLowerCase();
    if (!q) return trashOrders;
    return trashOrders.filter((o) => {
      return (
        o.order_code.toLowerCase().includes(q) ||
        (o.client_name || '').toLowerCase().includes(q) ||
        (o.client_reg_number || '').toLowerCase().includes(q) ||
        (o.courier_name || '').toLowerCase().includes(q) ||
        (o.pickup_address || '').toLowerCase().includes(q) ||
        (o.pickup_neighborhood || '').toLowerCase().includes(q) ||
        (o.delivery_address || '').toLowerCase().includes(q) ||
        (o.delivery_neighborhood || '').toLowerCase().includes(q)
      );
    });
  }, [trashOrders, trashSearch]);

  const historyPaymentSummary = useMemo(() => {
    const buckets: Record<PaymentMethod, { count: number; total: number }> = {
      dinheiro: { count: 0, total: 0 },
      pix: { count: 0, total: 0 },
      a_vista: { count: 0, total: 0 },
      bloco_semanal: { count: 0, total: 0 },
      bloco_quinzenal: { count: 0, total: 0 },
      bloco_mensal: { count: 0, total: 0 },
    };
    for (const o of orders) {
      if (o.status === 'cancelled' && Number(o.cancel_fee || 0) <= 0) continue;
      if (!matchesHistoryPeriod(o.created_at)) continue;
      const pm = (o.payment_method in buckets ? o.payment_method : 'dinheiro') as PaymentMethod;
      buckets[pm].count += 1;
      buckets[pm].total +=
        o.status === 'cancelled' ? Number(o.cancel_fee || 0) : Number(o.total_amount || 0);
    }
    return buckets;
  }, [orders, historyPeriod, historyStartDate, historyEndDate, nowMs, todayDateKey]);

  const sectionTokens = useMemo<Partial<Record<AdminSection, string[]>>>(
    () => ({
      pending_approvals: pendingUsers.map((u) => `u:${u.id}:${u.created_at}`),
      orders: [...waitingOrders, ...inProgressOrders].map(
        (o) => `o:${o.id}:${o.schedule_opened ? 1 : 0}`
      ),
      clients: approvedClients.map((c) => `c:${c.id}`),
      couriers: approvedCouriers.map((c) => `m:${c.id}`),
      finance: pixAwaitingOrders.map(
        (o) => `pix:${o.id}:${o.pix_proof_text || ''}:${o.updated_at}`
      ),
      courier_ranking: orders
        .filter((o) => o.courier_rating != null && Number(o.courier_rating) > 0)
        .map((o) => `rate:${o.id}:${o.courier_rating}:${o.rated_at || o.updated_at}`),
      history: history.map((h) => `h:${h.id}`),
    }),
    [
      pendingUsers,
      waitingOrders,
      inProgressOrders,
      approvedClients,
      approvedCouriers,
      pixAwaitingOrders,
      orders,
      history,
    ]
  );

  const unseenNavCounts = useSeenTokenCounts<AdminSection>(
    `motoboy_menu_seen_admin_${user.id}`,
    section,
    sectionTokens
  );
  const unseenChatCount = useChatMenuBadgeCount(
    `motoboy_chat_seen_admin_${user.id}`,
    section === 'chat',
    chatThreads
  );

  const navItems: Array<{ id: AdminSection; label: string; icon: any; badge?: number }> = [
    { id: 'home', label: 'Início e Mapa', icon: MapIcon },
    {
      id: 'pending_approvals',
      label: 'Cadastros Pendentes',
      icon: UserCheck,
      badge: pendingUsers.length > 0 ? pendingUsers.length : undefined,
    },
    {
      id: 'orders',
      label: 'Corridas',
      icon: ClipboardList,
      badge: unseenNavCounts.orders || undefined,
    },
    { id: 'manual_order', label: 'Cadastrar Corrida Manual', icon: PlusSquare },
    {
      id: 'clients',
      label: 'Clientes',
      icon: Users,
      badge: unseenNavCounts.clients || undefined,
    },
    {
      id: 'couriers',
      label: 'Motoboys',
      icon: UserCheck,
      badge: unseenNavCounts.couriers || undefined,
    },
    {
      id: 'finance',
      label: 'Relatório por Cliente',
      icon: DollarSign,
      badge: unseenNavCounts.finance || undefined,
    },
    { id: 'courier_report', label: 'Relatório por Motoboy', icon: BarChart3 },
    { id: 'courier_payouts', label: 'Repasses Motoboys', icon: DollarSign },
    {
      id: 'courier_ranking',
      label: 'Ranking Motoboy',
      icon: Trophy,
      badge: unseenNavCounts.courier_ranking || undefined,
    },
    { id: 'daily_report', label: 'Relatório Diário', icon: FileSpreadsheet },
    {
      id: 'history',
      label: 'Histórico',
      icon: History,
      badge: unseenNavCounts.history || undefined,
    },
    {
      id: 'trash',
      label: 'Lixeira',
      icon: Trash2,
      badge: trashOrders.length > 0 ? trashOrders.length : undefined,
    },
    { id: 'chat', label: 'CHAT', icon: MessageCircle, badge: unseenChatCount || undefined },
    { id: 'zones', label: 'Zonas (Preços)', icon: MapPin },
    { id: 'notices', label: 'Enviar Aviso', icon: Bell },
    { id: 'settings', label: 'Configurações', icon: Settings },
  ];

  return (
    <div
      className={`${
        isSidebarOpen
          ? 'max-w-[1440px] mx-auto px-4 sm:px-6'
          : 'max-w-none px-3 sm:px-5'
      } w-full py-6 flex flex-col lg:flex-row gap-6`}
    >
      {/* Mobile Quick Pending Shortcut */}
      <div className="lg:hidden flex items-center justify-between gap-2 bg-zinc-950 text-white border border-zinc-800 rounded-xl p-3">
        <span className="font-display font-bold text-sm">Menu da Central</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSection('pending_approvals');
              if (typeof window !== 'undefined' && window.innerWidth < 1024 && isSidebarOpen) {
                toggleSidebar();
              }
              refreshUsersFromDb().catch(() => {});
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold ${
              section === 'pending_approvals'
                ? 'bg-orange-600 text-white'
                : pendingUsers.length > 0
                ? 'bg-orange-600/25 border border-orange-500 text-orange-300'
                : 'border border-zinc-700 bg-zinc-900 text-zinc-200'
            }`}
          >
            <UserCheck className="w-3.5 h-3.5" />
            <span>Pendentes ({pendingUsers.length})</span>
          </button>
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={isSidebarOpen ? 'Recolher menu da Central' : 'Abrir menu da Central'}
            className="p-2 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200"
          >
            <Menu className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Collapsible Left Sidebar Navigation */}
      <aside
        className={isSidebarOpen ? 'w-full lg:w-64 shrink-0' : 'hidden'}
      >
        <nav className="bg-zinc-950 border border-zinc-800 rounded-2xl p-2 space-y-1 sticky top-20 shadow-sm">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  if (typeof window !== 'undefined' && window.innerWidth < 1024 && isSidebarOpen) {
                    toggleSidebar();
                  }
                }}
                className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors text-left ${
                  active
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0 truncate">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-orange-400'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge != null && item.badge > 0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded text-xs font-mono font-bold tabular-nums ${
                      active
                        ? 'bg-zinc-950/30 text-white'
                        : 'bg-purple-700/80 text-purple-100'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Main Content Viewport */}
      <div className="flex-1 min-w-0 space-y-6">
        {toast && (
          <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 px-4 py-3 text-sm text-blue-800 dark:text-blue-200 flex flex-wrap items-center justify-between gap-2">
            <span>{toast}</span>
            <div className="flex items-center gap-2">
              {waToastActionUrl && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const targetUrl = waToastActionUrl;
                      setToast('');
                      setWaToastActionUrl(null);
                      const win = window.open(targetUrl, 'superexpress_whatsapp');
                      if (win) {
                        waWindowRef.current = win;
                        try {
                          sessionStorage.setItem('superexpress_wa_tab_opened', '1');
                        } catch {
                          // ignore
                        }
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                  >
                    Abrir nova aba WhatsApp
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        localStorage.removeItem('superexpress_wa_share_mode');
                        sessionStorage.removeItem('superexpress_wa_tab_opened');
                      } catch {
                        // ignore
                      }
                      setWaShareMode('ask');
                      setToast('');
                      setWaToastActionUrl(null);
                    }}
                    className="px-2 py-1 rounded-lg border border-blue-300 dark:border-blue-700 text-xs font-semibold hover:bg-blue-100 dark:hover:bg-blue-900/50"
                  >
                    Alterar modo
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setToast('');
                  setWaToastActionUrl(null);
                }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
        {errToast && (
          <div className="rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex items-center justify-between">
            <span>{errToast}</span>
            <button type="button" onClick={() => setErrToast('')}>
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Security & Emergency Alert Banners */}
        {activeSecurityAlerts.length > 0 && (
          <div className="space-y-2">
            {activeSecurityAlerts.map((alert) => {
              const isEmergency =
                alert.alert_type === 'client_emergency' || alert.alert_type === 'courier_help';
              const gpsMatch = isEmergency
                ? String(alert.message || '').match(/GPS:\s*([-.\d]+),\s*([-.\d]+)/)
                : null;
              return (
                <div
                  key={alert.id}
                  className={`rounded-xl border-2 p-4 flex flex-wrap items-center justify-between gap-3 ${
                    isEmergency
                      ? 'border-red-600 bg-red-100 dark:bg-red-950/90 shadow-lg'
                      : 'border-red-500 bg-red-50 dark:bg-red-950/70'
                  }`}
                >
                  <div className="flex items-start gap-3 text-red-900 dark:text-red-100">
                    <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                    <div className="text-sm space-y-1">
                      <div className="font-bold">
                        {alert.alert_type === 'courier_help'
                          ? '🆘 PEDIDO DE AJUDA DO MOTOBOY'
                          : alert.alert_type === 'client_emergency'
                          ? '🚨 EMERGÊNCIA DO CLIENTE'
                          : '⚠️ ALERTA: Muitas tentativas de acesso'}
                      </div>
                      {isEmergency ? (
                        <div className="text-xs font-medium text-red-900 dark:text-red-100">
                          {alert.message} · <strong>{formatDateTime(alert.created_at)}</strong>
                        </div>
                      ) : (
                        <div className="text-xs text-red-800 dark:text-red-200">
                          Quem tentou: <strong>{alert.who_label}</strong> · Data/Hora:{' '}
                          <strong>{formatDateTime(alert.created_at)}</strong>
                        </div>
                      )}
                      {gpsMatch && (
                        <div>
                          <a
                            href={`https://www.google.com/maps?q=${gpsMatch[1]},${gpsMatch[2]}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white dark:bg-zinc-900 border border-red-400 text-red-700 dark:text-red-300 text-xs font-bold hover:underline"
                          >
                            Ver Localização no Mapa ({gpsMatch[1]}, {gpsMatch[2]})
                          </a>
                        </div>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onAcknowledgeSecurityAlert(alert.id)}
                    className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                  >
                    Ciente / Dispensar
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* 20-Minute Overdue Alert Banner */}
        {overdue20Orders.length > 0 && (
          <div className="rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-red-800 dark:text-red-200">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
              <div className="text-sm">
                <strong>Alerta de 20 minutos:</strong> {overdue20Orders.length} corrida(s) aguardando motoboy há mais de 20 minutos ({overdue20Orders.map((o) => o.order_code).join(', ')}).
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSection('orders');
                setOrdersTab('pending');
                setOrdersSubFilter('overdue');
              }}
              className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700"
            >
              Ver corridas em atraso
            </button>
          </div>
        )}

        {/* Automatic Delayed Ride Banner (>= 20 min without route/location update) */}
        {delayedOrders.length > 0 && !dismissedDelayedBanner && (
          <div className="rounded-xl border-2 border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
            <div className="flex items-start gap-3 text-amber-950 dark:text-amber-100">
              <Clock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-sm space-y-0.5">
                <div className="font-bold">
                  ⏰ Alerta automático de atraso: {delayedOrders.length} corrida(s) precisam de atenção
                </div>
                <div className="text-xs text-amber-900 dark:text-amber-200">
                  {delayedOrders
                    .slice(0, 4)
                    .map((o) => {
                      const mins = getOrderIdleMinutes(o);
                      return `${o.order_code} (${o.status === 'waiting' ? 'aguardando' : 'parada'}${mins > 0 ? ` · ${mins}m` : ''})`;
                    })
                    .join(' · ')}
                  {delayedOrders.length > 4 ? ` e +${delayedOrders.length - 4}` : ''}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSection('orders');
                  setOrdersTab('pending');
                  setOrdersSubFilter('all');
                  setOrderFilterStatus('overdue');
                }}
                className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
              >
                Ver atrasadas
              </button>
              <button
                type="button"
                onClick={() => setDismissedDelayedBanner(true)}
                className="p-1.5 rounded-lg text-amber-800 dark:text-amber-200 hover:bg-amber-200/50 dark:hover:bg-amber-900/50"
                title="Ocultar aviso"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Low Battery Alert Banner for Online / Active Couriers */}
        {lowBatteryCouriers.length > 0 && (
          <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3 text-rose-950 dark:text-rose-100">
              <BatteryWarning className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="text-sm space-y-0.5">
                <div className="font-bold">
                  🔋 Aviso de bateria baixa em motoboy ({lowBatteryCouriers.length})
                </div>
                <div className="text-xs text-rose-900 dark:text-rose-200">
                  {lowBatteryCouriers
                    .map(
                      (c) =>
                        `${c.full_name} (${c.battery_level}%${
                          c.battery_updated_at ? ` · ${formatShortTimeOrDate(c.battery_updated_at)}` : ''
                        })`
                    )
                    .join(' · ')}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSection('home');
                setHomeTab('live_map');
              }}
              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
            >
              Ver no Mapa
            </button>
          </div>
        )}

        {/* Actionable prompt to pair Central WhatsApp (41) 99735-2699 when courier auto-alerts are enabled but not yet connected */}
        {courierWaConfig.enabled &&
          courierWaStatus &&
          courierWaStatus.connectionState !== 'connected' &&
          !dismissedCourierWaPrompt &&
          !(section === 'settings' && settingsSubTab === 'whatsapp') && (
            <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/40 p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 text-emerald-950 dark:text-emerald-100">
                <MessageCircle className="w-5 h-5 text-emerald-600 shrink-0" />
                <div className="text-xs sm:text-sm">
                  <strong>Conecte o WhatsApp {courierWaConfig.sender_phone}</strong>{' '}
                  <span className="text-emerald-800 dark:text-emerald-200">
                    para disparar automaticamente Texto + Áudio aos motoboys a cada nova corrida.
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSection('settings');
                    setSettingsSubTab('whatsapp');
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                >
                  Conectar WhatsApp Agora
                </button>
                <button
                  type="button"
                  onClick={() => setDismissedCourierWaPrompt(true)}
                  className="text-zinc-400 hover:text-zinc-700 p-1"
                  title="Fechar aviso"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

        {/* Auto WhatsApp Queue Banner (1-click manual send when webhook is not set) */}
        {waLiveBannerQueue.length > 0 && (
          <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-900 dark:text-emerald-200">
                <MessageCircle className="w-4 h-4 text-emerald-600" />
                <span>Mensagens automáticas WhatsApp prontas para envio ({waLiveBannerQueue.length})</span>
              </div>
              <button
                type="button"
                onClick={() => setWaLiveBannerQueue([])}
                className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:underline"
              >
                Limpar fila
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {waLiveBannerQueue.map((item) => (
                <div
                  key={item.id}
                  className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-emerald-200 dark:border-emerald-800 text-xs"
                >
                  <span className="font-mono font-bold text-purple-800 dark:text-purple-300">
                    {item.order_code}
                  </span>
                  <span className="text-zinc-600 dark:text-zinc-300 truncate max-w-[140px]">
                    {item.client_name}
                  </span>
                  {item.wa_url && (
                    <a
                      href={item.wa_url}
                      target="superexpress_whatsapp"
                      onClick={() =>
                        setWaLiveBannerQueue((prev) => prev.filter((q) => q.id !== item.id))
                      }
                      className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold"
                    >
                      Enviar
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setWaLiveBannerQueue((prev) => prev.filter((q) => q.id !== item.id))
                    }
                    className="text-zinc-400 hover:text-zinc-700"
                    title="Dispensar"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Pending Registration Alert Banner (visible from any section except pending_approvals) */}
        {pendingUsers.length > 0 && section !== 'pending_approvals' && (
          <div className="rounded-xl border border-orange-300 dark:border-orange-800 bg-orange-50 dark:bg-orange-950/50 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-orange-950 dark:text-orange-100">
              <UserCheck className="w-5 h-5 text-orange-600 shrink-0" />
              <div className="text-sm">
                <strong>Cadastros aguardando aprovação: {pendingUsers.length}</strong>{' '}
                <span className="text-xs text-orange-800 dark:text-orange-200">
                  ({pendingClients.length} cliente(s) · {pendingCouriers.length} motoboy(s))
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSection('pending_approvals')}
              className="px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
            >
              Abrir Cadastros Pendentes
            </button>
          </div>
        )}

        {/* SECTION: HOME & SINGLE LIVE MAP */}
        {section === 'home' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-2xl font-bold text-purple-950 dark:text-purple-300">
                Central de Despacho
              </h2>
              <div className="inline-flex items-center gap-1 p-1 bg-zinc-950 rounded-lg">
                <button
                  type="button"
                  onClick={() => setHomeTab('overview')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                    homeTab === 'overview'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  Resumo
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHomeTab('live_map');
                    onRefreshUsers?.().catch(() => {});
                  }}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                    homeTab === 'live_map'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  Mapa ao vivo
                </button>
              </div>
            </div>

            {/* Monday Noon Weekly Closing Reminder */}
            {isMondayClosingReminder && (
              <div className="rounded-xl border-2 border-purple-400 dark:border-purple-700 bg-purple-50 dark:bg-purple-950/50 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 text-purple-950 dark:text-purple-100">
                  <CalendarClock className="w-5 h-5 text-orange-600 shrink-0" />
                  <div className="text-sm font-semibold">
                    📅 Dia de fechar com os motoboys — confira os valores a pagar
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSection('courier_report')}
                    className="px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                  >
                    Conferir valores a pagar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDismissedMondayKey(todayDateKey);
                      try {
                        localStorage.setItem('motoboy_monday_closing_dismissed', todayDateKey);
                      } catch {
                        // ignore
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-100 dark:hover:bg-purple-900/40"
                  >
                    Dispensar hoje
                  </button>
                </div>
              </div>
            )}

            {/* Overdue Clients Warning Banner (> 15 days arrears / blocked) */}
            {overdueClients.length > 0 && (
              <div className="rounded-xl border-2 border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 text-amber-950 dark:text-amber-100">
                  <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                  <div className="text-sm">
                    <strong>⚠️ Clientes em atraso: {overdueClients.length}</strong>{' '}
                    <span className="text-xs text-amber-800 dark:text-amber-200">
                      (prazo de tolerância de 15 dias — clique para abrir a lista completa)
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setOverdueModalOpen(true)}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
                >
                  Ver clientes em atraso ({overdueClients.length})
                </button>
              </div>
            )}

            {/* Resumo na Tela Inicial (4 cards visíveis de cara) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <button
                type="button"
                onClick={() => {
                  setSection('orders');
                  setOrdersTab('pending');
                  setOrdersSubFilter('all');
                }}
                className="text-left bg-zinc-950 text-white border border-zinc-800 rounded-xl p-4 hover:border-orange-500 transition-colors"
              >
                <div className="text-xs font-semibold text-zinc-300">Corridas do dia</div>
                <div className="font-display text-3xl font-bold text-orange-400 mt-1 tabular-nums">
                  {todayActiveOrders.length}
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">Registradas hoje</div>
              </button>

              <button
                type="button"
                onClick={() => setSection('finance')}
                className="text-left bg-zinc-950 text-white border border-zinc-800 rounded-xl p-4 hover:border-orange-500 transition-colors"
              >
                <div className="text-xs font-semibold text-zinc-300">Valor total do dia</div>
                <div className="font-display text-3xl font-bold text-blue-400 mt-1 tabular-nums">
                  {formatCurrency(todayTotalAmount)}
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">Faturamento de hoje</div>
              </button>

              <button
                type="button"
                onClick={() => setSection('courier_report')}
                className="text-left bg-zinc-950 text-white border border-zinc-800 rounded-xl p-4 hover:border-orange-500 transition-colors"
              >
                <div className="text-xs font-semibold text-zinc-300">Valor a pagar para motoboys</div>
                <div className="font-display text-3xl font-bold text-orange-400 mt-1 tabular-nums">
                  {formatCurrency(totalCourierPayable)}
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5 tabular-nums">
                  Hoje: {formatCurrency(todayCourierPayable)} (conforme % individual)
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSection('orders');
                  setOrdersTab('pending');
                  setOrdersSubFilter('all');
                }}
                className="text-left bg-zinc-950 text-white border border-zinc-800 rounded-xl p-4 hover:border-orange-500 transition-colors"
              >
                <div className="text-xs font-semibold text-zinc-300">Corridas pendentes</div>
                <div className="font-display text-3xl font-bold text-purple-300 mt-1 tabular-nums">
                  {waitingOrders.length + inProgressOrders.length}
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">
                  {waitingOrders.length} aguardando · {inProgressOrders.length} em rota
                </div>
              </button>
            </div>

            {/* Clickable Numeric KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <button
                type="button"
                onClick={() => {
                  setSection('orders');
                  setOrdersTab('pending');
                  setOrdersSubFilter('waiting');
                }}
                className="text-left bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4 hover:border-orange-500 transition-colors"
              >
                <div className="text-xs font-semibold text-purple-800 dark:text-purple-300">Aguardando motoboy</div>
                <div className="font-display text-2xl font-bold text-orange-600 mt-1 tabular-nums">
                  {waitingOrders.length}
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSection('orders');
                  setOrdersTab('pending');
                  setOrdersSubFilter('in_progress');
                }}
                className="text-left bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4 hover:border-orange-500 transition-colors"
              >
                <div className="text-xs font-semibold text-purple-800 dark:text-purple-300">Aceitas / Em rota</div>
                <div className="font-display text-2xl font-bold text-zinc-900 dark:text-white mt-1 tabular-nums">
                  {inProgressOrders.length}
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSection('orders');
                  setOrdersTab('finished');
                }}
                className="text-left bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4 hover:border-orange-500 transition-colors"
              >
                <div className="text-xs font-semibold text-purple-800 dark:text-purple-300">Finalizadas</div>
                <div className="font-display text-2xl font-bold text-blue-600 mt-1 tabular-nums">
                  {finishedOrders.filter((o) => o.status === 'delivered').length}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSection('finance')}
                className="text-left bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4 hover:border-orange-500 transition-colors"
              >
                <div className="text-xs font-semibold text-purple-800 dark:text-purple-300">PIX aguardando</div>
                <div className="font-display text-2xl font-bold text-orange-600 mt-1 tabular-nums">
                  {pixAwaitingOrders.length}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSection('couriers')}
                className="text-left bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4 hover:border-orange-500 transition-colors"
              >
                <div className="text-xs font-semibold text-purple-800 dark:text-purple-300">Motoboys Online</div>
                <div className="font-display text-2xl font-bold text-blue-600 mt-1 tabular-nums">
                  {approvedCouriers.filter((c) => c.is_online === 1).length} / {approvedCouriers.length}
                </div>
              </button>
            </div>

            {homeTab === 'live_map' ? (
              <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
                  <div className="space-y-0.5">
                    <span className="font-semibold text-purple-900 dark:text-purple-300 text-sm block">
                      Mapa ao vivo — OpenStreetMap
                    </span>
                    <span className="inline-flex flex-wrap items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-400">
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-full bg-blue-600 inline-block" /> Bolinha Azul = Online
                      </span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-full bg-white border border-zinc-400 inline-block" /> Bolinha Branca = Off-line
                      </span>
                      <span>·</span>
                      <span>👤 CLIENTE = Coleta (Laranja) · ENTREGA = Entrega (Roxo)</span>
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setLiveFitAllNonce((n) => n + 1)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <Navigation className="w-3 h-3" />
                      Centralizar mapa
                    </button>
                    <button
                      type="button"
                      disabled={refreshingUsers}
                      onClick={() => refreshUsersFromDb().catch(() => {})}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${refreshingUsers ? 'animate-spin' : ''}`} />
                      Atualizar
                    </button>
                  </div>
                </div>

                <OsmMap
                  mode="live"
                  couriers={approvedCouriers}
                  orders={orders}
                  heightClass="h-[460px]"
                  focusCourierId={liveFocusCourierId}
                  focusNonce={liveFocusNonce}
                  fitAllNonce={liveFitAllNonce}
                />

                {(() => {
                  const hasValidCoords = (c: UserProfile) =>
                    Boolean(c.location_updated_at) &&
                    c.lat != null &&
                    c.lng != null &&
                    Number.isFinite(c.lat) &&
                    Number.isFinite(c.lng) &&
                    !(c.lat === 0 && c.lng === 0);

                  const sortedLiveCouriers = [...approvedCouriers].sort((a, b) => {
                    const aOn = a.is_online === 1 ? 1 : 0;
                    const bOn = b.is_online === 1 ? 1 : 0;
                    if (aOn !== bOn) return bOn - aOn;
                    const aHas = hasValidCoords(a) ? 1 : 0;
                    const bHas = hasValidCoords(b) ? 1 : 0;
                    if (aHas !== bHas) return bHas - aHas;
                    const aMs = a.location_updated_at ? Date.parse(a.location_updated_at) : 0;
                    const bMs = b.location_updated_at ? Date.parse(b.location_updated_at) : 0;
                    return bMs - aMs;
                  });

                  const withGpsCount = sortedLiveCouriers.filter(hasValidCoords).length;
                  const withoutGpsCount = sortedLiveCouriers.length - withGpsCount;

                  const formatPosClock = (iso?: string | null) => {
                    if (!iso) return '—';
                    const d = new Date(iso);
                    if (Number.isNaN(d.getTime())) return '—';
                    const sameDay = toLocalDateKey(d.getTime()) === todayDateKey;
                    return sameDay
                      ? d.toLocaleTimeString('pt-BR', {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })
                      : d.toLocaleString('pt-BR', {
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        });
                  };

                  const getPosAgeInfo = (iso?: string | null) => {
                    if (!iso) return { label: 'Sem horário', tone: 'text-zinc-400' };
                    const ms = Date.parse(iso);
                    if (Number.isNaN(ms)) return { label: 'Sem horário', tone: 'text-zinc-400' };
                    const diffSec = Math.max(0, Math.round((nowMs - ms) / 1000));
                    if (diffSec < 6) {
                      return { label: 'Ao vivo · Agora', tone: 'text-emerald-600 dark:text-emerald-400' };
                    }
                    if (diffSec < 60) {
                      return {
                        label: `há ${diffSec}s`,
                        tone:
                          diffSec <= 20
                            ? 'text-blue-600 dark:text-blue-400'
                            : 'text-amber-600 dark:text-amber-400',
                      };
                    }
                    const diffMin = Math.round(diffSec / 60);
                    if (diffMin < 60) {
                      return {
                        label: diffMin >= 5 ? `Antiga · há ${diffMin}min` : `há ${diffMin}min`,
                        tone:
                          diffMin >= 5
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-600 dark:text-amber-400',
                      };
                    }
                    const diffHr = Math.round(diffMin / 60);
                    return { label: `Antiga · há ${diffHr}h`, tone: 'text-red-600 dark:text-red-400' };
                  };

                  return (
                    <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-blue-600" />
                          Horário da Última Posição Recebida ({withGpsCount} no mapa · {sortedLiveCouriers.length} total)
                        </span>
                        {withoutGpsCount > 0 && (
                          <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                            {withoutGpsCount} ainda sem sinal GPS real recebido
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {sortedLiveCouriers.map((c) => {
                          const hasGps = hasValidCoords(c);
                          const isOnline = c.is_online === 1;
                          const isOccupied = activeCourierIds.has(c.id);
                          const ageInfo = getPosAgeInfo(c.location_updated_at);
                          const clockText = formatPosClock(c.location_updated_at);
                          const isFocused = liveFocusCourierId === c.id;

                          return (
                            <button
                              key={c.id}
                              type="button"
                              disabled={!hasGps}
                              onClick={() => {
                                if (!hasGps) return;
                                setLiveFocusCourierId(c.id);
                                setLiveFocusNonce((n) => n + 1);
                              }}
                              className={`text-left rounded-xl border px-3 py-2 transition-colors flex items-center justify-between gap-2 ${
                                !hasGps
                                  ? 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 opacity-75 cursor-default'
                                  : isFocused
                                  ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30'
                                  : 'border-zinc-200 dark:border-zinc-800 hover:border-blue-400 dark:hover:border-blue-600 bg-white dark:bg-zinc-950'
                              }`}
                            >
                              <div className="min-w-0 flex items-center gap-2.5">
                                <span
                                  className={`w-3.5 h-3.5 rounded-full shrink-0 ${
                                    isOnline
                                      ? 'bg-blue-600 ring-2 ring-blue-200 dark:ring-blue-900'
                                      : 'bg-white border border-zinc-400 shadow-sm'
                                  }`}
                                />
                                <div className="min-w-0">
                                  <div className="text-xs font-bold text-zinc-900 dark:text-white truncate">
                                    {c.full_name}
                                  </div>
                                  <div className="text-[11px] text-zinc-500 truncate">
                                    {isOnline ? (isOccupied ? 'Em entrega' : 'Online') : 'Off-line (De folga)'}
                                    {c.plate ? ` · ${c.plate}` : ''}
                                  </div>
                                  {c.battery_level != null && c.battery_level <= 20 && (
                                    <div className="inline-flex items-center gap-1 mt-0.5 px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                                      🔋 Crítica: {c.battery_level}%
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="text-right shrink-0">
                                {hasGps ? (
                                  <>
                                    <div className="text-[9px] uppercase tracking-wide text-zinc-400 font-semibold">
                                      Última posição
                                    </div>
                                    <div className="text-[11px] font-mono font-bold text-zinc-800 dark:text-zinc-200 tabular-nums">
                                      {clockText}
                                    </div>
                                    <div className={`text-[10px] font-semibold ${ageInfo.tone}`}>
                                      {ageInfo.label}
                                    </div>
                                  </>
                                ) : (
                                  <div className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 inline-flex items-center gap-1">
                                    <MapPin className="w-3 h-3" />
                                    Sem GPS ainda
                                  </div>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Pending Approvals */}
                <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                      Cadastros Aguardando Aprovação ({pendingUsers.length})
                    </h3>
                    <button
                      type="button"
                      disabled={refreshingUsers}
                      onClick={() => refreshUsersFromDb().catch(() => {})}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${refreshingUsers ? 'animate-spin' : ''}`} />
                      Atualizar
                    </button>
                  </div>
                  {pendingUsers.length === 0 ? (
                    <p className="text-xs text-zinc-500">Nenhum pedido de cadastro pendente.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {pendingUsers.map((u) => (
                        <div
                          key={u.id}
                          className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 flex flex-wrap items-center justify-between gap-3"
                        >
                          <div>
                            <div className="text-sm font-semibold">
                              {u.full_name}{' '}
                              <span className="font-mono text-xs text-orange-600">
                                ({u.registration_number})
                              </span>
                            </div>
                            <div className="text-xs text-zinc-500">
                              {u.role === 'courier'
                                ? `Motoboy · ${u.plate ? `Placa ${u.plate}` : 'Sem placa'}`
                                : 'Cliente'}{' '}
                              · {u.phone}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openApprovalModal(u)}
                              className="px-3 py-1.5 rounded-lg bg-orange-600 text-white text-xs font-semibold hover:bg-orange-700"
                            >
                              Aprovar
                            </button>
                            <button
                              type="button"
                              onClick={() => handleApproval(u.id, 'rejected')}
                              className="px-3 py-1.5 rounded-lg border border-red-300 text-red-600 text-xs font-semibold hover:bg-red-50"
                            >
                              Recusar
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteUser(u)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                              title="Excluir cadastro pendente"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Excluir
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Quick Live Map Preview Button + Online Couriers */}
                <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                      Status dos Motoboys
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setHomeTab('live_map');
                        onRefreshUsers?.().catch(() => {});
                      }}
                      className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      Abrir Mapa ao vivo
                    </button>
                  </div>
                  <div className="space-y-2">
                    {approvedCouriers.map((c) => {
                      const isOccupied = activeCourierIds.has(c.id);
                      const statusLabel =
                        c.is_online !== 1
                          ? '🔴 Desconectado'
                          : isOccupied
                          ? '🟡 Ocupado'
                          : '🟢 Disponível';
                      return (
                        <div
                          key={c.id}
                          className="flex items-center justify-between rounded-xl border border-zinc-200 dark:border-zinc-800 px-3.5 py-2.5 text-sm"
                        >
                          <div>
                            <button
                              type="button"
                              onClick={() => setSelectedPerson(c)}
                              className="font-semibold text-blue-700 dark:text-blue-300 hover:underline text-left"
                            >
                              {c.full_name}
                            </button>
                            <div className="text-xs text-zinc-500">
                              {c.plate || 'Sem placa'} · {c.online_status_changed_at ? formatDateTime(c.online_status_changed_at) : '—'}
                            </div>
                          </div>
                          <div className="text-right space-y-0.5">
                            <div className="text-xs font-bold">{statusLabel}</div>
                            {c.battery_level != null && (
                              <div
                                title={
                                  c.battery_updated_at
                                    ? `Atualizada em ${formatDateTime(c.battery_updated_at)}`
                                    : undefined
                                }
                                className={`text-[11px] font-mono font-bold ${
                                  c.battery_level <= 15
                                    ? 'text-red-600'
                                    : c.battery_level <= 30
                                    ? 'text-amber-500'
                                    : 'text-emerald-600'
                                }`}
                              >
                                🔋 {c.battery_level}%
                                {c.battery_updated_at && (
                                  <span className="text-[10px] font-normal text-zinc-400 ml-1">
                                    ({formatShortTimeOrDate(c.battery_updated_at)})
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* SECTION: CADASTROS PENDENTES */}
        {section === 'pending_approvals' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-2xl font-bold text-purple-950 dark:text-purple-300">
                  CADASTROS PENDENTES ({pendingUsers.length})
                </h2>
                <p className="text-xs text-blue-700 dark:text-blue-300 mt-1">
                  Consulta direta ao banco central (atualização automática a cada 5s). Cadastros recusados somem imediatamente e só podem enviar novo pedido após 30 minutos.
                </p>
              </div>
              <button
                type="button"
                disabled={refreshingUsers}
                onClick={() => refreshUsersFromDb().catch(() => {})}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-semibold text-zinc-800 dark:text-zinc-100 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingUsers ? 'animate-spin' : ''}`} />
                {refreshingUsers ? 'Atualizando...' : 'Atualizar Lista'}
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Clientes esperando aprovação */}
              <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-3">
                <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                  Clientes esperando aprovação ({pendingClients.length})
                </h3>
                {pendingClients.length === 0 ? (
                  <p className="text-xs text-zinc-500">Nenhum cliente aguardando aprovação.</p>
                ) : (
                  <div className="space-y-2.5">
                    {pendingClients.map((u) => (
                      <div
                        key={u.id}
                        className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="text-sm font-bold text-zinc-900 dark:text-white">
                              {u.full_name}{' '}
                              <span className="font-mono text-xs text-orange-600">
                                ({u.registration_number})
                              </span>
                            </div>
                            <div className="text-xs text-zinc-500 mt-0.5">
                              {u.phone} · {u.email}
                            </div>
                            {u.address && (
                              <div className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                                {u.address} {u.neighborhood ? `— ${u.neighborhood}` : ''}, {u.city}
                              </div>
                            )}
                            <div className="text-[11px] text-purple-700 dark:text-purple-300 mt-0.5">
                              Pagamento solicitado: {formatPaymentMethodLabel(u.payment_method)}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800">
                          <button
                            type="button"
                            onClick={() => openApprovalModal(u)}
                            className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                          >
                            ACEITAR
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApproval(u.id, 'rejected')}
                            className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg border border-red-300 text-red-600 hover:bg-red-50 text-xs font-bold"
                          >
                            RECUSAR
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteUser(u)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Excluir
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Motoboys esperando aprovação */}
              <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-3">
                <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                  Motoboys esperando aprovação ({pendingCouriers.length})
                </h3>
                {pendingCouriers.length === 0 ? (
                  <p className="text-xs text-zinc-500">Nenhum motoboy aguardando aprovação.</p>
                ) : (
                  <div className="space-y-2.5">
                    {pendingCouriers.map((u) => (
                      <div
                        key={u.id}
                        className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3.5 space-y-2"
                      >
                        <div>
                          <div className="text-sm font-bold text-zinc-900 dark:text-white">
                            {u.full_name}{' '}
                            <span className="font-mono text-xs text-orange-600">
                              ({u.registration_number})
                            </span>
                          </div>
                          <div className="text-xs text-zinc-500 mt-0.5">
                            {u.phone} · {u.email}
                          </div>
                          <div className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                            {u.plate ? `Placa: ${u.plate}` : 'Sem placa'}
                            {u.vehicle_model ? ` · ${u.vehicle_model}` : ''}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800">
                          <button
                            type="button"
                            onClick={() => openApprovalModal(u)}
                            className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                          >
                            ACEITAR
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApproval(u.id, 'rejected')}
                            className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg border border-red-300 text-red-600 hover:bg-red-50 text-xs font-bold"
                          >
                            RECUSAR
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteUser(u)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Excluir
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* SECTION: ORDERS (PENDING vs CORRIDAS FINALIZADAS) */}
        {section === 'orders' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap sm:inline-flex items-center gap-1 p-1 bg-zinc-950 rounded-xl max-w-full">
                <button
                  type="button"
                  onClick={() => {
                    setOrdersTab('pending');
                    setOrdersSubFilter('all');
                  }}
                  className={`px-4 py-2 text-sm font-semibold rounded-lg ${
                    ordersTab === 'pending'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  Corridas Pendentes ({waitingOrders.length + inProgressOrders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setOrdersTab('finished')}
                  className={`px-4 py-2 text-sm font-semibold rounded-lg ${
                    ordersTab === 'finished'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  Corridas Finalizadas ({finishedOrders.length})
                </button>
              </div>

              {ordersTab === 'pending' && (
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {(
                    [
                      ['all', 'Todas'],
                      ['waiting', 'Aguardando'],
                      ['in_progress', 'Em andamento'],
                      ['overdue', '> 20 min'],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setOrdersSubFilter(k)}
                      className={`px-3 py-1.5 rounded-lg border font-medium ${
                        ordersSubFilter === k
                          ? 'bg-purple-700 text-white border-purple-700'
                          : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 hover:border-purple-400'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Rapid Orders Filters (Cliente, Motoboy, Data, Status, Busca) */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-purple-900 dark:text-purple-300">
                  <Filter className="w-3.5 h-3.5 text-orange-600" />
                  Filtro Rápido ({displayedOrders.length} corrida{displayedOrders.length === 1 ? '' : 's'})
                </div>
                {(orderFilterSearch ||
                  orderFilterClientId !== 'all' ||
                  orderFilterCourierId !== 'all' ||
                  orderFilterDate ||
                  orderFilterStatus !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setOrderFilterSearch('');
                      setOrderFilterClientId('all');
                      setOrderFilterCourierId('all');
                      setOrderFilterDate('');
                      setOrderFilterStatus('all');
                    }}
                    className="text-xs font-semibold text-orange-600 hover:underline"
                  >
                    Limpar filtros
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={orderFilterSearch}
                    onChange={(e) => setOrderFilterSearch(e.target.value)}
                    placeholder="Código, endereço ou bairro..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                <SearchableSelect
                  compact
                  value={orderFilterClientId}
                  onChange={(val) => setOrderFilterClientId(val || 'all')}
                  clearValue="all"
                  placeholder="Filtrar cliente..."
                  options={[
                    { value: 'all', label: 'Todos os clientes' },
                    ...approvedClients.map((c) => ({
                      value: String(c.id),
                      label: `${c.full_name} (${c.registration_number})`,
                      keywords: `${c.full_name} ${c.registration_number} ${c.phone}`,
                    })),
                  ]}
                />

                <SearchableSelect
                  compact
                  value={orderFilterCourierId}
                  onChange={(val) => setOrderFilterCourierId(val || 'all')}
                  clearValue="all"
                  placeholder="Filtrar motoboy..."
                  options={[
                    { value: 'all', label: 'Todos os motoboys' },
                    { value: 'unassigned', label: 'Sem motoboy ainda' },
                    ...approvedCouriers.map((c) => ({
                      value: String(c.id),
                      label: `${c.full_name} (${c.registration_number})`,
                      keywords: `${c.full_name} ${c.registration_number} ${c.plate}`,
                    })),
                  ]}
                />

                <div className="flex items-center gap-1">
                  <div className="relative flex-1">
                    <Calendar className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="date"
                      value={orderFilterDate}
                      onChange={(e) => setOrderFilterDate(e.target.value)}
                      className="w-full pl-8 pr-2 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setOrderFilterDate((prev) => (prev === todayDateKey ? '' : todayDateKey))
                    }
                    className={`px-2 py-1.5 text-[11px] font-bold rounded-lg border ${
                      orderFilterDate === todayDateKey
                        ? 'bg-orange-600 text-white border-orange-600'
                        : 'border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                    }`}
                  >
                    Hoje
                  </button>
                </div>

                <select
                  value={orderFilterStatus}
                  onChange={(e) => setOrderFilterStatus(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 font-medium"
                >
                  <option value="all">Todos os status</option>
                  <option value="waiting">Aguardando motoboy</option>
                  <option value="accepted">Aceita (indo coletar)</option>
                  <option value="collected">Coletada</option>
                  <option value="in_transit">Em rota de entrega</option>
                  <option value="overdue">Em atraso (alerta)</option>
                  <option value="delivered">Entregue</option>
                  <option value="cancelled">Cancelada</option>
                </select>
              </div>
            </div>

            {stalledOrders.length > 0 && ordersTab === 'pending' && (
              <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  ⚠️ <strong>{stalledOrders.length}</strong> corrida(s) sem atualização há 20 minutos ou mais ({stalledOrders.map((s) => s.order_code).join(', ')}).
                </span>
              </div>
            )}

            {displayedOrders.length === 0 ? (
              <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-8 text-center text-sm text-zinc-500">
                Nenhuma corrida encontrada neste filtro.
              </div>
            ) : (
              <div className="space-y-3">
                {displayedOrders.map((o) => {
                  const isOverdue20 =
                    o.status === 'waiting' &&
                    nowMs - new Date(o.created_at).getTime() >= 20 * 60 * 1000;
                  const idleMinutes = getOrderIdleMinutes(o);
                  const isStalled = idleMinutes >= 20;
                  const linkedClient = approvedClients.find((c) => c.id === o.client_id);

                  return (
                    <div
                      key={o.id}
                      className={`bg-white dark:bg-zinc-900 rounded-2xl p-5 space-y-3 border shadow-sm ${
                        isOverdue20
                          ? 'border-red-400 dark:border-red-700'
                          : isStalled
                          ? 'border-amber-400 dark:border-amber-700'
                          : 'border-zinc-200 dark:border-zinc-800'
                      }`}
                    >
                      {isStalled && (
                        <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                          <span>⚠️ Corrida sem movimentação — verifique</span>
                          <span className="font-mono text-[11px] text-amber-700 dark:text-amber-300">
                            {idleMinutes} min sem atualização
                          </span>
                        </div>
                      )}
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                            <span className="font-mono font-bold text-sm text-purple-900 dark:text-purple-300">
                              {o.order_code}
                            </span>
                            {o.is_full === 1 && (
                              <span className="px-2 py-0.5 rounded bg-purple-700 text-white font-bold">
                                FULL
                              </span>
                            )}
                            {o.has_return === 1 && (
                              <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-200 font-bold">
                                Com Retorno
                              </span>
                            )}
                            {o.is_scheduled === 1 && o.scheduled_for && (
                              <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200 font-bold">
                                Agendada: {formatDateTime(o.scheduled_for)}
                              </span>
                            )}
                            {o.is_manual === 1 && <span>· Manual</span>}
                            {isOverdue20 && (
                              <span className="font-bold text-red-600">· +20 min sem motoboy</span>
                            )}
                            <span>· {formatDateTime(o.created_at)}</span>
                            <span>· {formatPaymentMethodLabel(o.payment_method)}</span>
                          </div>

                            <div className="mt-1 text-sm font-semibold">
                              Cliente:{' '}
                              {linkedClient ? (
                                <button
                                  type="button"
                                  onClick={() => setSelectedPerson(linkedClient)}
                                  className="text-blue-600 dark:text-blue-400 hover:underline"
                                >
                                  {o.client_name} ({o.client_reg_number})
                                </button>
                              ) : (
                                <span>{o.client_name}</span>
                              )}
                            </div>

                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                              Criado por:{' '}
                              <span className="font-semibold text-zinc-700 dark:text-zinc-200">
                                {o.created_by_name || (o.is_manual === 1 ? 'Central' : o.client_name)}
                              </span>
                            </div>

                            <div className="mt-1.5 text-sm space-y-0.5">
                              <div>
                                <strong className="text-orange-700 dark:text-orange-400">Coleta:</strong> {o.pickup_address} — {o.pickup_neighborhood},{' '}
                                {o.pickup_city}
                              </div>
                              <div>
                                <strong className="text-purple-800 dark:text-purple-300">Entrega:</strong> {o.delivery_address} —{' '}
                                {o.delivery_neighborhood}, {o.delivery_city}
                              </div>
                            </div>

                            {o.courier_instructions && (
                              <div className="mt-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1.5 text-xs font-bold text-amber-900 dark:text-amber-200">
                                Info para o motoboy: {o.courier_instructions}
                              </div>
                            )}

                            {o.rejected_by_couriers && o.rejected_by_couriers.length > 0 && (
                              <div className="mt-1.5 text-xs font-semibold text-red-600 dark:text-red-400 space-y-0.5">
                                <div>
                                  Corrida recusada por:{' '}
                                  {o.rejected_by_couriers
                                    .map((cid) => users.find((u) => u.id === cid)?.full_name || `#${cid}`)
                                    .join(', ')}
                                </div>
                                {Array.isArray(o.rejection_reasons) && o.rejection_reasons.length > 0 && (
                                  <div className="text-[11px] font-normal text-red-700 dark:text-red-300">
                                    Motivos:{' '}
                                    {o.rejection_reasons
                                      .map((r) => `${r.courier_name} (${r.reason})`)
                                      .join(' · ')}
                                  </div>
                                )}
                              </div>
                            )}

                            {o.status === 'cancelled' && o.cancel_reason && (
                              <div className="mt-1.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-300">
                                Corrida cancelada — Motivo: {o.cancel_reason}
                              </div>
                            )}

                            {o.courier_name && (
                              <div className="text-xs text-blue-700 dark:text-blue-300 font-semibold mt-1">
                                Motoboy: {o.courier_name} (
                                {o.status === 'waiting'
                                  ? 'Aguardando aceite do motoboy'
                                  : !o.courier_id
                                  ? `Aceite pela Central ${formatDateTime(o.accepted_at || o.assigned_at)}`
                                  : o.assignment_type === 'manual'
                                  ? `Designação Manual ${formatDateTime(o.assigned_at)}`
                                  : o.assignment_type === 'auto'
                                  ? `Designação Automática ${formatDateTime(o.accepted_at || o.assigned_at)}`
                                  : `Aceite direto ${formatDateTime(o.accepted_at)}`}
                                )
                              </div>
                            )}

                            <div className="text-xs text-zinc-600 dark:text-zinc-400 mt-1">
                              <strong>Zona calculada:</strong>{' '}
                              {o.zone_name || (o.is_manual ? 'Corrida Manual' : 'Tabela Padrão')} ·{' '}
                              {o.delivery_neighborhood}, {o.delivery_city}
                            </div>

                            {Array.isArray(o.extra_stops) && o.extra_stops.length > 0 && (
                              <div className="mt-1.5 rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/70 dark:bg-indigo-950/30 px-2.5 py-1.5 text-[11px] space-y-0.5">
                                <div className="font-bold text-indigo-800 dark:text-indigo-300">
                                  Paradas extras ({o.extra_stops.filter((s) => s.completed_at).length}/{o.extra_stops.length} concluídas)
                                </div>
                                {o.extra_stops.map((s, idx) => (
                                  <div
                                    key={s.id}
                                    className={
                                      s.completed_at
                                        ? 'text-emerald-700 dark:text-emerald-300 line-through'
                                        : 'text-zinc-700 dark:text-zinc-200'
                                    }
                                  >
                                    {s.completed_at ? '✓' : '○'} {idx + 1}. ({s.type === 'pickup' ? 'Retirada' : 'Entrega'}) {s.address}
                                    {s.neighborhood ? ` — ${s.neighborhood}` : ''}
                                  </div>
                                ))}
                              </div>
                            )}

                            {((o.notified_couriers && o.notified_couriers.length > 0) ||
                              (o.viewed_by_couriers && o.viewed_by_couriers.length > 0) ||
                              (o.excluded_courier_ids && o.excluded_courier_ids.length > 0) ||
                              (o.status !== 'waiting' && o.status !== 'cancelled' && o.courier_name)) && (
                              <div className="mt-2 rounded-xl border border-zinc-200 dark:border-zinc-700/80 bg-zinc-50 dark:bg-zinc-950/60 px-3 py-2 space-y-1.5 text-[11px]">
                                <div className="font-bold text-zinc-700 dark:text-zinc-200 flex items-center gap-1.5">
                                  <Bell className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                                  <span>Status dos avisos aos motoboys</span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-100 dark:bg-blue-950/70 text-blue-800 dark:text-blue-300 font-semibold">
                                    <Bell className="w-3 h-3" />
                                    Notificados: {o.notified_couriers?.length || 0}
                                    {o.notified_couriers && o.notified_couriers.length > 0
                                      ? ` (${o.notified_couriers.map((n) => n.courier_name.split(' ')[0]).join(', ')})`
                                      : ''}
                                  </span>
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-purple-100 dark:bg-purple-950/70 text-purple-800 dark:text-purple-300 font-semibold">
                                    <Eye className="w-3 h-3" />
                                    Visualizaram: {o.viewed_by_couriers?.length || 0}
                                    {o.viewed_by_couriers && o.viewed_by_couriers.length > 0
                                      ? ` (${o.viewed_by_couriers.map((v) => v.courier_name.split(' ')[0]).join(', ')})`
                                      : ''}
                                  </span>
                                  {o.status !== 'waiting' && o.status !== 'cancelled' && o.courier_name ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 font-bold">
                                      <Check className="w-3 h-3" />
                                      Aceitou: {o.courier_name}
                                    </span>
                                  ) : o.status === 'waiting' ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-semibold">
                                      <Clock className="w-3 h-3" />
                                      Aceite: aguardando
                                    </span>
                                  ) : null}
                                  {o.excluded_courier_ids && o.excluded_courier_ids.length > 0 && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 font-semibold">
                                      <Ban className="w-3 h-3" />
                                      Bloqueados: {o.excluded_courier_ids.length}
                                      {(() => {
                                        const names = o.excluded_courier_ids
                                          .map((id) => approvedCouriers.find((c) => c.id === id)?.full_name?.split(' ')[0])
                                          .filter(Boolean);
                                        return names.length > 0 ? ` (${names.join(', ')})` : '';
                                      })()}
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="text-right space-y-0.5">
                            <div className="text-xs text-zinc-500">Cliente paga</div>
                            <div className="font-display text-xl font-bold text-zinc-950 dark:text-white tabular-nums">
                              {formatCurrency(o.total_amount)}
                            </div>
                            {(o.is_paid === 1 || o.pix_payment_status === 'paid') && (
                              <div className="inline-block px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 text-[11px] font-bold">
                                PAGA · Valor travado
                              </div>
                            )}
                            <div className="text-xs text-orange-600 dark:text-orange-400 font-semibold tabular-nums">
                              Motoboy recebe ({o.courier_percent ?? 75}%): {formatCurrency(o.courier_amount)}
                            </div>
                            {Number(o.tip_amount || 0) > 0 && (
                              <div className="text-xs text-emerald-600 dark:text-emerald-400 font-bold tabular-nums">
                                + Gorjeta (100% motoboy): {formatCurrency(Number(o.tip_amount || 0))}
                              </div>
                            )}
                            <div className="text-xs text-purple-700 dark:text-purple-300 tabular-nums">
                              Casa ({o.admin_percent ?? 25}%): {formatCurrency(o.admin_amount)}
                            </div>
                            {o.status === 'cancelled' && o.cancel_fee > 0 && (
                              <div className="text-xs font-semibold text-red-600 tabular-nums">
                                Taxa cancel.: {formatCurrency(o.cancel_fee)}
                              </div>
                            )}
                          </div>
                        </div>

                        {o.status === 'delivered' && (o.receiver_name || o.delivery_photo_data || o.delivery_signature_data || o.courier_name || o.courier_rating) && (
                          <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-3 flex flex-wrap items-center justify-between gap-4">
                            <div className="flex flex-wrap items-center gap-3">
                              {o.delivery_photo_data && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewPhotoUrl(o.delivery_photo_data)}
                                  title="Clique para ampliar a foto da entrega"
                                  className="shrink-0 rounded-lg overflow-hidden border border-blue-300 hover:ring-2 hover:ring-blue-500"
                                >
                                  <img
                                    src={o.delivery_photo_data}
                                    alt="Foto entrega"
                                    loading="lazy"
                                    decoding="async"
                                    className="w-16 h-16 object-cover"
                                  />
                                </button>
                              )}
                              {o.delivery_signature_data && (
                                <div className="flex flex-col items-center">
                                  <img
                                    src={o.delivery_signature_data}
                                    alt="Assinatura digital"
                                    loading="lazy"
                                    decoding="async"
                                    className="h-16 w-28 rounded-lg object-contain bg-white border border-blue-300 p-0.5"
                                  />
                                  <span className="text-[10px] font-semibold text-blue-700 dark:text-blue-300 mt-0.5">
                                    Assinatura
                                  </span>
                                </div>
                              )}
                              <div className="text-xs">
                                <div className="font-semibold text-blue-800 dark:text-blue-300">
                                  Recebido por: {o.receiver_name || '—'}
                                  {o.courier_name ? ` · Entregue por: ${o.courier_name}` : ''}
                                </div>
                                <div className="text-zinc-500">
                                  Entregue em {formatDateTime(o.delivered_at)}
                                </div>
                              </div>
                            </div>
                            {o.courier_rating != null && o.courier_rating > 0 && (
                              <div className="text-xs rounded-lg bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 px-3 py-1.5 text-amber-900 dark:text-amber-200">
                                <div className="font-bold">
                                  Avaliação: {'★'.repeat(o.courier_rating)}{'☆'.repeat(Math.max(0, 5 - o.courier_rating))} ({o.courier_rating}/5)
                                </div>
                                {o.courier_rating_comment && (
                                  <div className="italic mt-0.5">"{o.courier_rating_comment}"</div>
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {o.status !== 'waiting' && o.status !== 'cancelled' && !o.courier_id && (() => {
                          const currentSavedName =
                            o.courier_name && o.courier_name !== 'Central (WhatsApp / Externo)'
                              ? o.courier_name
                              : '';
                          const draftCourier =
                            courierDraftByOrderId[o.id] !== undefined
                              ? courierDraftByOrderId[o.id]
                              : currentSavedName;
                          const hasUnsavedCourier =
                            courierDraftByOrderId[o.id] !== undefined &&
                            courierDraftByOrderId[o.id].trim() !== currentSavedName.trim();
                          return (
                            <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 flex flex-col sm:flex-row sm:items-end gap-2.5">
                              <div className="flex-1 min-w-0">
                                <label className="flex items-center gap-1.5 text-xs font-bold text-emerald-900 dark:text-emerald-200 mb-1">
                                  <span className="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-600 shrink-0" />
                                  Motoboy Designado
                                  {hasUnsavedCourier && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                                      Não salvo
                                    </span>
                                  )}
                                </label>
                                <input
                                  type="text"
                                  maxLength={100}
                                  value={draftCourier}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setCourierDraftByOrderId((prev) => ({ ...prev, [o.id]: val }));
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleSaveOrderCourierName(o);
                                    }
                                  }}
                                  placeholder="Digite o nome do motoboy que está realizando a corrida..."
                                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                />
                              </div>
                              <button
                                type="button"
                                disabled={savingCourierOrderId === o.id}
                                onClick={() => void handleSaveOrderCourierName(o)}
                                className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors disabled:opacity-50 shrink-0 ${
                                  hasUnsavedCourier
                                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                                    : 'border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-zinc-900 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/40'
                                }`}
                              >
                                <Check className="w-3.5 h-3.5" />
                                {savingCourierOrderId === o.id ? 'Salvando...' : 'Salvar Motoboy'}
                              </button>
                            </div>
                          );
                        })()}

                        {o.status !== 'cancelled' && (() => {
                          const draft = proofDraftByOrderId[o.id];
                          const draftReceiver =
                            draft?.receiver_name !== undefined
                              ? draft.receiver_name
                              : o.receiver_name || '';
                          const draftPhoto =
                            draft?.delivery_photo_data !== undefined
                              ? draft.delivery_photo_data
                              : o.delivery_photo_data || null;
                          const hasUnsavedProof =
                            (draft?.receiver_name !== undefined &&
                              draft.receiver_name.trim() !== (o.receiver_name || '').trim()) ||
                            (draft?.delivery_photo_data !== undefined &&
                              (draft.delivery_photo_data || null) !== (o.delivery_photo_data || null));

                          return (
                            <div
                              onPaste={(e) => {
                                const imgFile = extractImageFileFromClipboardEvent(e);
                                if (imgFile) {
                                  e.preventDefault();
                                  void setOrderProofPhotoFromFile(o.id, imgFile);
                                }
                              }}
                              onDragOver={(e) => e.preventDefault()}
                              onDrop={(e: DragEvent<HTMLDivElement>) => {
                                const f = e.dataTransfer?.files?.[0];
                                if (f && f.type.startsWith('image/')) {
                                  e.preventDefault();
                                  void setOrderProofPhotoFromFile(o.id, f);
                                }
                              }}
                              className="rounded-xl border border-zinc-200 dark:border-zinc-700/80 bg-zinc-50/90 dark:bg-zinc-950/60 p-3 space-y-2.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-xs font-bold text-purple-900 dark:text-purple-300">
                                  <Camera className="w-3.5 h-3.5 text-orange-600" />
                                  <span>Comprovante da Entrega (Foto + Recebedor)</span>
                                  {hasUnsavedProof && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                                      Não salvo
                                    </span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  disabled={savingProofOrderId === o.id}
                                  onClick={() => handleSaveOrderProof(o)}
                                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition-colors disabled:opacity-50 ${
                                    hasUnsavedProof
                                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                                      : 'border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                  }`}
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  {savingProofOrderId === o.id ? 'Salvando...' : 'Salvar Comprovante'}
                                </button>
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div>
                                  <label className="block text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                                    Nome da pessoa que recebeu a encomenda
                                  </label>
                                  <input
                                    type="text"
                                    maxLength={120}
                                    value={draftReceiver}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setProofDraftByOrderId((prev) => ({
                                        ...prev,
                                        [o.id]: { ...prev[o.id], receiver_name: val },
                                      }));
                                    }}
                                    placeholder="Ex: Maria (recepção / portaria)"
                                    className="w-full px-3 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
                                  />
                                </div>

                                <div>
                                  <label className="block text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                                    Foto da entrega (anexar ou colar com Ctrl+V)
                                  </label>
                                  <div className="flex flex-wrap items-center gap-2">
                                    {draftPhoto && (
                                      <button
                                        type="button"
                                        onClick={() => setPreviewPhotoUrl(draftPhoto)}
                                        title="Ampliar foto"
                                        className="shrink-0 rounded-lg overflow-hidden border border-blue-300 dark:border-blue-700 hover:ring-2 hover:ring-blue-500"
                                      >
                                        <img
                                          src={draftPhoto}
                                          alt="Prévia comprovante"
                                          className="w-10 h-10 object-cover"
                                        />
                                      </button>
                                    )}

                                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-blue-300 dark:border-blue-700 bg-white dark:bg-zinc-900 text-blue-700 dark:text-blue-300 text-xs font-semibold cursor-pointer hover:bg-blue-50 dark:hover:bg-blue-950/40">
                                      <ImageIcon className="w-3.5 h-3.5" />
                                      {draftPhoto ? 'Trocar foto' : 'Anexar foto'}
                                      <input
                                        type="file"
                                        accept="image/*"
                                        onChange={(e: ChangeEvent<HTMLInputElement>) => {
                                          const f = e.target.files?.[0];
                                          e.target.value = '';
                                          if (f) void setOrderProofPhotoFromFile(o.id, f);
                                        }}
                                        className="hidden"
                                      />
                                    </label>

                                    <button
                                      type="button"
                                      onClick={() => void handlePasteClipboardButtonForOrder(o.id)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 bg-white dark:bg-zinc-900 text-purple-800 dark:text-purple-300 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                                    >
                                      <ClipboardPaste className="w-3.5 h-3.5" />
                                      Colar
                                    </button>

                                    <div
                                      contentEditable
                                      suppressContentEditableWarning
                                      role="textbox"
                                      aria-label="Área para colar foto da entrega"
                                      onInput={(e) => {
                                        e.currentTarget.textContent = '';
                                      }}
                                      className="relative flex-1 min-w-[130px] h-8 rounded-lg border border-dashed border-purple-300 dark:border-purple-700 bg-white/80 dark:bg-zinc-900 px-2.5 flex items-center text-[11px] text-zinc-500 dark:text-zinc-400 cursor-text focus:outline-none focus:ring-2 focus:ring-purple-500 overflow-hidden"
                                    >
                                      <span className="pointer-events-none select-none truncate">
                                        Cole aqui (Ctrl+V / segure)
                                      </span>
                                    </div>

                                    {draftPhoto && (
                                      <button
                                        type="button"
                                        title="Remover foto"
                                        onClick={() =>
                                          setProofDraftByOrderId((prev) => ({
                                            ...prev,
                                            [o.id]: { ...prev[o.id], delivery_photo_data: null },
                                          }))
                                        }
                                        className="p-1.5 rounded-lg border border-red-200 dark:border-red-800 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })()}

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800">
                          {o.status === 'waiting' && (
                            <button
                              type="button"
                              disabled={acceptingOrderId === o.id}
                              onClick={() => handleAdminAcceptOrder(o)}
                              title="Aceita a corrida na Central (para enviar pelo WhatsApp a quem não tem o app) e encerra a chamada aos motoboys"
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-60"
                            >
                              <Check className="w-4 h-4" />
                              {acceptingOrderId === o.id ? 'Aceitando...' : 'Aceitar na Central'}
                            </button>
                          )}

                          {o.status !== 'delivered' && o.status !== 'cancelled' && (
                            <button
                              type="button"
                              onClick={() => openDeliverOrderModal(o)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors"
                            >
                              <CheckCircle2 className="w-4 h-4" />
                              Dar Baixa / Marcar Entregue
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleCopyOrderData(o)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 text-xs font-semibold hover:bg-zinc-50 dark:hover:bg-zinc-800"
                          >
                            {copiedOrderId === o.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            {copiedOrderId === o.id ? 'Copiado!' : 'Copiar Dados'}
                          </button>

                          <button
                            type="button"
                            disabled={creatingTrackOrderId === o.id}
                            onClick={() => handleCopyTrackingLink(o)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-300 dark:border-sky-700 text-sky-800 dark:text-sky-300 text-xs font-semibold hover:bg-sky-50 dark:hover:bg-sky-950/40 disabled:opacity-50"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                            {creatingTrackOrderId === o.id
                              ? 'Gerando...'
                              : trackTokensByOrderId[o.id] || o.tracking_token
                              ? 'Copiar Rastreio'
                              : 'Link Rastreio'}
                          </button>

                          <div className="relative">
                            <button
                              type="button"
                              onClick={async () => {
                                if (openWaMenuOrderId === o.id) {
                                  setOpenWaMenuOrderId(null);
                                  return;
                                }
                                setOpenWaMenuOrderId(o.id);
                                if (!trackTokensByOrderId[o.id] && !o.tracking_token) {
                                  await ensureOrderTrackingToken(o);
                                }
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                              WhatsApp
                            </button>
                            {openWaMenuOrderId === o.id && (
                              <div className="absolute right-0 bottom-full mb-1.5 z-30 w-52 rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-xl p-1.5 space-y-1 text-xs">
                                {creatingTrackOrderId === o.id && (
                                  <div className="px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                                    Gerando link ao vivo...
                                  </div>
                                )}
                                <a
                                  href={buildOrderWhatsAppHref(o, 'status')}
                                  target="superexpress_whatsapp"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    setOpenWaMenuOrderId(null);
                                    openWhatsAppSingleWindow(buildOrderWhatsAppHref(o, 'status'));
                                  }}
                                  className="block px-2.5 py-2 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-zinc-800 dark:text-zinc-100 font-semibold"
                                >
                                  Status + Link ao vivo
                                </a>
                                <a
                                  href={buildOrderWhatsAppHref(o, 'pix')}
                                  target="superexpress_whatsapp"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    setOpenWaMenuOrderId(null);
                                    openWhatsAppSingleWindow(buildOrderWhatsAppHref(o, 'pix'));
                                  }}
                                  className="block px-2.5 py-2 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-zinc-800 dark:text-zinc-100 font-semibold"
                                >
                                  Enviar valor / PIX
                                </a>
                                <a
                                  href={buildOrderWhatsAppHref(o, 'delivered')}
                                  target="superexpress_whatsapp"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    setOpenWaMenuOrderId(null);
                                    openWhatsAppSingleWindow(buildOrderWhatsAppHref(o, 'delivered'));
                                  }}
                                  className="block px-2.5 py-2 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-zinc-800 dark:text-zinc-100 font-semibold"
                                >
                                  Confirmar entrega
                                </a>
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => openEditOrderModal(o)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 text-xs font-semibold hover:bg-amber-50 dark:hover:bg-amber-950/40"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            Editar Valor / Info
                          </button>

                          <button
                            type="button"
                            onClick={() => openPinOrderModal(o, 'delivery')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-300 dark:border-blue-700 bg-blue-50/70 dark:bg-blue-950/40 text-blue-800 dark:text-blue-200 text-xs font-semibold hover:bg-blue-100 dark:hover:bg-blue-900/50"
                          >
                            <MapPin className="w-3.5 h-3.5" />
                            Ajustar Pino / Mapa
                          </button>

                          {o.status !== 'cancelled' &&
                            o.is_paid !== 1 &&
                            o.pix_payment_status !== 'paid' && (
                              <button
                                type="button"
                                onClick={() => handleMarkOrderPaid(o.id)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                              >
                                <Check className="w-3.5 h-3.5" />
                                Marcar Pago
                              </button>
                            )}

                          <button
                            type="button"
                            onClick={() => void handleShareOrderWhatsApp(o)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-xs font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                            Compartilhar no WhatsApp
                          </button>

                          {/* Botão Com Retorno sempre visível para a Central (travado quando Pago) */}
                          <button
                            type="button"
                            disabled={o.is_paid === 1 || o.pix_payment_status === 'paid'}
                            title={
                              o.is_paid === 1 || o.pix_payment_status === 'paid'
                                ? 'Corrida já está Paga — valor travado'
                                : undefined
                            }
                            onClick={() => handleToggleReturn(o.id)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                              o.has_return === 1
                                ? 'bg-purple-700 border-purple-700 text-white'
                                : 'border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 hover:bg-purple-50 dark:hover:bg-purple-950/40'
                            }`}
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            {o.has_return === 1 ? 'Com Retorno ✓' : 'Com Retorno'}
                          </button>

                          {o.status === 'waiting' && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleReactivateAlert(o.id)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-300 dark:border-blue-700 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-50 dark:hover:bg-blue-950/40"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                Reativar aviso
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setAssignCourierSearch('');
                                  setAssignModalOrder(o);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-600 text-white text-xs font-semibold hover:bg-orange-700"
                              >
                                <UserCheck className="w-3.5 h-3.5" />
                                Designar Motoboy
                              </button>
                            </>
                          )}

                          {o.status === 'waiting' && (
                            <button
                              type="button"
                              disabled={quickCancellingOrderId === o.id}
                              onClick={() => handleQuickCancelOrder(o)}
                              title="Cancela imediatamente a corrida e interrompe todos os alertas sonoros nos celulares"
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-60"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              {quickCancellingOrderId === o.id ? 'Cancelando...' : 'Cancelar Rápido'}
                            </button>
                          )}

                          {o.status !== 'waiting' && o.status !== 'delivered' && o.status !== 'cancelled' && (
                            <button
                              type="button"
                              onClick={() => {
                                setCancelOrderReason('');
                                setCancelOrderModal(o);
                              }}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-sm transition-colors"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              Cancelar Corrida
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setConfirmDeleteOrder(o)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Excluir
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

        {/* SECTION: MANUAL ORDER (with Selecionar Cliente / Número do Cliente + auto-fill + Info Motoboy) */}
        {section === 'manual_order' && (
          <form
            noValidate
            onSubmit={handleCreateManualOrder}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 pb-4">
              <div>
                <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300">
                  Cadastrar Corrida Manual
                </h2>
                <p className="text-xs text-blue-700 dark:text-blue-300 mt-0.5">
                  Selecione um cliente para preencher telefone, endereço e forma de pagamento automaticamente.
                </p>
              </div>

              <div className="flex flex-wrap gap-3">
                <div className="sm:w-72">
                  <label className="block text-xs font-semibold text-purple-800 dark:text-purple-300 mb-1">
                    Selecionar Cliente Cadastrado
                  </label>
                  <SearchableSelect
                    value={manualLinkedClientId ? String(manualLinkedClientId) : ''}
                    onChange={(val) => {
                      const cid = Number(val);
                      const matched = approvedClients.find((c) => c.id === cid);
                      if (matched) {
                        populateManualFromClient(matched);
                      } else {
                        setManualLinkedClientId(null);
                        setManualPriceManualOverride(false);
                      }
                    }}
                    placeholder="Digite o nome, código ou telefone..."
                    emptyLabel="Avulso / Digitar dados..."
                    emptySearchText="Nenhum cliente encontrado."
                    inputClassName="border-purple-400 dark:border-purple-700 bg-purple-50/40 dark:bg-zinc-950"
                    options={[
                      {
                        value: '',
                        label: 'Avulso / Digitar dados...',
                        keywords: 'avulso novo digitar',
                      },
                      ...approvedClients.map((c) => ({
                        value: String(c.id),
                        label: `${c.full_name} (${c.registration_number})`,
                        sublabel: [c.neighborhood, c.phone].filter(Boolean).join(' · ') || undefined,
                        keywords: `${c.full_name} ${c.registration_number} ${c.phone || ''} ${c.neighborhood || ''} ${c.address || ''}`,
                      })),
                    ]}
                  />
                </div>

                {/* Número do Cliente field */}
                <div className="sm:w-44">
                  <label className="block text-xs font-semibold text-purple-800 dark:text-purple-300 mb-1">
                    Número do Cliente
                  </label>
                  <input
                    type="text"
                    value={manualRegNum}
                    onChange={(e) => handleLookupRegNumber(e.target.value)}
                    placeholder="Ex: CLI-001"
                    className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-purple-400 dark:border-purple-700 bg-purple-50/40 dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                {(() => {
                  const lc = manualLinkedClientId
                    ? approvedClients.find((c) => c.id === manualLinkedClientId)
                    : null;
                  const lz = lc?.assigned_zone_id
                    ? zones.find((z) => z.id === lc.assigned_zone_id)
                    : null;
                  if (manualLinkedClientId && lz) {
                    return (
                      <div className="flex items-end pb-1">
                        <span className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-xs font-bold text-emerald-800 dark:text-emerald-200">
                          Tabela vinculada: {lz.name}
                        </span>
                      </div>
                    );
                  }
                  return (
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="sm:w-60">
                        <label className="block text-xs font-semibold text-purple-800 dark:text-purple-300 mb-1">
                          {manualLinkedClientId ? 'Tabela de Preço (Selecionar)' : 'Tabela de Preço (Avulso)'}
                        </label>
                        <SearchableSelect
                          value={manualAvulsoZoneId}
                          onChange={(val) => {
                            setManualAvulsoZoneId(val);
                            setManualPriceManualOverride(false);
                          }}
                          placeholder="Buscar tabela de preço..."
                          emptyLabel="Sem tabela (KM / Padrão)"
                          emptySearchText="Nenhuma tabela encontrada."
                          options={[
                            { value: '', label: 'Sem tabela (KM / Padrão)', keywords: 'sem tabela km padrao' },
                            ...zones.map((z) => ({
                              value: String(z.id),
                              label: z.name,
                              keywords: `${z.name} ${z.description || ''}`,
                            })),
                          ]}
                        />
                      </div>
                      {manualLinkedClientId && !lz && (
                        <span className="inline-flex items-center px-2.5 py-1.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 text-xs font-bold text-red-700 dark:text-red-300 mb-0.5">
                          Cliente sem tabela vinculada na ficha!
                        </span>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Nome do Cliente *</label>
                <input
                  type="text"
                  value={manualClientName}
                  onChange={(e) => {
                    setManualClientName(e.target.value);
                    if (manualFormError) setManualFormError('');
                  }}
                  placeholder="Nome do cliente ou empresa"
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Telefone</label>
                <input
                  type="text"
                  value={manualClientPhone}
                  onChange={(e) => setManualClientPhone(maskPhone(e.target.value))}
                  placeholder="(41) 99999-1234"
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Forma de Pagamento</label>
                <SearchableSelect
                  value={manualPaymentMethod}
                  onChange={(val) => setManualPaymentMethod(val as PaymentMethod)}
                  placeholder="Buscar forma de pagamento..."
                  allowClear={false}
                  options={[
                    { value: 'a_vista', label: 'À Vista' },
                    { value: 'dinheiro', label: 'Dinheiro' },
                    { value: 'pix', label: 'Pix' },
                    { value: 'bloco_semanal', label: 'Semanal', keywords: 'bloco semanal' },
                    { value: 'bloco_quinzenal', label: 'Quinzenal', keywords: 'bloco quinzenal' },
                    { value: 'bloco_mensal', label: 'Mensal', keywords: 'bloco mensal' },
                  ]}
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Valor da Corrida (R$) *</label>
                <input
                  type="text"
                  value={manualPrice}
                  onChange={(e) => {
                    setManualPrice(e.target.value);
                    setManualPriceManualOverride(true);
                    if (manualFormError) setManualFormError('');
                  }}
                  placeholder="Ex: 24,00"
                  className="w-full px-3.5 py-2 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
                {manualQuote && (
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[11px] text-blue-700 dark:text-blue-300">
                    <span>
                      {manualQuote.missingClientZone
                        ? 'Sem tabela vinculada (padrão/KM):'
                        : manualQuote.pricingRule === 'out_of_table_km' && manualQuote.distanceKm
                        ? `KM (${manualQuote.distanceKm.toFixed(2)} km × ${formatCurrency(manualQuote.kmRate || 2.25)}):`
                        : manualQuote.zoneName
                        ? `Tabela (${manualQuote.zoneName}):`
                        : 'Sugestão:'}{' '}
                      <strong>{formatCurrency(manualQuote.totalAmount)}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setManualPriceManualOverride(false);
                        setManualPrice(manualQuote.totalAmount.toFixed(2).replace('.', ','));
                      }}
                      className="px-1.5 py-0.5 rounded bg-orange-600 hover:bg-orange-700 text-white font-bold"
                    >
                      {manualPriceManualOverride ? 'Voltar p/ Tabela' : 'Usar'}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <AddressPicker
              label="Endereço de Coleta *"
              value={manualPickup}
              onChange={(val) => {
                setManualPickup(val);
                setSavedPickupPinMsg('');
                if (val) setManualPickupText(val.address);
                if (manualFormError) setManualFormError('');
              }}
              onQueryTextChange={(txt) => {
                setManualPickupText(txt);
                if (manualFormError) setManualFormError('');
              }}
              allowTypedAddress
            />

            <AddressPicker
              label="Endereço de Entrega *"
              value={manualDelivery}
              onChange={(val) => {
                setManualDelivery(val);
                if (val) setManualDeliveryText(val.address);
                if (manualFormError) setManualFormError('');
              }}
              onQueryTextChange={(txt) => {
                setManualDeliveryText(txt);
                if (manualFormError) setManualFormError('');
              }}
              allowTypedAddress
            />

            {(manualPickup || manualDelivery) && (() => {
              const isGenericCoord = (addr: SelectedAddressValue | null) => {
                if (!addr) return false;
                const nb = (addr.neighborhood || '').trim().toLowerCase();
                const isGenericCentro =
                  (Math.abs(addr.lat - -25.4284) < 0.0003 && Math.abs(addr.lng - -49.2733) < 0.0003) ||
                  (Math.abs(addr.lat - -25.4372) < 0.0003 && Math.abs(addr.lng - -49.27) < 0.0003);
                const isGenericBatel =
                  Math.abs(addr.lat - -25.4422) < 0.0003 && Math.abs(addr.lng - -49.2845) < 0.0003;
                if (isGenericCentro && nb !== 'centro') return true;
                if (isGenericBatel && nb !== 'batel') return true;
                return false;
              };
              const pickupLooksGeneric = isGenericCoord(manualPickup);
              const deliveryLooksGeneric = isGenericCoord(manualDelivery);
              const liveStraightKm =
                manualPickup && manualDelivery
                  ? Number(
                      haversineKm(
                        manualPickup.lat,
                        manualPickup.lng,
                        manualDelivery.lat,
                        manualDelivery.lng
                      ).toFixed(2)
                    )
                  : null;
              return (
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900/60 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-zinc-800 dark:text-zinc-100">
                      <MapPin className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span>Conferir e ajustar pinos no mapa</span>
                    </div>
                    {liveStraightKm !== null && (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-purple-100 dark:bg-purple-950/70 text-purple-900 dark:text-purple-200 text-xs font-bold tabular-nums">
                        <Navigation className="w-3.5 h-3.5" />
                        {loadingManualDistance
                          ? 'Calculando distância...'
                          : manualRouteDistance
                          ? `${manualRouteDistance.distanceKm.toFixed(2).replace('.', ',')} km ${
                              manualRouteDistance.source === 'osrm' ? '(rota)' : '(linha reta)'
                            }`
                          : `${liveStraightKm.toFixed(2).replace('.', ',')} km (aprox.)`}
                      </div>
                    )}
                  </div>

                  {(pickupLooksGeneric || deliveryLooksGeneric) && (
                    <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-200">
                      Atenção: o OpenStreetMap retornou um ponto aproximado no Centro para{' '}
                      <strong>
                        {pickupLooksGeneric && deliveryLooksGeneric
                          ? 'Coleta e Entrega'
                          : pickupLooksGeneric
                          ? 'a Coleta'
                          : 'a Entrega'}
                      </strong>
                      . Arraste o pino ou clique no local exato no mapa abaixo.
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setManualActiveMapPin('pickup')}
                        disabled={!manualPickup}
                        className={`px-2.5 py-1 rounded-md font-semibold border transition-colors ${
                          manualActiveMapPin === 'pickup'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                        } disabled:opacity-40`}
                      >
                        C · Ajustar Coleta
                      </button>
                      <button
                        type="button"
                        onClick={() => setManualActiveMapPin('delivery')}
                        disabled={!manualDelivery}
                        className={`px-2.5 py-1 rounded-md font-semibold border transition-colors ${
                          manualActiveMapPin === 'delivery'
                            ? 'bg-orange-600 text-white border-orange-600'
                            : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700'
                        } disabled:opacity-40`}
                      >
                        E · Ajustar Entrega
                      </button>
                    </div>
                    {manualPickup && (
                      <button
                        type="button"
                        disabled={savingPickupPin}
                        onClick={async () => {
                          if (!manualPickup) return;
                          setSavingPickupPin(true);
                          setSavedPickupPinMsg('');
                          try {
                            await apiFetch('/api/geocode/override', {
                              method: 'POST',
                              body: JSON.stringify({
                                street: manualPickup.address,
                                neighborhood: manualPickup.neighborhood || 'Centro',
                                city: manualPickup.city || 'Curitiba',
                                cep: manualPickup.cep || '',
                                lat: manualPickup.lat,
                                lng: manualPickup.lng,
                              }),
                            });
                            setSavedPickupPinMsg('Ponto exato da coleta salvo para próximas corridas.');
                          } catch {
                            setSavedPickupPinMsg('Ponto ajustado para esta corrida.');
                          } finally {
                            setSavingPickupPin(false);
                          }
                        }}
                        className="px-2.5 py-1 rounded-md font-semibold bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 disabled:opacity-50"
                      >
                        {savingPickupPin ? 'Salvando...' : 'Salvar ponto exato da coleta'}
                      </button>
                    )}
                  </div>

                  <OsmMap
                    mode="preview"
                    heightClass="h-56"
                    pickupLat={manualPickup?.lat ?? null}
                    pickupLng={manualPickup?.lng ?? null}
                    pickupLabel={manualPickup ? `Coleta: ${manualPickup.address}` : 'Coleta'}
                    deliveryLat={manualDelivery?.lat ?? null}
                    deliveryLng={manualDelivery?.lng ?? null}
                    deliveryLabel={manualDelivery ? `Entrega: ${manualDelivery.address}` : 'Entrega'}
                    activePin={manualActiveMapPin}
                    fitKey={`${manualPickup?.address || ''}|${manualDelivery?.address || ''}`}
                    onMovePickup={
                      manualPickup
                        ? (lat, lng) => {
                            setSavedPickupPinMsg('');
                            setManualPickup((prev) => (prev ? { ...prev, lat, lng, confirmed: true } : prev));
                          }
                        : undefined
                    }
                    onMoveDelivery={
                      manualDelivery
                        ? (lat, lng) => {
                            setManualDelivery((prev) => (prev ? { ...prev, lat, lng, confirmed: true } : prev));
                          }
                        : undefined
                    }
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                    <span>
                      Arraste os pinos <strong>C</strong> (Coleta) / <strong>E</strong> (Entrega) ou clique no mapa para reposicionar.
                    </span>
                    {savedPickupPinMsg && (
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                        {savedPickupPinMsg}
                      </span>
                    )}
                  </div>
                </div>
              );
            })()}

            <div className="flex flex-wrap gap-4">
              <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={manualHasReturn}
                  onChange={(e) => setManualHasReturn(e.target.checked)}
                  className="accent-orange-600"
                />
                Ida e Volta (Retorno)
              </label>
              <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={manualIsFull}
                  onChange={(e) => setManualIsFull(e.target.checked)}
                  className="accent-purple-700"
                />
                Corrida FULL (Prioritária)
              </label>
              <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={manualIsScheduled}
                  onChange={(e) => {
                    setManualIsScheduled(e.target.checked);
                    if (manualFormError) setManualFormError('');
                  }}
                  className="accent-blue-600"
                />
                <CalendarClock className="w-4 h-4 text-blue-600" />
                Agendar Corrida
              </label>
            </div>

            {manualIsScheduled && (
              <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 p-3 grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <input
                  type="datetime-local"
                  min={getLocalDatetimeMin()}
                  value={manualScheduledFor}
                  onChange={(e) => {
                    setManualScheduledFor(e.target.value);
                    if (manualFormError) setManualFormError('');
                  }}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-blue-300 dark:border-blue-700 bg-white dark:bg-zinc-950"
                />
                <span className="text-xs text-blue-700 dark:text-blue-300">
                  Avisa 1h, 40min e 20min antes e abre automaticamente no horário marcado.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-semibold text-amber-800 dark:text-amber-300 mb-1">
                  Informações para o motoboy (destaque piscando antes de aceitar)
                </label>
                <input
                  type="text"
                  value={manualCourierInstructions}
                  onChange={(e) => setManualCourierInstructions(e.target.value)}
                  placeholder="Ex: Cliente paga R$16,00 na entrega / Você recebe R$100,00"
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Observações gerais</label>
                <input
                  type="text"
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  placeholder="Detalhes opcionais"
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>
            </div>

            <div className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/40 dark:bg-indigo-950/20 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-indigo-900 dark:text-indigo-200">
                    Paradas extras na mesma corrida (opcional)
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    O motoboy poderá marcar cada parada concluída e abrir a rota no Waze/Maps.
                  </div>
                </div>
                <button
                  type="button"
                  disabled={manualExtraStops.length >= 15}
                  onClick={() =>
                    setManualExtraStops((prev) => [
                      ...prev,
                      {
                        id: `stop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                        type: 'delivery',
                        address: '',
                        neighborhood: '',
                        city: 'Curitiba',
                        note: '',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shrink-0 disabled:opacity-50"
                >
                  <PlusSquare className="w-3.5 h-3.5" />
                  + Parada
                </button>
              </div>
              {manualExtraStops.length > 0 && (
                <div className="space-y-2">
                  {manualExtraStops.map((stop, idx) => (
                    <div
                      key={stop.id}
                      className="rounded-lg border border-indigo-200/80 dark:border-indigo-800 bg-white dark:bg-zinc-900 p-2.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-indigo-800 dark:text-indigo-300">
                          Parada #{idx + 1}
                        </span>
                        <div className="flex items-center gap-2">
                          <SearchableSelect
                            compact
                            allowClear={false}
                            value={stop.type}
                            onChange={(val) =>
                              setManualExtraStops((prev) =>
                                prev.map((s) =>
                                  s.id === stop.id
                                    ? { ...s, type: val === 'pickup' ? 'pickup' : 'delivery' }
                                    : s
                                )
                              )
                            }
                            placeholder="Tipo..."
                            className="w-32"
                            options={[
                              { value: 'delivery', label: 'Entrega' },
                              { value: 'pickup', label: 'Retirada' },
                            ]}
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setManualExtraStops((prev) => prev.filter((s) => s.id !== stop.id))
                            }
                            className="p-1 rounded text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                            aria-label="Remover parada"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          type="text"
                          value={stop.address}
                          onChange={(e) =>
                            setManualExtraStops((prev) =>
                              prev.map((s) => (s.id === stop.id ? { ...s, address: e.target.value } : s))
                            )
                          }
                          placeholder="Endereço e número"
                          className="sm:col-span-2 px-2.5 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                        />
                        <input
                          type="text"
                          value={stop.neighborhood || ''}
                          onChange={(e) =>
                            setManualExtraStops((prev) =>
                              prev.map((s) =>
                                s.id === stop.id ? { ...s, neighborhood: e.target.value } : s
                              )
                            )
                          }
                          placeholder="Bairro"
                          className="px-2.5 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                        />
                      </div>
                      <input
                        type="text"
                        value={stop.note || ''}
                        onChange={(e) =>
                          setManualExtraStops((prev) =>
                            prev.map((s) => (s.id === stop.id ? { ...s, note: e.target.value } : s))
                          )
                        }
                        placeholder="Observação da parada (opcional)"
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Motoboy responsável{' '}
                <span className="text-xs font-normal text-zinc-500">(opcional)</span>
              </label>
              <SearchableSelect
                value={manualCourierId}
                onChange={(val) => {
                  setManualCourierId(val);
                  if (manualFormError) setManualFormError('');
                }}
                placeholder="Digite o nome, código ou placa do motoboy..."
                emptyLabel="Não informar (deixar em branco)"
                emptySearchText="Nenhum motoboy encontrado."
                options={[
                  {
                    value: '',
                    label: 'Não informar (deixar em branco)',
                    keywords: 'automatico branco nenhum',
                  },
                  ...approvedCouriers.map((c) => ({
                    value: String(c.id),
                    label: `${c.full_name} (${c.registration_number}) — ${c.courier_percent ?? 75}%`,
                    sublabel: `${c.is_online === 1 ? 'Online' : 'Off-line'}${c.plate ? ` · ${c.plate}` : ''}${c.phone ? ` · ${c.phone}` : ''}`,
                    keywords: `${c.full_name} ${c.registration_number} ${c.plate || ''} ${c.phone || ''} ${c.is_online === 1 ? 'online' : 'offline'}`,
                  })),
                ]}
              />
              <p className="text-[11px] text-zinc-500 mt-1">
                Se ficar em branco, o <strong>modo automático</strong> envia prioritariamente para o motoboy preferencial do cliente (se online) ou para o <strong>mais próximo do cliente / indo na mesma direção</strong>, sucessivamente.
              </p>
              {manualLinkedClientId && (() => {
                const lc = users.find((u) => u.id === manualLinkedClientId);
                if (!lc) return null;
                const pref = lc.preferred_courier_id
                  ? approvedCouriers.find((m) => m.id === lc.preferred_courier_id)
                  : null;
                const blockedList = (lc.blocked_courier_ids || [])
                  .map((id) => approvedCouriers.find((m) => m.id === id))
                  .filter((m): m is UserProfile => Boolean(m));
                if (!pref && blockedList.length === 0) return null;
                const chosenIsBlocked =
                  Boolean(manualCourierId) &&
                  (lc.blocked_courier_ids || []).includes(Number(manualCourierId));
                return (
                  <div className="mt-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[11px] space-y-1">
                    {pref && (
                      <div className="text-amber-900 dark:text-amber-200 font-semibold">
                        ★ Preferencial do cliente: {pref.full_name} ({pref.registration_number})
                      </div>
                    )}
                    {blockedList.length > 0 && (
                      <div className="text-red-700 dark:text-red-300 font-semibold">
                        Bloqueados automaticamente neste cliente:{' '}
                        {blockedList.map((m) => m.full_name.split(' ')[0]).join(', ')}
                      </div>
                    )}
                    {chosenIsBlocked && (
                      <div className="text-red-800 dark:text-red-200 font-bold">
                        ⚠ Atenção: você selecionou manualmente um motoboy bloqueado no cadastro deste cliente.
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Opção adicional: Bloquear motoboys específicos para esta corrida */}
            {!manualCourierId && approvedCouriers.length > 0 && (
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Ban className="w-4 h-4 text-red-500 shrink-0" />
                    <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Bloquear motoboys específicos desta corrida{' '}
                      <span className="text-xs font-normal text-zinc-500">(opcional)</span>
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-zinc-600 dark:text-zinc-400">
                      {approvedCouriers.length - manualExcludedCourierIds.length} liberado(s) ·{' '}
                      <strong className={manualExcludedCourierIds.length > 0 ? 'text-red-600 dark:text-red-400' : ''}>
                        {manualExcludedCourierIds.length} bloqueado(s)
                      </strong>
                    </span>
                    {manualExcludedCourierIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setManualExcludedCourierIds([])}
                        className="px-2 py-0.5 rounded border border-zinc-300 dark:border-zinc-700 text-[11px] font-semibold hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                      >
                        Limpar
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Marque quem <strong>NÃO</strong> deve receber o aviso. Se ninguém for marcado, todos os motoboys elegíveis participam normalmente do modo automático.
                </p>
                <input
                  type="text"
                  value={manualExcludeCourierSearch}
                  onChange={(e) => setManualExcludeCourierSearch(e.target.value)}
                  placeholder="Busca rápida de motoboy por nome, código ou placa..."
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
                <div className="flex flex-wrap gap-2 max-h-36 overflow-y-auto pt-1">
                  {approvedCouriers
                    .filter((c) => {
                      const q = manualExcludeCourierSearch.trim().toLowerCase();
                      if (!q) return true;
                      return `${c.full_name} ${c.registration_number} ${c.plate || ''}`
                        .toLowerCase()
                        .includes(q);
                    })
                    .map((c) => {
                      const isBlockedForRide = manualExcludedCourierIds.includes(c.id);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => toggleManualExcludedCourier(c.id)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                            isBlockedForRide
                              ? 'border-red-500 bg-red-600/15 text-red-700 dark:text-red-300 line-through'
                              : 'border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 hover:border-red-400'
                          }`}
                        >
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              c.is_online === 1 ? 'bg-emerald-500' : 'bg-zinc-400'
                            }`}
                            aria-hidden="true"
                          />
                          <span>{c.full_name}</span>
                          {isBlockedForRide && <Ban className="w-3 h-3 text-red-600 dark:text-red-400 shrink-0" />}
                        </button>
                      );
                    })}
                </div>
              </div>
            )}

            <div className="sticky bottom-2 z-30 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/95 dark:bg-zinc-950/95 backdrop-blur p-4 space-y-3 shadow-lg">
              {manualFormError && (
                <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/70 px-3.5 py-2.5 text-sm font-medium text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
                  <span>{manualFormError}</span>
                  <button type="button" onClick={() => setManualFormError('')}>
                    <X className="w-4 h-4 shrink-0" />
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap gap-6 text-sm tabular-nums">
                  <div>
                    <span className="text-zinc-500">Total: </span>
                    <strong className="font-mono">{formatCurrency(parsedManualTotal)}</strong>
                  </div>
                  <div>
                    <span className="text-zinc-500">
                      Motoboy ({manualCourierPercentPreview}%):{' '}
                    </span>
                    <strong className="font-mono text-orange-600 dark:text-orange-400">
                      {formatCurrency(manualCourierShare)}
                    </strong>
                  </div>
                  <div>
                    <span className="text-zinc-500">
                      Casa ({manualHousePercentPreview}%):{' '}
                    </span>
                    <strong className="font-mono text-purple-700 dark:text-purple-300">
                      {formatCurrency(manualHouseShare)}
                    </strong>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={creatingManual}
                    onClick={openManualOrderPreview}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-purple-400 dark:border-purple-600 bg-purple-50 dark:bg-purple-950/40 text-purple-900 dark:text-purple-200 hover:bg-purple-100 dark:hover:bg-purple-900/50 text-sm font-semibold shadow-sm disabled:opacity-60"
                  >
                    <Eye className="w-4 h-4" />
                    Pré-visualizar
                  </button>
                  <button
                    type="submit"
                    disabled={creatingManual}
                    className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold shadow-sm disabled:opacity-60"
                  >
                    {creatingManual ? 'Salvando...' : 'Salvar e enviar para motoboys'}
                  </button>
                  <button
                    type="button"
                    disabled={creatingManual}
                    onClick={() => submitManualOrder(false, true)}
                    className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-sm disabled:opacity-60"
                  >
                    {creatingManual ? 'Salvando...' : 'Salvar e guardar no sistema'}
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}

        {/* SECTION: CLIENTS (with Search by Name or Address + Unique Registration Number + Clickable Full Card) */}
        {section === 'clients' && (
          <div className="space-y-4">
            {pendingClients.length > 0 && (
              <div className="bg-white dark:bg-zinc-900 border border-orange-300 dark:border-orange-800 rounded-2xl p-5 space-y-3">
                <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                  Clientes Aguardando Aprovação ({pendingClients.length})
                </h3>
                <div className="space-y-2">
                  {pendingClients.map((u) => (
                    <div
                      key={u.id}
                      className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div>
                        <div className="text-sm font-semibold">
                          {u.full_name} ({u.registration_number})
                        </div>
                        <div className="text-xs text-zinc-500">
                          Cliente · {u.email} · {u.phone}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => openApprovalModal(u)}
                          className="px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold"
                        >
                          Aprovar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApproval(u.id, 'rejected')}
                          className="px-3 py-1.5 rounded-lg border border-red-300 text-red-600 text-xs font-semibold"
                        >
                          Recusar
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteUser(u)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Excluir
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300">
                  Clientes Cadastrados ({approvedClients.length})
                </h2>
                <div className="relative w-full sm:w-80">
                  <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={clientSearch}
                    onChange={(e) => setClientSearch(e.target.value)}
                    placeholder="Buscar por NOME, ENDEREÇO ou CLI-..."
                    className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>
              </div>

              <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-4 py-3">Nº Cadastro</th>
                      <th className="text-left px-4 py-3">Nome</th>
                      <th className="text-left px-4 py-3">Endereço</th>
                      <th className="text-left px-4 py-3">Telefone</th>
                      <th className="text-left px-4 py-3">Corridas / Valor</th>
                      <th className="text-left px-4 py-3">Pagamento</th>
                      <th className="text-left px-4 py-3">Situação</th>
                      <th className="text-right px-4 py-3">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {filteredClients.map((c) => {
                      const cStats = clientStatsMap.get(c.id) || { count: 0, total: 0 };
                      return (
                      <tr
                        key={c.id}
                        onClick={() => setSelectedPerson(c)}
                        className="hover:bg-orange-50/50 dark:hover:bg-zinc-800/60 cursor-pointer"
                      >
                        <td className="px-4 py-3 font-mono font-bold text-orange-600 dark:text-orange-400">
                          {c.registration_number}
                        </td>
                        <td className="px-4 py-3 font-semibold text-blue-700 dark:text-blue-300">
                          <div>{c.full_name}</div>
                          {(c.preferred_courier_id || (c.blocked_courier_ids && c.blocked_courier_ids.length > 0)) && (
                            <div className="flex flex-wrap gap-1 mt-1 font-normal">
                              {c.preferred_courier_id && (() => {
                                const pref = approvedCouriers.find((m) => m.id === c.preferred_courier_id);
                                return pref ? (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                                    ★ Pref.: {pref.full_name.split(' ')[0]}
                                  </span>
                                ) : null;
                              })()}
                              {c.blocked_courier_ids && c.blocked_courier_ids.length > 0 && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300 text-[10px] font-bold">
                                  {c.blocked_courier_ids.length} bloqueado{c.blocked_courier_ids.length > 1 ? 's' : ''}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-zinc-600 dark:text-zinc-300">
                          {c.address} {c.neighborhood ? `· ${c.neighborhood}` : ''}
                        </td>
                        <td className="px-4 py-3 text-zinc-600 dark:text-zinc-300 tabular-nums">
                          {c.phone}
                        </td>
                        <td className="px-4 py-3 text-xs tabular-nums">
                          <div className="font-bold text-zinc-900 dark:text-white">
                            {cStats.count} corrida{cStats.count === 1 ? '' : 's'}
                          </div>
                          <div className="text-[11px] font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                            {formatCurrency(cStats.total)}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <div>{formatPaymentMethodLabel(c.payment_method)}</div>
                          {isPeriodicPaymentMethod(c.payment_method) && c.payment_due_date && (
                            <div className="text-[11px] text-purple-700 dark:text-purple-300 font-semibold">
                              Venc.: {formatDateBR(c.payment_due_date)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {c.is_blocked === 1 ? (
                            <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 font-bold">
                              Bloqueado
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200 font-bold">
                              Ativo
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div
                            className="inline-flex items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => setConfirmBlockUser(c)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                                c.is_blocked === 1
                                  ? 'bg-blue-600 hover:bg-blue-700 text-white'
                                  : 'border border-red-300 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40'
                              }`}
                            >
                              {c.is_blocked === 1 ? (
                                <>
                                  <Unlock className="w-3 h-3" />
                                  Desbloquear
                                </>
                              ) : (
                                <>
                                  <Ban className="w-3 h-3" />
                                  Bloquear
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteUser(c)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                            >
                              <Trash2 className="w-3 h-3" />
                              Excluir
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* SECTION: COURIERS & APPROVALS */}
        {section === 'couriers' && (
          <div className="space-y-6">
            {pendingUsers.length > 0 && (
              <div className="bg-white dark:bg-zinc-900 border border-orange-300 dark:border-orange-800 rounded-2xl p-5 space-y-3">
                <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                  Pedidos Pendentes de Aprovação ({pendingUsers.length})
                </h3>
                <div className="space-y-2">
                  {pendingUsers.map((u) => (
                    <div
                      key={u.id}
                      className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div>
                        <div className="text-sm font-semibold">
                          {u.full_name} ({u.registration_number})
                        </div>
                        <div className="text-xs text-zinc-500">
                          {u.role === 'courier'
                            ? `Motoboy · ${u.plate ? `Placa ${u.plate}` : 'Sem placa'}`
                            : 'Cliente'}{' '}
                          · {u.email} · {u.phone}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => openApprovalModal(u)}
                          className="px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold"
                        >
                          Aprovar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApproval(u.id, 'rejected')}
                          className="px-3 py-1.5 rounded-lg border border-red-300 text-red-600 text-xs font-semibold"
                        >
                          Recusar
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteUser(u)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Excluir
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300">
                  Motoboys Aprovados ({approvedCouriers.length})
                </h2>
                <input
                  type="text"
                  value={courierSearch}
                  onChange={(e) => setCourierSearch(e.target.value)}
                  placeholder="Buscar motoboy ou placa..."
                  className="w-full sm:w-72 px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-4 py-3">Nº</th>
                      <th className="text-left px-4 py-3">Nome</th>
                      <th className="text-left px-4 py-3">Placa / Moto</th>
                      <th className="text-left px-4 py-3">Telefone</th>
                      <th className="text-left px-4 py-3">% Motoboy / Central</th>
                      <th className="text-left px-4 py-3">Status</th>
                      <th className="text-right px-4 py-3">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {filteredCouriers.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => setSelectedPerson(c)}
                        className="hover:bg-orange-50/50 dark:hover:bg-zinc-800/60 cursor-pointer"
                      >
                        <td className="px-4 py-3 font-mono font-bold text-orange-600 dark:text-orange-400">{c.registration_number}</td>
                        <td className="px-4 py-3 font-semibold text-blue-700 dark:text-blue-300">{c.full_name}</td>
                        <td className="px-4 py-3 text-zinc-600 dark:text-zinc-300">
                          {c.plate} {c.vehicle_model ? `· ${c.vehicle_model}` : ''}
                        </td>
                        <td className="px-4 py-3 tabular-nums">{c.phone}</td>
                        <td className="px-4 py-3 text-xs font-mono font-semibold whitespace-nowrap tabular-nums">
                          <span className="text-orange-600 dark:text-orange-400">{c.courier_percent ?? 75}%</span>
                          <span className="text-zinc-400"> / </span>
                          <span className="text-purple-700 dark:text-purple-300">{c.admin_percent ?? 25}%</span>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {c.is_blocked === 1 ? (
                            <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 font-bold">
                              Bloqueado
                            </span>
                          ) : (
                            <div className="space-y-0.5">
                              <div className="font-bold">
                                {c.is_online !== 1
                                  ? '🔴 Desconectado'
                                  : activeCourierIds.has(c.id)
                                  ? '🟡 Ocupado'
                                  : '🟢 Disponível'}
                              </div>
                              {c.battery_level != null && (
                                <div
                                  title={
                                    c.battery_updated_at
                                      ? `Atualizada em ${formatDateTime(c.battery_updated_at)}`
                                      : undefined
                                  }
                                  className={`font-mono font-bold ${
                                    c.battery_level <= 15
                                      ? 'text-red-600'
                                      : c.battery_level <= 30
                                      ? 'text-amber-500'
                                      : 'text-emerald-600'
                                  }`}
                                >
                                  🔋 {c.battery_level}%
                                  {c.battery_updated_at && (
                                    <span className="text-[10px] font-normal text-zinc-400 ml-1">
                                      ({formatShortTimeOrDate(c.battery_updated_at)})
                                    </span>
                                  )}
                                </div>
                              )}
                              {c.online_status_changed_at && (
                                <div className="text-zinc-400 text-[11px]">
                                  ({formatDateTime(c.online_status_changed_at)})
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div
                            className="inline-flex items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => setConfirmBlockUser(c)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                                c.is_blocked === 1
                                  ? 'bg-blue-600 hover:bg-blue-700 text-white'
                                  : 'border border-red-300 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40'
                              }`}
                            >
                              {c.is_blocked === 1 ? (
                                <>
                                  <Unlock className="w-3 h-3" />
                                  Desbloquear
                                </>
                              ) : (
                                <>
                                  <Ban className="w-3 h-3" />
                                  Bloquear
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteUser(c)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                            >
                              <Trash2 className="w-3 h-3" />
                              Excluir
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* SECTION: CLIENT REPORT & MANUAL PIX CONFIRMATION */}
        {section === 'finance' && (
          <div className="space-y-6">
            {/* Manual PIX Awaiting Confirmation */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                Pagamentos PIX Aguardando Confirmação ({pixAwaitingOrders.length})
              </h3>
              {pixAwaitingOrders.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  Nenhum comprovante PIX aguardando conferência manual no momento.
                </p>
              ) : (
                <div className="space-y-3">
                  {pixAwaitingOrders.map((o) => (
                    <div
                      key={o.id}
                      className="rounded-xl border border-blue-300 dark:border-blue-800 bg-blue-50/50 dark:bg-blue-950/30 p-4 flex flex-wrap items-start justify-between gap-4"
                    >
                      <div className="space-y-1.5 text-sm">
                        <div className="font-mono font-bold text-purple-900 dark:text-purple-300">
                          {o.order_code} · {o.client_name} · {formatCurrency(o.total_amount)}
                        </div>
                        <div className="text-xs">
                          <strong>Precisa de NF?</strong>{' '}
                          {o.pix_needs_invoice === 1 ? 'SIM (CNPJ)' : 'NÃO (Telefone)'} ·{' '}
                          <strong>Chave usada:</strong> <span className="font-mono">{o.pix_key_used}</span>
                        </div>
                        {o.pix_proof_text && (
                          <div className="text-xs bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded p-2 font-mono">
                            {o.pix_proof_text}
                          </div>
                        )}
                        {o.pix_proof_image && (
                          <img
                            src={o.pix_proof_image}
                            alt="Comprovante PIX"
                            className="h-32 rounded-lg border border-zinc-200 object-cover mt-1"
                          />
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => handlePixDecision(o.id, 'confirm')}
                          className="inline-flex items-center gap-1 px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                        >
                          <Check className="w-4 h-4" />
                          CONFIRMAR PAGAMENTO
                        </button>
                        <button
                          type="button"
                          onClick={() => handlePixDecision(o.id, 'reject')}
                          className="inline-flex items-center gap-1 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold"
                        >
                          <X className="w-4 h-4" />
                          NÃO RECEBI
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Client Financial Report */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                  Relatório Financeiro por Cliente
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const rows = approvedClients.map((c) => {
                        const cOrders = orders.filter((o) => o.client_id === c.id);
                        const billed = cOrders
                          .filter((o) => o.status !== 'cancelled' || Number(o.cancel_fee || 0) > 0)
                          .reduce(
                            (acc, o) =>
                              acc +
                              (o.status === 'cancelled'
                                ? Number(o.cancel_fee || 0)
                                : Number(o.total_amount || 0)),
                            0
                          );
                        const pixPaid = cOrders
                          .filter((o) => (o.pix_payment_status === 'paid' || o.is_paid === 1) && o.status !== 'cancelled')
                          .reduce((acc, o) => acc + Number(o.total_amount || 0), 0);
                        const manualPaid = payments
                          .filter((p) => p.client_id === c.id)
                          .reduce((acc, p) => acc + Number(p.amount || 0), 0);
                        const paid = pixPaid + manualPaid;
                        const bal = Math.max(0, Number((billed - paid).toFixed(2)));
                        return [
                          c.registration_number,
                          c.full_name,
                          formatClientPaymentSummary(c.payment_method, c.payment_due_date),
                          cOrders.length,
                          formatCurrency(billed),
                          formatCurrency(paid),
                          bal === 0 ? 'Conta quitada' : formatCurrency(bal),
                        ];
                      });
                      exportRowsToCsv(
                        `relatorio-clientes-${todayDateKey}.csv`,
                        ['Cadastro', 'Cliente', 'Forma Pagamento', 'Corridas', 'Total Faturado', 'Já Pago', 'Saldo / Situação'],
                        rows
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Baixar / Exportar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const rows = approvedClients.map((c) => {
                        const cOrders = orders.filter((o) => o.client_id === c.id);
                        const billed = cOrders
                          .filter((o) => o.status !== 'cancelled' || Number(o.cancel_fee || 0) > 0)
                          .reduce(
                            (acc, o) =>
                              acc +
                              (o.status === 'cancelled'
                                ? Number(o.cancel_fee || 0)
                                : Number(o.total_amount || 0)),
                            0
                          );
                        const pixPaid = cOrders
                          .filter((o) => (o.pix_payment_status === 'paid' || o.is_paid === 1) && o.status !== 'cancelled')
                          .reduce((acc, o) => acc + Number(o.total_amount || 0), 0);
                        const manualPaid = payments
                          .filter((p) => p.client_id === c.id)
                          .reduce((acc, p) => acc + Number(p.amount || 0), 0);
                        const paid = pixPaid + manualPaid;
                        const bal = Math.max(0, Number((billed - paid).toFixed(2)));
                        return [
                          `${c.full_name} (${c.registration_number})`,
                          formatClientPaymentSummary(c.payment_method, c.payment_due_date),
                          cOrders.length,
                          formatCurrency(billed),
                          formatCurrency(paid),
                          bal === 0 ? 'Conta quitada' : formatCurrency(bal),
                        ];
                      });
                      printReportTable(
                        `${settings.company_name} — Relatório Financeiro por Cliente`,
                        `Total de ${approvedClients.length} cliente(s)`,
                        ['Cliente', 'Forma', 'Corridas', 'Total Faturado', 'Já Pago', 'Saldo / Situação'],
                        rows
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Imprimir / PDF
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-4 py-3">Cliente</th>
                      <th className="text-right px-4 py-3">Corridas</th>
                      <th className="text-right px-4 py-3">Total Faturado</th>
                      <th className="text-right px-4 py-3">Já Pago</th>
                      <th className="text-right px-4 py-3">Saldo / Situação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {approvedClients.map((c) => {
                      const cOrders = orders.filter((o) => o.client_id === c.id);
                      const billed = cOrders
                        .filter((o) => o.status !== 'cancelled' || Number(o.cancel_fee || 0) > 0)
                        .reduce(
                          (acc, o) =>
                            acc +
                            (o.status === 'cancelled'
                              ? Number(o.cancel_fee || 0)
                              : Number(o.total_amount || 0)),
                          0
                        );
                      const pixPaid = cOrders
                        .filter((o) => (o.pix_payment_status === 'paid' || o.is_paid === 1) && o.status !== 'cancelled')
                        .reduce((acc, o) => acc + Number(o.total_amount || 0), 0);
                      const manualPaid = payments
                        .filter((p) => p.client_id === c.id)
                        .reduce((acc, p) => acc + Number(p.amount || 0), 0);
                      const paid = pixPaid + manualPaid;
                      const bal = Math.max(0, Number((billed - paid).toFixed(2)));

                      return (
                        <tr
                          key={c.id}
                          onClick={() => setSelectedPerson(c)}
                          className="hover:bg-orange-50/50 dark:hover:bg-zinc-800/60 cursor-pointer"
                        >
                          <td className="px-4 py-3">
                            <div className="font-semibold text-blue-700 dark:text-blue-300">{c.full_name}</div>
                            <div className="text-xs font-mono text-zinc-500">
                              {c.registration_number} · {formatClientPaymentSummary(c.payment_method, c.payment_due_date)}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums">{cOrders.length}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">
                            {formatCurrency(billed)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-blue-600 dark:text-blue-400 tabular-nums">
                            {formatCurrency(paid)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-bold tabular-nums">
                            {bal === 0 ? (
                              <span className="text-blue-600">Conta quitada</span>
                            ) : (
                              <span className="text-orange-600">{formatCurrency(bal)}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Monthly Accounts Receivable (Mês a Mês) */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                    Contas a Receber — Mês a Mês
                  </h3>
                  <p className="text-xs text-zinc-500">
                    Selecione o mês para visualizar quanto cada cliente deve no período.
                  </p>
                </div>
                <input
                  type="month"
                  value={financeSelectedMonth}
                  onChange={(e) => setFinanceSelectedMonth(e.target.value)}
                  className="px-3 py-1.5 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>

              <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-4 py-3">Cliente</th>
                      <th className="text-right px-4 py-3">Corridas ({financeSelectedMonth})</th>
                      <th className="text-right px-4 py-3">Faturado no mês</th>
                      <th className="text-right px-4 py-3">Pago no mês</th>
                      <th className="text-right px-4 py-3">A Receber no mês</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {approvedClients.map((c) => {
                      const monthOrders = orders.filter(
                        (o) =>
                          o.client_id === c.id &&
                          (o.created_at || '').slice(0, 7) === financeSelectedMonth
                      );
                      const billed = monthOrders
                        .filter((o) => o.status !== 'cancelled' || Number(o.cancel_fee || 0) > 0)
                        .reduce(
                          (acc, o) =>
                            acc +
                            (o.status === 'cancelled'
                              ? Number(o.cancel_fee || 0)
                              : Number(o.total_amount || 0)),
                          0
                        );
                      const paidOrders = monthOrders
                        .filter(
                          (o) =>
                            (o.pix_payment_status === 'paid' || o.is_paid === 1) &&
                            o.status !== 'cancelled'
                        )
                        .reduce((acc, o) => acc + Number(o.total_amount || 0), 0);
                      const paidManual = payments
                        .filter(
                          (p) =>
                            p.client_id === c.id &&
                            (p.created_at || '').slice(0, 7) === financeSelectedMonth
                        )
                        .reduce((acc, p) => acc + Number(p.amount || 0), 0);
                      const paid = paidOrders + paidManual;
                      const receivable = Math.max(0, Number((billed - paid).toFixed(2)));
                      if (monthOrders.length === 0 && paidManual === 0) return null;
                      return (
                        <tr
                          key={c.id}
                          onClick={() => setSelectedPerson(c)}
                          className="hover:bg-orange-50/50 dark:hover:bg-zinc-800/60 cursor-pointer"
                        >
                          <td className="px-4 py-2.5 font-semibold text-blue-700 dark:text-blue-300">
                            {c.full_name}{' '}
                            <span className="font-mono text-xs text-zinc-500">
                              ({c.registration_number})
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right tabular-nums">{monthOrders.length}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {formatCurrency(billed)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-blue-600 dark:text-blue-400 tabular-nums">
                            {formatCurrency(paid)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold tabular-nums">
                            {receivable === 0 ? (
                              <span className="text-blue-600">Quitado</span>
                            ) : (
                              <span className="text-orange-600">{formatCurrency(receivable)}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Central Rides Financial Ledger */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                  Financeiro da Central — Corridas Aceitas e Finalizadas
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="text-xs text-zinc-500 tabular-nums">
                    Total:{' '}
                    <strong className="text-zinc-900 dark:text-white">
                      {formatCurrency(
                        orders
                          .filter((o) => o.status !== 'cancelled' && o.status !== 'waiting')
                          .reduce((a, o) => a + Number(o.total_amount || 0), 0)
                      )}
                    </strong>{' '}
                    · Repasse Motoboys:{' '}
                    <strong className="text-orange-600">
                      {formatCurrency(
                        orders
                          .filter((o) => o.status !== 'cancelled' && o.status !== 'waiting')
                          .reduce((a, o) => a + Number(o.courier_amount || 0), 0)
                      )}
                    </strong>{' '}
                    · Casa:{' '}
                    <strong className="text-purple-700 dark:text-purple-300">
                      {formatCurrency(
                        orders
                          .filter((o) => o.status !== 'cancelled' && o.status !== 'waiting')
                          .reduce((a, o) => a + Number(o.admin_amount || 0), 0)
                      )}
                    </strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const ledgerOrders = orders.filter(
                        (o) => o.status !== 'waiting' && o.status !== 'cancelled'
                      );
                      exportRowsToCsv(
                        `financeiro-central-${todayDateKey}.csv`,
                        ['Corrida', 'Data', 'Cliente', 'Motoboy', 'Zona', '% Divisão', 'Cliente Paga', 'Motoboy', 'Casa'],
                        ledgerOrders.map((o) => [
                          o.order_code,
                          formatDateTime(o.created_at),
                          o.client_name,
                          o.courier_name || '—',
                          o.zone_name || 'Padrão',
                          `${o.courier_percent ?? 75}% / ${o.admin_percent ?? 25}%`,
                          formatCurrency(o.total_amount),
                          formatCurrency(o.courier_amount),
                          formatCurrency(o.admin_amount),
                        ])
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Baixar / Exportar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const ledgerOrders = orders.filter(
                        (o) => o.status !== 'waiting' && o.status !== 'cancelled'
                      );
                      printReportTable(
                        `${settings.company_name} — Financeiro da Central`,
                        'Corridas aceitas e finalizadas',
                        ['Corrida', 'Cliente', 'Motoboy', 'Zona', '% Divisão', 'Cliente Paga', 'Motoboy', 'Casa'],
                        ledgerOrders.map((o) => [
                          o.order_code,
                          o.client_name,
                          o.courier_name || '—',
                          o.zone_name || 'Padrão',
                          `${o.courier_percent ?? 75}% / ${o.admin_percent ?? 25}%`,
                          formatCurrency(o.total_amount),
                          formatCurrency(o.courier_amount),
                          formatCurrency(o.admin_amount),
                        ])
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Imprimir / PDF
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-4 py-3">Corrida</th>
                      <th className="text-left px-4 py-3">Cliente</th>
                      <th className="text-left px-4 py-3">Motoboy</th>
                      <th className="text-left px-4 py-3">Zona</th>
                      <th className="text-center px-4 py-3">% Motoboy / Casa</th>
                      <th className="text-right px-4 py-3">Cliente Paga</th>
                      <th className="text-right px-4 py-3">Motoboy</th>
                      <th className="text-right px-4 py-3">Casa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {orders
                      .filter((o) => o.status !== 'waiting' && o.status !== 'cancelled')
                      .map((o) => (
                        <tr key={o.id}>
                          <td className="px-4 py-2.5 font-mono font-semibold text-purple-800 dark:text-purple-300">{o.order_code}</td>
                          <td className="px-4 py-2.5">{o.client_name}</td>
                          <td className="px-4 py-2.5">{o.courier_name || '—'}</td>
                          <td className="px-4 py-2.5 text-xs text-zinc-500">
                            {o.zone_name || 'Padrão'}
                          </td>
                          <td className="px-4 py-2.5 text-center text-xs font-mono tabular-nums">
                            {o.courier_percent ?? 75}% / {o.admin_percent ?? 25}%
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {formatCurrency(o.total_amount)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-orange-600 dark:text-orange-400 tabular-nums">
                            {formatCurrency(o.courier_amount)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-purple-700 dark:text-purple-300 tabular-nums">
                            {formatCurrency(o.admin_amount)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* SECTION: RELATÓRIO POR MOTOBOY */}
        {section === 'courier_report' && (
          <div className="space-y-6">
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300">
                  Relatório por Motoboy
                </h2>
                <div className="flex flex-wrap gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      const today = new Date().toISOString().slice(0, 10);
                      setReportStartDate(today);
                      setReportEndDate(today);
                    }}
                    className="px-3 py-1.5 rounded-lg border border-purple-200 dark:border-purple-800 text-purple-800 dark:text-purple-200 font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                  >
                    Hoje
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const end = new Date();
                      const start = new Date(Date.now() - 6 * 86400000);
                      setReportStartDate(start.toISOString().slice(0, 10));
                      setReportEndDate(end.toISOString().slice(0, 10));
                    }}
                    className="px-3 py-1.5 rounded-lg border border-purple-200 dark:border-purple-800 text-purple-800 dark:text-purple-200 font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                  >
                    Últimos 7 dias
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const now = new Date();
                      const first = new Date(now.getFullYear(), now.getMonth(), 1);
                      setReportStartDate(first.toISOString().slice(0, 10));
                      setReportEndDate(now.toISOString().slice(0, 10));
                    }}
                    className="px-3 py-1.5 rounded-lg border border-purple-200 dark:border-purple-800 text-purple-800 dark:text-purple-200 font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                  >
                    Este mês
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReportStartDate('');
                      setReportEndDate('');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    Todo o período
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      exportRowsToCsv(
                        `relatorio-motoboys-${todayDateKey}.csv`,
                        ['Corrida', 'Data / Hora', 'Motoboy', '% Motoboy / Central', 'Cliente', 'Valor Total', 'Comissão Central', 'Recebido / A Pagar'],
                        courierReportOrders.map((o) => [
                          o.order_code,
                          formatDateTime(o.delivered_at || o.accepted_at || o.created_at),
                          o.courier_name || '—',
                          `${o.courier_percent ?? 75}% / ${o.admin_percent ?? 25}%`,
                          o.client_name,
                          formatCurrency(o.total_amount),
                          formatCurrency(o.admin_amount),
                          formatCurrency(o.courier_amount),
                        ])
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Baixar / Exportar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      printReportTable(
                        `${settings.company_name} — Relatório por Motoboy`,
                        selectedReportCourier
                          ? `Motoboy: ${selectedReportCourier.full_name} (Porcentagem atual: ${selectedReportCourier.courier_percent ?? 75}% Motoboy / ${selectedReportCourier.admin_percent ?? 25}% Central) · Período: ${reportStartDate || 'Início'} até ${reportEndDate || 'Hoje'}`
                          : `Período: ${reportStartDate || 'Início'} até ${reportEndDate || 'Hoje'}`,
                        ['Corrida', 'Data / Hora', 'Motoboy', '% Motoboy / Central', 'Cliente', 'Valor Total', 'Comissão Central', 'Recebido / A Pagar'],
                        courierReportOrders.map((o) => [
                          o.order_code,
                          formatDateTime(o.delivered_at || o.accepted_at || o.created_at),
                          o.courier_name || '—',
                          `${o.courier_percent ?? 75}% / ${o.admin_percent ?? 25}%`,
                          o.client_name,
                          formatCurrency(o.total_amount),
                          formatCurrency(o.admin_amount),
                          formatCurrency(o.courier_amount),
                        ]),
                        [
                          `Corridas: ${courierReportTotals.count}`,
                          `Valor Total: ${formatCurrency(courierReportTotals.total)}`,
                          `Comissão Central: ${formatCurrency(courierReportTotals.commission)}`,
                          `Recebido / A Pagar Motoboy: ${formatCurrency(courierReportTotals.payout)}`,
                        ]
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Imprimir / PDF
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    Motoboy
                  </label>
                  <SearchableSelect
                    value={reportCourierId}
                    onChange={(val) => setReportCourierId(val || 'all')}
                    clearValue="all"
                    placeholder="Buscar motoboy por nome, código ou placa..."
                    emptyLabel="Todos os Motoboys"
                    emptySearchText="Nenhum motoboy encontrado."
                    options={[
                      { value: 'all', label: 'Todos os Motoboys', keywords: 'todos geral' },
                      ...approvedCouriers.map((c) => ({
                        value: String(c.id),
                        label: `${c.full_name} (${c.registration_number}) — ${c.courier_percent ?? 75}%`,
                        sublabel: c.plate || c.phone || undefined,
                        keywords: `${c.full_name} ${c.registration_number} ${c.plate || ''} ${c.phone || ''}`,
                      })),
                    ]}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    Data inicial
                  </label>
                  <input
                    type="date"
                    value={reportStartDate}
                    onChange={(e) => setReportStartDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    Data final
                  </label>
                  <input
                    type="date"
                    value={reportEndDate}
                    onChange={(e) => setReportEndDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </div>
              </div>

              {/* Clear visibility of Courier's Current Percentage & Payout */}
              {selectedReportCourier ? (
                <div className="rounded-xl border border-orange-300 dark:border-orange-800 bg-orange-50/70 dark:bg-orange-950/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm">
                    <span className="font-bold text-purple-950 dark:text-white">
                      {selectedReportCourier.full_name}
                    </span>{' '}
                    <span className="font-mono text-xs text-zinc-500">
                      ({selectedReportCourier.registration_number})
                    </span>
                    <div className="text-xs text-orange-800 dark:text-orange-200 mt-0.5 font-semibold">
                      Porcentagem atual cadastrada:{' '}
                      <strong className="font-mono text-orange-700 dark:text-orange-300">
                        {selectedReportCourier.courier_percent ?? 75}% Motoboy
                      </strong>{' '}
                      ·{' '}
                      <strong className="font-mono text-purple-800 dark:text-purple-300">
                        {selectedReportCourier.admin_percent ?? 25}% Central/Aplicativo
                      </strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedPerson(selectedReportCourier)}
                    className="px-3 py-1.5 rounded-lg border border-orange-400 dark:border-orange-700 bg-white dark:bg-zinc-900 text-xs font-bold text-orange-700 dark:text-orange-300 hover:bg-orange-100 dark:hover:bg-orange-950/60"
                  >
                    Alterar Porcentagem
                  </button>
                </div>
              ) : (
                approvedCouriers.length > 0 && (
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3.5 space-y-2">
                    <div className="text-xs font-bold text-purple-900 dark:text-purple-300">
                      Resumo por Motoboy (Porcentagem Atual e Valor Recebido no Período)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {approvedCouriers.map((c) => {
                        const cOrders = courierReportOrders.filter((o) => o.courier_id === c.id);
                        const cPayout = cOrders.reduce(
                          (acc, o) => acc + Number(o.courier_amount || 0),
                          0
                        );
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => setReportCourierId(String(c.id))}
                            className="text-left rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 py-2 hover:border-orange-500 transition-colors"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs font-bold text-zinc-900 dark:text-zinc-100">
                              <span className="truncate">{c.full_name}</span>
                              <span className="font-mono text-orange-600 dark:text-orange-400 shrink-0">
                                {c.courier_percent ?? 75}% / {c.admin_percent ?? 25}%
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[11px] text-zinc-500 mt-1 tabular-nums">
                              <span>{cOrders.length} corrida(s)</span>
                              <strong className="font-mono text-orange-700 dark:text-orange-300">
                                Recebeu: {formatCurrency(cPayout)}
                              </strong>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )
              )}

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4">
                  <div className="text-xs font-semibold text-purple-800 dark:text-purple-300">
                    Quantidade de Corridas
                  </div>
                  <div className="font-display text-2xl font-bold text-zinc-950 dark:text-white mt-1 tabular-nums">
                    {courierReportTotals.count}
                  </div>
                </div>
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4">
                  <div className="text-xs font-semibold text-purple-800 dark:text-purple-300">
                    Valor Total
                  </div>
                  <div className="font-display text-2xl font-bold text-blue-600 mt-1 tabular-nums">
                    {formatCurrency(courierReportTotals.total)}
                  </div>
                </div>
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4">
                  <div className="text-xs font-semibold text-purple-800 dark:text-purple-300">
                    Comissão Central ({selectedReportCourier ? `${selectedReportCourier.admin_percent ?? 25}%` : 'Conforme %'})
                  </div>
                  <div className="font-display text-2xl font-bold text-purple-700 dark:text-purple-300 mt-1 tabular-nums">
                    {formatCurrency(courierReportTotals.commission)}
                  </div>
                </div>
                <div className="rounded-xl border border-orange-200 dark:border-orange-900 bg-orange-50/70 dark:bg-orange-950/30 p-4">
                  <div className="text-xs font-semibold text-orange-800 dark:text-orange-300">
                    Recebido pelo Motoboy ({selectedReportCourier ? `${selectedReportCourier.courier_percent ?? 75}%` : 'Conforme %'})
                  </div>
                  <div className="font-display text-2xl font-bold text-orange-600 dark:text-orange-400 mt-1 tabular-nums">
                    {formatCurrency(courierReportTotals.payout)}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-4 py-3">Corrida</th>
                      <th className="text-left px-4 py-3">Data / Hora</th>
                      <th className="text-left px-4 py-3">Motoboy</th>
                      <th className="text-center px-4 py-3">% Motoboy / Central</th>
                      <th className="text-left px-4 py-3">Cliente</th>
                      <th className="text-right px-4 py-3">Valor Total</th>
                      <th className="text-right px-4 py-3">Comissão Central</th>
                      <th className="text-right px-4 py-3">Recebido / A Pagar</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {courierReportOrders.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-6 text-center text-xs text-zinc-500">
                          Nenhuma corrida encontrada para este motoboy no período.
                        </td>
                      </tr>
                    ) : (
                      courierReportOrders.map((o) => (
                        <tr key={o.id}>
                          <td className="px-4 py-2.5 font-mono font-semibold text-purple-800 dark:text-purple-300">
                            {o.order_code}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-zinc-500">
                            {formatDateTime(o.delivered_at || o.accepted_at || o.created_at)}
                          </td>
                          <td className="px-4 py-2.5 font-medium">{o.courier_name || '—'}</td>
                          <td className="px-4 py-2.5 text-center text-xs font-mono tabular-nums">
                            <span className="text-orange-600 dark:text-orange-400 font-semibold">
                              {o.courier_percent ?? 75}%
                            </span>{' '}
                            /{' '}
                            <span className="text-purple-700 dark:text-purple-300">
                              {o.admin_percent ?? 25}%
                            </span>
                          </td>
                          <td className="px-4 py-2.5">{o.client_name}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {formatCurrency(o.total_amount)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-purple-700 dark:text-purple-300 tabular-nums">
                            {formatCurrency(o.admin_amount)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-orange-600 dark:text-orange-400 tabular-nums">
                            {formatCurrency(o.courier_amount)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {section === 'courier_payouts' && (
          <Suspense
            fallback={
              <div className="p-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                Carregando fechamento e repasses...
              </div>
            }
          >
            <CourierPayoutsPanel
              couriers={approvedCouriers}
              orders={orders}
              companyName={settings.company_name}
              onNotify={notify}
              onNotifyErr={notifyErr}
            />
          </Suspense>
        )}

        {section === 'courier_ranking' && (
          <Suspense
            fallback={
              <div className="p-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                Carregando Ranking Motoboy...
              </div>
            }
          >
            <CourierRankingPanel
              couriers={approvedCouriers}
              allUsers={users}
              orders={orders}
              companyName={settings.company_name}
              onOpenPerson={(person) => setSelectedPerson(person)}
            />
          </Suspense>
        )}

        {section === 'daily_report' && (
          <Suspense
            fallback={
              <div className="p-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                Carregando Relatório Diário...
              </div>
            }
          >
            <DailyReportPanel
              companyName={settings.company_name}
              onNotify={notify}
              onNotifyErr={notifyErr}
            />
          </Suspense>
        )}

        {/* SECTION: HISTÓRICO GERAL (FILTROS POR PAGAMENTO/PERÍODO + TOTAIS + EXCLUIR CENTRAL) */}
        {section === 'history' && (
          <div className="space-y-4">
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300">
                    Histórico Geral de Corridas ({filteredHistory.length})
                  </h2>
                  <p className="text-xs text-blue-700 dark:text-blue-300 mt-0.5">
                    Filtre por período ou forma de pagamento. Apenas a Central possui botão de excluir.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <SearchableSelect
                    compact
                    value={historyFilter}
                    onChange={(val) => setHistoryFilter(val || 'all')}
                    clearValue="all"
                    placeholder="Buscar evento..."
                    className="w-48"
                    options={[
                      { value: 'all', label: 'Todos os eventos' },
                      { value: 'created', label: 'Criada' },
                      { value: 'scheduled', label: 'Agendada' },
                      { value: 'scheduled_alert', label: 'Aviso de agendamento' },
                      { value: 'accepted', label: 'Aceita' },
                      { value: 'arrived', label: 'Motoboy chegou' },
                      { value: 'collected', label: 'Coletada' },
                      { value: 'in_transit', label: 'Em rota de entrega' },
                      { value: 'return_marked', label: 'Marcada com retorno' },
                      { value: 'rejected', label: 'Recusada' },
                      { value: 'delivered', label: 'Finalizada' },
                      { value: 'rated', label: 'Avaliada' },
                      { value: 'paid', label: 'Paga' },
                      { value: 'updated', label: 'Editada' },
                      { value: 'cancelled', label: 'Cancelada' },
                      { value: 'deleted', label: 'Excluída' },
                      { value: 'restored', label: 'Restaurada' },
                      { value: 'blocked', label: 'Bloqueado' },
                      { value: 'unblocked', label: 'Desbloqueado' },
                      { value: 'security_alert', label: 'Alerta de Segurança' },
                    ]}
                  />
                  <SearchableSelect
                    compact
                    value={historyPaymentFilter}
                    onChange={(val) => setHistoryPaymentFilter((val || 'all') as 'all' | PaymentMethod)}
                    clearValue="all"
                    placeholder="Buscar pagamento..."
                    className="w-48"
                    options={[
                      { value: 'all', label: 'Todas as formas de pagamento' },
                      { value: 'dinheiro', label: 'Dinheiro' },
                      { value: 'pix', label: 'Pix' },
                      { value: 'a_vista', label: 'À Vista' },
                      { value: 'bloco_semanal', label: 'Semanal' },
                      { value: 'bloco_quinzenal', label: 'Quinzenal' },
                      { value: 'bloco_mensal', label: 'Mensal' },
                    ]}
                  />
                  <input
                    type="text"
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Buscar código, cliente, endereço, recebedor..."
                    className="px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 w-64"
                  />
                </div>
              </div>

              {/* Period Filters */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {(
                  [
                    ['all', 'Todo o período'],
                    ['today', 'Hoje'],
                    ['week', 'Esta Semana'],
                    ['month', 'Este Mês'],
                    ['custom', 'Datas personalizadas'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setHistoryPeriod(k)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                      historyPeriod === k
                        ? 'bg-orange-600 text-white border-orange-600'
                        : 'bg-white dark:bg-zinc-950 border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:border-orange-500'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
                {historyPeriod === 'custom' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="date"
                      value={historyStartDate}
                      onChange={(e) => setHistoryStartDate(e.target.value)}
                      className="px-2.5 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                    <span className="text-xs text-zinc-500">até</span>
                    <input
                      type="date"
                      value={historyEndDate}
                      onChange={(e) => setHistoryEndDate(e.target.value)}
                      className="px-2.5 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                )}
              </div>

              {/* Automatic Totals per Payment Method */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                {(
                  [
                    ['dinheiro', 'Dinheiro'],
                    ['pix', 'Pix'],
                    ['a_vista', 'À Vista'],
                    ['bloco_semanal', 'Semanal'],
                    ['bloco_quinzenal', 'Quinzenal'],
                    ['bloco_mensal', 'Mensal'],
                  ] as const
                ).map(([pm, label]) => {
                  const data = historyPaymentSummary[pm];
                  const active = historyPaymentFilter === pm;
                  return (
                    <button
                      key={pm}
                      type="button"
                      onClick={() => setHistoryPaymentFilter(active ? 'all' : pm)}
                      className={`text-left rounded-xl border p-3 transition-colors ${
                        active
                          ? 'border-orange-500 bg-orange-50/70 dark:bg-orange-950/30'
                          : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 hover:border-purple-400'
                      }`}
                    >
                      <div className="text-[11px] font-semibold text-purple-900 dark:text-purple-300">
                        {label} ({data.count})
                      </div>
                      <div className="font-mono font-bold text-sm text-zinc-900 dark:text-white mt-0.5 tabular-nums">
                        {formatCurrency(data.total)}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-2.5 py-2.5 whitespace-nowrap">Data / Hora</th>
                      <th className="text-left px-2.5 py-2.5 whitespace-nowrap">Corrida</th>
                      <th className="text-left px-2.5 py-2.5 whitespace-nowrap">Cliente</th>
                      <th className="text-left px-2.5 py-2.5 whitespace-nowrap">Coleta → Entrega</th>
                      <th className="text-left px-2.5 py-2.5 whitespace-nowrap">Status</th>
                      <th className="text-left px-2.5 py-2.5 whitespace-nowrap">Recebido por</th>
                      <th className="text-center px-2.5 py-2.5 whitespace-nowrap">Foto</th>
                      <th className="text-left px-2.5 py-2.5 whitespace-nowrap">Responsável</th>
                      <th className="text-right px-2.5 py-2.5 whitespace-nowrap">Valor</th>
                      <th className="text-left px-2.5 py-2.5 whitespace-nowrap">Detalhes</th>
                      <th className="text-right px-2.5 py-2.5 whitespace-nowrap">Excluir</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {filteredHistory.length === 0 ? (
                      <tr>
                        <td colSpan={11} className="px-4 py-8 text-center text-xs text-zinc-500">
                          Nenhum evento registrado neste filtro.
                        </td>
                      </tr>
                    ) : (
                      filteredHistory.map((h) => {
                        const ord = h.order_id != null ? orderById.get(h.order_id) : undefined;
                        const clientName = ord?.client_name || h.client_name || '';
                        const clientReg = ord?.client_reg_number || h.client_reg_number || '';
                        const pickupAddr = ord?.pickup_address || h.pickup_address || '';
                        const pickupNeigh = ord?.pickup_neighborhood || h.pickup_neighborhood || '';
                        const deliveryAddr = ord?.delivery_address || h.delivery_address || '';
                        const deliveryNeigh = ord?.delivery_neighborhood || h.delivery_neighborhood || '';
                        const receiverName = extractHistoryReceiverName(h, ord);
                        const orderValue = getHistoryOrderValue(h, ord);
                        const photoSrc = ord?.delivery_photo_data || null;
                        const hasPhoto = Boolean(photoSrc || h.has_delivery_photo);
                        const detailsText = formatHistoryDetailsText(h.details);
                        return (
                          <tr key={h.id} className="align-top">
                            <td className="px-2.5 py-2.5 text-xs text-zinc-500 whitespace-nowrap">
                              {formatDateTime(h.created_at)}
                            </td>
                            <td className="px-2.5 py-2.5 font-mono font-bold text-purple-800 dark:text-purple-300 whitespace-nowrap">
                              {h.order_code}
                            </td>
                            <td className="px-2.5 py-2.5 text-xs min-w-[115px]">
                              {clientName ? (
                                <div>
                                  <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                                    {clientName}
                                  </div>
                                  {clientReg && (
                                    <div className="text-[11px] font-mono text-zinc-500">
                                      {clientReg}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="text-zinc-400">—</span>
                              )}
                            </td>
                            <td className="px-2.5 py-2.5 text-xs min-w-[180px] max-w-[270px]">
                              {pickupAddr || deliveryAddr ? (
                                <div className="space-y-1">
                                  <div className="text-zinc-800 dark:text-zinc-200 leading-snug">
                                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                      Coleta:{' '}
                                    </span>
                                    {pickupAddr}
                                    {pickupNeigh ? ` (${pickupNeigh})` : ''}
                                  </div>
                                  <div className="text-zinc-800 dark:text-zinc-200 leading-snug">
                                    <span className="font-semibold text-orange-700 dark:text-orange-400">
                                      Entrega:{' '}
                                    </span>
                                    {deliveryAddr}
                                    {deliveryNeigh ? ` (${deliveryNeigh})` : ''}
                                  </div>
                                </div>
                              ) : (
                                <span className="text-zinc-400">—</span>
                              )}
                            </td>
                            <td className="px-2.5 py-2.5 text-xs whitespace-nowrap">
                              <span
                                className={`px-2 py-0.5 rounded font-bold ${
                                  h.event_type === 'deleted' || h.event_type === 'cancelled' || h.event_type === 'rejected' || h.event_type === 'security_alert' || h.event_type === 'blocked'
                                    ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                    : h.event_type === 'delivered' || h.event_type === 'rated' || h.event_type === 'scheduled' || h.event_type === 'scheduled_alert' || h.event_type === 'unblocked' || h.event_type === 'paid' || h.event_type === 'restored'
                                    ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200'
                                    : h.event_type === 'return_marked' || h.event_type === 'return_unmarked' || h.event_type === 'updated'
                                    ? 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-200'
                                    : 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200'
                                }`}
                              >
                                {h.event_type === 'deleted' || h.event_type === 'cancelled' || h.event_type === 'rejected' || h.event_type === 'security_alert' || h.event_type === 'blocked'
                                  ? h.event_type === 'security_alert'
                                    ? '⚠️ Alerta Segurança'
                                    : h.event_type === 'blocked'
                                    ? '🚫 Bloqueado'
                                    : h.event_type === 'deleted'
                                    ? 'Excluída'
                                    : h.event_type === 'cancelled'
                                    ? 'Cancelada'
                                    : 'Recusada'
                                  : h.event_type === 'restored'
                                  ? 'Restaurada'
                                  : h.event_type === 'unblocked'
                                  ? 'Desbloqueado'
                                  : h.event_type === 'paid'
                                  ? 'Paga'
                                  : h.event_type === 'updated'
                                  ? 'Atualizada'
                                  : h.event_type === 'delivered'
                                  ? 'Finalizada'
                                  : h.event_type === 'rated'
                                  ? '⭐ Avaliada'
                                  : h.event_type === 'accepted'
                                  ? 'Aceita'
                                  : h.event_type === 'arrived'
                                  ? 'Motoboy chegou'
                                  : h.event_type === 'collected'
                                  ? 'Coletado'
                                  : h.event_type === 'in_transit'
                                  ? 'Em rota de entrega'
                                  : h.event_type === 'return_marked'
                                  ? 'Marcada c/ Retorno'
                                  : h.event_type === 'return_unmarked'
                                  ? 'Retorno removido'
                                  : h.event_type === 'assigned'
                                  ? 'Designada'
                                  : h.event_type === 'scheduled'
                                  ? 'Agendada'
                                  : h.event_type === 'scheduled_alert'
                                  ? 'Aviso Agendado'
                                  : 'Criada'}
                              </span>
                            </td>
                            <td className="px-2.5 py-2.5 text-xs min-w-[105px]">
                              {receiverName ? (
                                <span className="font-medium text-zinc-900 dark:text-zinc-100">
                                  {receiverName}
                                </span>
                              ) : (
                                <span className="text-zinc-400">—</span>
                              )}
                            </td>
                            <td className="px-2.5 py-2.5 text-center whitespace-nowrap">
                              {photoSrc ? (
                                <button
                                  type="button"
                                  onClick={() => handleOpenHistoryDeliveryPhoto(h, ord)}
                                  title="Clique para ampliar a foto da entrega"
                                  className="inline-flex items-center justify-center rounded-lg border border-zinc-200 dark:border-zinc-700 p-0.5 hover:border-purple-500 transition-colors"
                                >
                                  <img
                                    src={photoSrc}
                                    alt="Foto da entrega"
                                    className="w-10 h-10 object-cover rounded-md"
                                  />
                                </button>
                              ) : hasPhoto ? (
                                <button
                                  type="button"
                                  onClick={() => handleOpenHistoryDeliveryPhoto(h, ord)}
                                  title="Visualizar foto da entrega"
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/40 text-xs font-semibold"
                                >
                                  <Camera className="w-3.5 h-3.5" />
                                  Ver foto
                                </button>
                              ) : (
                                <span className="text-xs text-zinc-400">—</span>
                              )}
                            </td>
                            <td className="px-2.5 py-2.5 text-xs font-medium whitespace-nowrap">
                              {h.actor_name || 'Sistema'}
                            </td>
                            <td className="px-2.5 py-2.5 text-right text-xs whitespace-nowrap">
                              {orderValue != null ? (
                                <span className="font-mono font-bold text-zinc-900 dark:text-white tabular-nums">
                                  {formatCurrency(orderValue)}
                                </span>
                              ) : (
                                <span className="text-zinc-400">—</span>
                              )}
                            </td>
                            <td className="px-2.5 py-2.5 text-xs text-zinc-700 dark:text-zinc-300 min-w-[125px]">
                              {detailsText}
                            </td>
                            <td className="px-2.5 py-2.5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteHistory(h)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                              >
                                <Trash2 className="w-3 h-3" />
                                Excluir
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* SECTION: LIXEIRA DE CORRIDAS (RETENÇÃO 30 DIAS + RESTAURAR) */}
        {section === 'trash' && (
          <div className="space-y-4">
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300 flex items-center gap-2">
                    <Trash2 className="w-5 h-5 text-orange-600" />
                    Lixeira de Corridas ({filteredTrashOrders.length})
                  </h2>
                  <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                    Corridas excluídas no painel principal ficam salvas aqui por{' '}
                    <span className="font-bold text-orange-600 dark:text-orange-400">
                      {trashRetentionDays} dias
                    </span>
                    . Após esse período, as mais antigas são apagadas automaticamente.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={trashSearch}
                    onChange={(e) => setTrashSearch(e.target.value)}
                    placeholder="Buscar código, cliente, motoboy ou endereço..."
                    className="px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 w-64"
                  />
                  <button
                    type="button"
                    onClick={() => fetchTrashOrders(false)}
                    disabled={trashLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:border-orange-500 text-xs font-semibold text-zinc-700 dark:text-zinc-200 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${trashLoading ? 'animate-spin' : ''}`} />
                    Atualizar
                  </button>
                </div>
              </div>

              {trashLoading && trashOrders.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  Carregando corridas na Lixeira...
                </div>
              ) : filteredTrashOrders.length === 0 ? (
                <div className="py-12 text-center space-y-1.5 border border-dashed border-zinc-200 dark:border-zinc-800 rounded-xl">
                  <Trash2 className="w-7 h-7 text-zinc-400 mx-auto" />
                  <p className="text-sm font-semibold text-zinc-700 dark:text-zinc-300">
                    {trashSearch.trim()
                      ? 'Nenhuma corrida encontrada na Lixeira para esta busca.'
                      : 'A Lixeira está vazia.'}
                  </p>
                  <p className="text-xs text-zinc-500">
                    Quando você excluir uma corrida no painel principal, ela aparecerá aqui para poder ser restaurada.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                  <table className="w-full text-sm">
                    <thead className="bg-zinc-950 text-xs text-zinc-200">
                      <tr>
                        <th className="text-left px-4 py-3 whitespace-nowrap">Corrida</th>
                        <th className="text-left px-4 py-3 whitespace-nowrap">Cliente</th>
                        <th className="text-left px-4 py-3 whitespace-nowrap">Coleta → Entrega</th>
                        <th className="text-left px-4 py-3 whitespace-nowrap">Motoboy</th>
                        <th className="text-right px-4 py-3 whitespace-nowrap">Valor</th>
                        <th className="text-left px-4 py-3 whitespace-nowrap">Excluída em</th>
                        <th className="text-left px-4 py-3 whitespace-nowrap">Expira</th>
                        <th className="text-right px-4 py-3 whitespace-nowrap">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                      {filteredTrashOrders.map((o) => {
                        const deletedIso = o.deleted_at || o.updated_at || o.created_at;
                        const deletedMs = deletedIso ? new Date(deletedIso).getTime() : NaN;
                        const expireMs = !Number.isNaN(deletedMs)
                          ? deletedMs + trashRetentionDays * 24 * 60 * 60 * 1000
                          : NaN;
                        const daysLeft = !Number.isNaN(expireMs)
                          ? Math.max(0, Math.ceil((expireMs - nowMs) / (24 * 60 * 60 * 1000)))
                          : trashRetentionDays;
                        const orderVal =
                          o.status === 'cancelled'
                            ? Number(o.cancel_fee || 0)
                            : Number(o.total_amount || 0);
                        return (
                          <tr key={o.id} className="align-top">
                            <td className="px-4 py-3 whitespace-nowrap">
                              <div className="font-mono font-bold text-purple-800 dark:text-purple-300">
                                {o.order_code}
                              </div>
                              <div className="text-[11px] text-zinc-500 mt-0.5">
                                {o.status === 'delivered'
                                  ? 'Finalizada'
                                  : o.status === 'cancelled'
                                  ? 'Cancelada'
                                  : o.status === 'waiting'
                                  ? 'Aguardando'
                                  : 'Em andamento'}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-xs min-w-[140px]">
                              <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                                {o.client_name}
                              </div>
                              {o.client_reg_number && (
                                <div className="text-[11px] font-mono text-zinc-500">
                                  {o.client_reg_number}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-xs min-w-[230px] max-w-[320px]">
                              <div className="space-y-1">
                                <div className="text-zinc-800 dark:text-zinc-200 leading-snug">
                                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                    Coleta:{' '}
                                  </span>
                                  {o.pickup_address}
                                  {o.pickup_neighborhood ? ` (${o.pickup_neighborhood})` : ''}
                                </div>
                                <div className="text-zinc-800 dark:text-zinc-200 leading-snug">
                                  <span className="font-semibold text-orange-700 dark:text-orange-400">
                                    Entrega:{' '}
                                  </span>
                                  {o.delivery_address}
                                  {o.delivery_neighborhood ? ` (${o.delivery_neighborhood})` : ''}
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-xs whitespace-nowrap">
                              {o.courier_name ? (
                                <span className="font-medium text-zinc-800 dark:text-zinc-200">
                                  {o.courier_name}
                                </span>
                              ) : (
                                <span className="text-zinc-400">—</span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right text-xs font-mono font-bold tabular-nums whitespace-nowrap text-zinc-900 dark:text-white">
                              {formatCurrency(orderVal)}
                            </td>
                            <td className="px-4 py-3 text-xs text-zinc-500 whitespace-nowrap">
                              {deletedIso ? formatDateTime(deletedIso) : '—'}
                            </td>
                            <td className="px-4 py-3 text-xs whitespace-nowrap">
                              <span
                                className={`px-2 py-0.5 rounded font-semibold ${
                                  daysLeft <= 3
                                    ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                    : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                }`}
                              >
                                {daysLeft === 0
                                  ? 'Expira hoje'
                                  : daysLeft === 1
                                  ? '1 dia'
                                  : `${daysLeft} dias`}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={restoringOrderId === o.id}
                                  onClick={() => handleRestoreOrder(o)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                  {restoringOrderId === o.id ? 'Restaurando...' : 'Restaurar'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmPermanentDeleteOrder(o)}
                                  title="Apagar definitivamente"
                                  className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-semibold"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* SECTION: CHAT */}
        {section === 'chat' && (
          <ChatPanel
            user={user}
            threads={chatThreads}
            latestIncomingMessage={latestIncomingMessage}
            latestDeletedMessage={latestDeletedMessage}
            onThreadsUpdated={onRefreshChatThreads}
          />
        )}

        {/* SECTION: ZONES */}
        {section === 'zones' && (
          <ZonesPanel
            zones={zones}
            settings={settings}
            companyName={settings.company_name}
            onRefresh={onRefresh}
          />
        )}

        {/* SECTION: ENVIAR AVISO */}
        {section === 'notices' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <form
              onSubmit={handleSendNotice}
              className="lg:col-span-6 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 space-y-4"
            >
              <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300">
                Enviar Aviso Sonoro
              </h2>
              <p className="text-xs text-blue-700 dark:text-blue-300">
                O aviso aparece na tela com som de notificação imediato no aparelho de quem recebe.
              </p>

              <div>
                <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Destinatário</label>
                <SearchableSelect
                  value={noticeTargetType}
                  allowClear={false}
                  onChange={(val) => {
                    setNoticeTargetType(val as any);
                    setNoticeTargetUserId('');
                  }}
                  placeholder="Buscar destinatário..."
                  options={[
                    { value: 'all', label: 'Para todo mundo ao mesmo tempo' },
                    { value: 'all_clients', label: 'Para todos os clientes' },
                    { value: 'all_couriers', label: 'Para todos os motoboys' },
                    { value: 'client', label: 'Para um cliente específico' },
                    { value: 'courier', label: 'Para um motoboy específico' },
                  ]}
                />
              </div>

              {(noticeTargetType === 'client' || noticeTargetType === 'courier') && (
                <div>
                  <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    Selecione o {noticeTargetType === 'client' ? 'Cliente' : 'Motoboy'}
                  </label>
                  <SearchableSelect
                    required
                    value={noticeTargetUserId}
                    onChange={(val) => setNoticeTargetUserId(val)}
                    placeholder={`Digite o nome ou código do ${noticeTargetType === 'client' ? 'cliente' : 'motoboy'}...`}
                    emptyLabel="Escolha..."
                    emptySearchText={`Nenhum ${noticeTargetType === 'client' ? 'cliente' : 'motoboy'} encontrado.`}
                    options={(noticeTargetType === 'client' ? approvedClients : approvedCouriers).map(
                      (u) => ({
                        value: String(u.id),
                        label: `${u.full_name} (${u.registration_number})`,
                        sublabel: [u.plate, u.phone, u.neighborhood].filter(Boolean).join(' · ') || undefined,
                        keywords: `${u.full_name} ${u.registration_number} ${u.phone || ''} ${u.plate || ''} ${u.neighborhood || ''}`,
                      })
                    )}
                  />
                </div>
              )}

              <div>
                <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Título</label>
                <input
                  type="text"
                  value={noticeTitle}
                  onChange={(e) => setNoticeTitle(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Mensagem</label>
                <textarea
                  rows={3}
                  required
                  value={noticeMsg}
                  onChange={(e) => setNoticeMsg(e.target.value)}
                  placeholder="Digite o comunicado..."
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />
              </div>

              {noticeConfirmation && !noticeConfirmation.open && (
                <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2.5 flex items-start justify-between gap-2 text-xs text-emerald-900 dark:text-emerald-200">
                  <div className="flex items-start gap-2 min-w-0">
                    <span className="mt-0.5 w-4 h-4 rounded-full bg-emerald-600 text-white inline-flex items-center justify-center shrink-0">
                      <Check className="w-3 h-3" />
                    </span>
                    <div className="min-w-0">
                      <div className="font-bold">Último aviso entregue com sucesso</div>
                      <div className="truncate">
                        Para: <strong>{noticeConfirmation.recipientLabel}</strong> ·{' '}
                        {formatDateTime(noticeConfirmation.sentAt)}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setNoticeConfirmation(null)}
                    className="p-0.5 text-emerald-700 dark:text-emerald-300 hover:opacity-75 shrink-0"
                    aria-label="Fechar confirmação"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={sendingNotice}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold"
              >
                <Send className="w-4 h-4" />
                {sendingNotice ? 'Enviando...' : 'Enviar Aviso com Som'}
              </button>
            </form>

            <div className="lg:col-span-6 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 space-y-3">
              <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                Últimos Avisos Enviados ({notices.length})
              </h3>
              <div className="space-y-2.5 max-h-[34rem] overflow-y-auto">
                {notices.map((n) => {
                  const reads = Array.isArray(n.reads) ? n.reads : [];
                  const readIdSet = new Set(reads.map((r) => r.user_id));
                  const expectedRecipients =
                    n.target_type === 'all'
                      ? [...approvedClients, ...approvedCouriers]
                      : n.target_type === 'all_clients'
                      ? approvedClients
                      : n.target_type === 'all_couriers'
                      ? approvedCouriers
                      : users.filter((u) => u.id === n.target_user_id);
                  const unreadRecipients = expectedRecipients.filter((u) => !readIdSet.has(u.id));
                  const totalExpected = Math.max(expectedRecipients.length, reads.length);
                  return (
                    <div
                      key={n.id}
                      className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20 p-3 text-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold text-purple-900 dark:text-purple-300">{n.title}</div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-100 dark:bg-sky-950 text-sky-800 dark:text-sky-300 text-[10px] font-bold">
                            <Eye className="w-2.5 h-2.5" />
                            Lido por {reads.length}/{totalExpected}
                          </span>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold">
                            <Check className="w-2.5 h-2.5" />
                            Entregue
                          </span>
                        </div>
                      </div>
                      <p className="text-zinc-600 dark:text-zinc-300 text-xs mt-0.5">{n.message}</p>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                        Para: <span className="font-semibold text-zinc-700 dark:text-zinc-200">{formatNoticeRecipient(n.target_type, n.target_user_id)}</span> · {formatDateTime(n.created_at)}
                      </div>
                      {(reads.length > 0 || unreadRecipients.length > 0) && (
                        <details className="mt-2 text-[11px]">
                          <summary className="cursor-pointer font-semibold text-blue-700 dark:text-blue-300 select-none">
                            Ver confirmação de leitura
                          </summary>
                          <div className="mt-1.5 space-y-1.5 pl-2 border-l-2 border-blue-200 dark:border-blue-800">
                            <div>
                              <span className="font-bold text-emerald-700 dark:text-emerald-300">
                                Já leram ({reads.length}):
                              </span>{' '}
                              {reads.length === 0 ? (
                                <span className="text-zinc-500">Ninguém ainda</span>
                              ) : (
                                <ul className="mt-0.5 space-y-0.5 text-zinc-700 dark:text-zinc-200">
                                  {reads.map((r) => (
                                    <li key={r.user_id}>
                                      ✓ {r.full_name}
                                      {r.registration_number ? ` (${r.registration_number})` : ''} —{' '}
                                      <span className="text-zinc-500">{formatDateTime(r.read_at)}</span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                            {unreadRecipients.length > 0 && (
                              <div>
                                <span className="font-bold text-amber-700 dark:text-amber-300">
                                  Ainda não leram ({unreadRecipients.length}):
                                </span>{' '}
                                <span className="text-zinc-600 dark:text-zinc-300">
                                  {unreadRecipients
                                    .map((u) =>
                                      u.registration_number
                                        ? `${u.full_name} (${u.registration_number})`
                                        : u.full_name
                                    )
                                    .join(', ')}
                                </span>
                              </div>
                            )}
                          </div>
                        </details>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {noticeConfirmation?.open && (
              <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
                <div className="bg-white dark:bg-zinc-900 border-2 border-emerald-500 rounded-2xl max-w-md w-full p-5 sm:p-6 space-y-4 shadow-2xl">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                        <Check className="w-6 h-6 stroke-[3]" />
                      </div>
                      <div>
                        <h3 className="font-display text-lg font-extrabold text-emerald-700 dark:text-emerald-300">
                          Aviso entregue com sucesso!
                        </h3>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                          {formatDateTime(noticeConfirmation.sentAt)}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setNoticeConfirmation((prev) => (prev ? { ...prev, open: false } : null))
                      }
                      className="p-1 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      aria-label="Fechar"
                    >
                      <X className="w-5 h-5 text-zinc-400" />
                    </button>
                  </div>

                  <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 p-3.5 space-y-2 text-sm">
                    <div>
                      <span className="text-[11px] font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300 block">
                        Enviado para
                      </span>
                      <span className="font-extrabold text-zinc-900 dark:text-white">
                        {noticeConfirmation.recipientLabel}
                      </span>
                    </div>
                    <div className="border-t border-emerald-200/70 dark:border-emerald-800/70 pt-2">
                      <span className="text-[11px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400 block">
                        {noticeConfirmation.title}
                      </span>
                      <p className="text-xs text-zinc-700 dark:text-zinc-200 mt-0.5 whitespace-pre-wrap">
                        {noticeConfirmation.message}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setNoticeConfirmation((prev) => (prev ? { ...prev, open: false } : null))
                    }
                    className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold"
                  >
                    OK, Entendi
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* SECTION: SETTINGS + SOUND RINGTONES + DISCRETE ADMIN PASSWORD TAB */}
        {section === 'settings' && (
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800 pb-4">
              <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300">Configurações</h2>
              <div className="flex flex-wrap items-center gap-1 p-1 bg-zinc-950 rounded-lg">
                <button
                  type="button"
                  onClick={() => setSettingsSubTab('general')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                    settingsSubTab === 'general'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  Empresa e PIX
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsSubTab('sound')}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md ${
                    settingsSubTab === 'sound'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <Volume2 className="w-3 h-3" />
                  Som (MP3) e Permissões
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsSubTab('whatsapp')}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md ${
                    settingsSubTab === 'whatsapp'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <MessageCircle className="w-3 h-3" />
                  WhatsApp Auto
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsSubTab('security')}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md ${
                    settingsSubTab === 'security'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <Lock className="w-3 h-3" />
                  Trocar Senha Admin
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsSubTab('backups')}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md ${
                    settingsSubTab === 'backups'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'text-zinc-300 hover:text-white'
                  }`}
                >
                  <Database className="w-3 h-3" />
                  Backups Diários
                </button>
              </div>
            </div>

            {settingsSubTab === 'general' && (
              <form onSubmit={handleSaveSettings} className="space-y-5 max-w-2xl">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Nome da Empresa (Rodapé e PIX)</label>
                    <input
                      type="text"
                      value={companyName}
                      onChange={(e) => setCompanyName(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">Telefone da Empresa</label>
                    <input
                      type="text"
                      value={companyPhone}
                      onChange={(e) => setCompanyPhone(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                </div>

                {(() => {
                  const bh = getBusinessHoursStatus();
                  return (
                    <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 p-4 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex items-center gap-2 text-sm font-bold text-purple-900 dark:text-purple-200">
                          <Clock className="w-4 h-4 text-orange-600" />
                          Horário de Funcionamento Padrão
                        </div>
                        <span
                          className={`text-[11px] font-bold px-2.5 py-0.5 rounded ${
                            bh.isOpen
                              ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                              : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          {bh.isOpen
                            ? `Aberto agora (${bh.currentTimeLabel})`
                            : `Fora do expediente para imediatas (${bh.currentTimeLabel})`}
                        </span>
                      </div>
                      <p className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                        {BUSINESS_HOURS_SUMMARY}
                      </p>
                      <p className="text-[11px] text-blue-700 dark:text-blue-300">
                        Bloqueio ativo somente para corridas imediatas solicitadas pelos clientes. Corridas agendadas são permitidas normalmente, inclusive antes das 08h, após às 18h, sábados à tarde ou domingos.
                      </p>
                    </div>
                  );
                })()}

                <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4 space-y-4">
                  <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">Seção PIX — Chaves Editáveis</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium mb-1">
                        Chave PIX 1 (CNPJ — Com Nota Fiscal)
                      </label>
                      <input
                        type="text"
                        value={pixKey1}
                        onChange={(e) => setPixKey1(e.target.value)}
                        className="w-full px-3.5 py-2 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium mb-1">
                        Chave PIX 2 (Telefone — Sem Nota Fiscal)
                      </label>
                      <input
                        type="text"
                        value={pixKey2}
                        onChange={(e) => setPixKey2(e.target.value)}
                        className="w-full px-3.5 py-2 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium mb-1">
                        Chave PIX 3 (Opcional — preencher depois)
                      </label>
                      <input
                        type="text"
                        value={pixKey3}
                        onChange={(e) => setPixKey3(e.target.value)}
                        placeholder="Preencher depois (CNPJ, telefone, e-mail ou aleatória)"
                        className="w-full px-3.5 py-2 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium mb-1">
                        Identificação da Chave PIX 3 (opcional)
                      </label>
                      <input
                        type="text"
                        value={pixKey3Label}
                        onChange={(e) => setPixKey3Label(e.target.value)}
                        placeholder="Ex: CNPJ ou Telefone (opcional)"
                        className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium mb-1">
                      Porcentagem Extra do Botão FULL (%)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={fullExtraPercent}
                      onChange={(e) => setFullExtraPercent(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">
                      Taxa Mínima de Cancelamento Padrão (R$)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      value={defaultCancelFee}
                      onChange={(e) => setDefaultCancelFee(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                </div>

                <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4">
                  <div className="rounded-xl border border-orange-200 dark:border-orange-900/60 bg-orange-50/70 dark:bg-orange-950/20 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-purple-900 dark:text-purple-300">
                          Som de Corrida Nova + Fala &ldquo;Super Express&rdquo;
                        </div>
                        <div className="text-xs text-zinc-600 dark:text-zinc-300 truncate mt-0.5">
                          Ativo agora: <strong>{settings.custom_ringtone_name || getActiveRingtoneSummary().appName || `${MAIN_RINGTONE_NAME} (som padrão)`}</strong>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            unlockAudioContext();
                            playNewOrderVoiceAlert(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                          Testar Som
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            unlockAudioContext();
                            playPrioritySirenAlert(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold"
                        >
                          <Siren className="w-3.5 h-3.5" />
                          Testar Sirene (Full/Agendada)
                        </button>
                        <button
                          type="button"
                          onClick={() => setSettingsSubTab('sound')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          Opções de Som
                        </button>
                      </div>
                    </div>
                    <AudioFilePicker
                      compact
                      disabled={uploadingRingtone}
                      onFileSelected={processAppRingtoneFile}
                      onFeedbackError={notifyErr}
                    />
                  </div>
                </div>

                <div className="sticky bottom-2 z-20 pt-2">
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-zinc-900/95 backdrop-blur px-4 py-3 flex items-center justify-end shadow-lg">
                    <button
                      type="submit"
                      disabled={savingSettings}
                      className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold shadow-sm"
                    >
                      {savingSettings ? 'Salvando...' : 'Salvar Configurações'}
                    </button>
                  </div>
                </div>
              </form>
            )}

            {settingsSubTab === 'sound' && (() => {
              const ringtoneSummary = getActiveRingtoneSummary();
              const activeFileName = settings.custom_ringtone_name || ringtoneSummary.appName;
              return (
              <div className="space-y-4 max-w-2xl">
                <div className="rounded-xl border border-orange-200 dark:border-orange-900/60 bg-orange-50/70 dark:bg-orange-950/20 p-4 space-y-4">
                  <div>
                    <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                      Som de Corrida Nova + Fala &ldquo;Super Express&rdquo;
                    </h3>
                    <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                      Corrida normal: toca o som selecionado → fala <strong>&ldquo;Super Express&rdquo;</strong>. Corrida <strong>Full ou Agendada</strong>: toca uma <strong>Sirene alta e distinta</strong> → fala <strong>&ldquo;Super Express! Nova corrida!&rdquo;</strong>. Mensagens comuns continuam com som suave.
                    </p>
                  </div>

                  <div className="rounded-lg border border-orange-200/80 dark:border-orange-900/50 bg-white dark:bg-zinc-900 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                          Som ativo no aplicativo
                        </div>
                        <div className="text-sm font-bold text-zinc-900 dark:text-white truncate">
                          {activeFileName ? `🎵 ${activeFileName}` : `🔊 ${MAIN_RINGTONE_NAME} (som padrão)`}
                        </div>
                      </div>

                      {activeFileName && (
                        <button
                          type="button"
                          disabled={uploadingRingtone}
                          onClick={handleResetAppRingtone}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 text-xs font-semibold hover:bg-red-50 dark:hover:bg-red-950/30"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Usar som padrão
                        </button>
                      )}
                    </div>

                    <AudioFilePicker
                      disabled={uploadingRingtone}
                      onFileSelected={processAppRingtoneFile}
                      onFeedbackError={notifyErr}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        unlockAudioContext();
                        playNewOrderVoiceAlert(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                    >
                      <Volume2 className="w-4 h-4" />
                      Testar Som + Fala &ldquo;Super Express&rdquo;
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        unlockAudioContext();
                        playPrioritySirenAlert(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-sm"
                    >
                      <Siren className="w-4 h-4" />
                      Testar Sirene (Full / Agendada)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        unlockAudioContext();
                        playNoticeChime(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                      Testar Som Suave
                    </button>
                  </div>
                </div>

                {(onOpenPermissions || onOpenAudioCenter) && (
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-bold text-zinc-900 dark:text-white">
                        Áudio em 2º Plano, Repetições e Permissões
                      </h4>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                        Configure volume, tipo de alerta, áudio contínuo com tela apagada, testes de push e permissões.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {onOpenAudioCenter && (
                        <button
                          type="button"
                          onClick={onOpenAudioCenter}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold"
                        >
                          <Volume2 className="w-4 h-4" />
                          Central de Áudio Contínuo e Alertas
                        </button>
                      )}
                      {onOpenPermissions && (
                        <button
                          type="button"
                          onClick={onOpenPermissions}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-950 dark:bg-zinc-800 hover:bg-zinc-800 text-white text-xs font-bold"
                        >
                          <ShieldCheck className="w-4 h-4 text-emerald-400" />
                          Gerenciar Permissões
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
              );
            })()}

            {settingsSubTab === 'whatsapp' && (
              <div className="space-y-8">
                {/* 1. Automatic Courier Ride Alerts via Direct WhatsApp (Text + Audio) */}
                <div className="rounded-2xl border-2 border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 p-5 space-y-5 max-w-4xl">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <MessageCircle className="w-5 h-5 text-emerald-600" />
                        <h3 className="font-display text-base font-bold text-emerald-950 dark:text-emerald-100">
                          Alerta Automático para Motoboys no WhatsApp (Texto + Áudio)
                        </h3>
                      </div>
                      <p className="text-xs text-zinc-700 dark:text-zinc-300 mt-1">
                        Quando chegar uma nova corrida, dispara automaticamente pelo WhatsApp da Central{' '}
                        <strong>(Texto completo + Áudio sonoro)</strong> seguindo a fila de proximidade: primeiro o motoboy mais próximo, depois o seguinte e assim por diante.
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border ${
                        courierWaStatus?.connectionState === 'connected'
                          ? 'bg-emerald-600 text-white border-emerald-700'
                          : courierWaStatus?.connectionState === 'qr_ready' ||
                            courierWaStatus?.connectionState === 'pairing_ready' ||
                            courierWaStatus?.connectionState === 'connecting'
                          ? 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800'
                          : 'bg-zinc-100 text-zinc-700 border-zinc-300 dark:bg-zinc-900 dark:text-zinc-300 dark:border-zinc-700'
                      }`}
                    >
                      {courierWaStatus?.connectionState === 'connected'
                        ? `Conectado: ${courierWaStatus.connectedPhone || courierWaConfig.sender_phone}`
                        : courierWaStatus?.connectionState === 'qr_ready'
                        ? 'Aguardando leitura do QR Code'
                        : courierWaStatus?.connectionState === 'pairing_ready'
                        ? 'Aguardando código no celular'
                        : courierWaStatus?.connectionState === 'connecting'
                        ? 'Conectando...'
                        : 'Desconectado'}
                    </span>
                  </div>

                  {/* Connection Box: QR Code / 8-digit Pairing Code */}
                  <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-white dark:bg-zinc-950 p-4 space-y-4">
                    {courierWaStatus?.connectionState === 'connected' ? (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0" />
                          <div className="text-xs sm:text-sm">
                            <div className="font-bold text-emerald-900 dark:text-emerald-200">
                              WhatsApp conectado e pronto para disparos automáticos!
                            </div>
                            <div className="text-zinc-600 dark:text-zinc-400">
                              Número ativo: <strong>{courierWaStatus.connectedPhone || courierWaConfig.sender_phone}</strong>
                              {courierWaStatus.connectedName ? ` (${courierWaStatus.connectedName})` : ''}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={connectingCourierWa}
                          onClick={handleDisconnectCourierWa}
                          className="px-3.5 py-2 rounded-lg border border-red-300 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/40 text-xs font-bold disabled:opacity-50"
                        >
                          Desconectar WhatsApp
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            disabled={connectingCourierWa}
                            onClick={() => handleConnectCourierWa('qr')}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                          >
                            <QrCode className="w-4 h-4" />
                            {connectingCourierWa ? 'Gerando...' : 'Gerar QR Code para Conectar'}
                          </button>
                          <button
                            type="button"
                            disabled={connectingCourierWa}
                            onClick={() => handleConnectCourierWa('pairing')}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold disabled:opacity-50"
                          >
                            <Smartphone className="w-4 h-4" />
                            Conectar por Código ({courierWaConfig.sender_phone})
                          </button>
                        </div>

                        {courierWaStatus?.qrDataUrl && (
                          <div className="flex flex-wrap items-center gap-5 p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
                            <img
                              src={courierWaStatus.qrDataUrl}
                              alt="QR Code WhatsApp Central"
                              className="w-48 h-48 rounded-lg bg-white p-2 border border-zinc-200"
                            />
                            <div className="space-y-1.5 text-xs text-zinc-700 dark:text-zinc-300 max-w-sm">
                              <div className="font-bold text-sm text-emerald-800 dark:text-emerald-300">
                                Escaneie com o WhatsApp {courierWaConfig.sender_phone}:
                              </div>
                              <p>1. Abra o WhatsApp no celular.</p>
                              <p>2. Toque em <strong>Dispositivos conectados → Conectar dispositivo</strong>.</p>
                              <p>3. Aponte a câmera para este QR Code.</p>
                              <p className="text-[11px] text-zinc-500">
                                Após conectar, o sistema envia automaticamente mesmo em segundo plano.
                              </p>
                            </div>
                          </div>
                        )}

                        {courierWaStatus?.pairingCode && (
                          <div className="p-4 rounded-xl bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 space-y-2">
                            <div className="text-xs font-bold text-purple-900 dark:text-purple-200">
                              Digite este código no WhatsApp ({courierWaConfig.sender_phone}):
                            </div>
                            <div className="text-2xl font-mono font-extrabold tracking-widest text-purple-800 dark:text-purple-100">
                              {courierWaStatus.pairingCode}
                            </div>
                            <p className="text-[11px] text-zinc-600 dark:text-zinc-300">
                              No WhatsApp do celular: <strong>Dispositivos conectados → Conectar dispositivo → Conectar com número de telefone</strong>.
                            </p>
                          </div>
                        )}

                        {courierWaStatus?.lastError && (
                          <div className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg px-3 py-2">
                            {courierWaStatus.lastError}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Settings Form: Sender Phone + Text + Audio */}
                  <form onSubmit={handleSaveCourierWaConfig} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                          Número WhatsApp Disparador
                        </label>
                        <input
                          type="text"
                          value={courierWaConfig.sender_phone}
                          onChange={(e) =>
                            setCourierWaConfig((prev) => ({
                              ...prev,
                              sender_phone: maskPhone(e.target.value),
                            }))
                          }
                          placeholder="(41) 99735-2699"
                          className="w-full px-3 py-2 text-xs font-semibold rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                        />
                      </div>

                      <label className="flex items-center gap-2 px-3 py-2 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-zinc-950 text-xs font-bold cursor-pointer self-end">
                        <input
                          type="checkbox"
                          checked={courierWaConfig.enabled}
                          onChange={(e) =>
                            setCourierWaConfig((prev) => ({ ...prev, enabled: e.target.checked }))
                          }
                          className="accent-emerald-600"
                        />
                        <span>Disparo automático ativado</span>
                      </label>

                      <label className="flex items-center gap-2 px-3 py-2 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-zinc-950 text-xs font-bold cursor-pointer self-end">
                        <input
                          type="checkbox"
                          checked={courierWaConfig.send_audio}
                          onChange={(e) =>
                            setCourierWaConfig((prev) => ({
                              ...prev,
                              send_audio: e.target.checked,
                            }))
                          }
                          className="accent-emerald-600"
                        />
                        <Volume2 className="w-4 h-4 text-emerald-600" />
                        <span>Enviar Áudio + Texto juntos</span>
                      </label>
                    </div>

                    {/* Preview of Audio sent to Couriers */}
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 p-3">
                      <div className="text-xs">
                        <div className="font-bold text-purple-900 dark:text-purple-200">
                          Prévia do áudio enviado automaticamente no WhatsApp do motoboy:
                        </div>
                        <div className="text-zinc-500">
                          Toque de chamada + voz: &ldquo;Super Express! Nova corrida disponível!&rdquo;
                        </div>
                      </div>
                      <audio
                        controls
                        preload="none"
                        src="/whatsapp-alerta-corrida.mp3"
                        className="h-9 max-w-xs"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="submit"
                        disabled={savingCourierWaConfig}
                        className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold disabled:opacity-50"
                      >
                        {savingCourierWaConfig ? 'Salvando...' : 'Salvar Config. Motoboys'}
                      </button>

                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={courierWaTestPhone}
                          onChange={(e) => setCourierWaTestPhone(maskPhone(e.target.value))}
                          placeholder="WhatsApp destino teste"
                          className="px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 w-44"
                        />
                        <button
                          type="button"
                          disabled={testingCourierWa}
                          onClick={() => handleTestCourierWa(false)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                        >
                          <Send className="w-3.5 h-3.5" />
                          {testingCourierWa ? 'Enviando...' : 'Testar Texto + Áudio'}
                        </button>
                      </div>
                    </div>
                  </form>

                  {/* Recent Courier WhatsApp Dispatches */}
                  {courierWaOutbox.length > 0 && (
                    <div className="border-t border-emerald-200 dark:border-emerald-900 pt-3 space-y-2">
                      <div className="text-xs font-bold text-purple-900 dark:text-purple-300">
                        Últimos disparos WhatsApp para Motoboys ({courierWaOutbox.length})
                      </div>
                      <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl bg-white dark:bg-zinc-950">
                        <table className="w-full text-xs">
                          <thead className="bg-zinc-950 text-zinc-200">
                            <tr>
                              <th className="text-left px-3 py-2">Horário</th>
                              <th className="text-left px-3 py-2">Corrida</th>
                              <th className="text-left px-3 py-2">Motoboy</th>
                              <th className="text-left px-3 py-2">WhatsApp</th>
                              <th className="text-left px-3 py-2">Enviado</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                            {courierWaOutbox.slice(0, 15).map((item) => (
                              <tr key={item.id}>
                                <td className="px-3 py-2 text-zinc-500 whitespace-nowrap">
                                  {formatDateTime(item.created_at)}
                                </td>
                                <td className="px-3 py-2 font-mono font-bold text-purple-800 dark:text-purple-300">
                                  {item.order_code}
                                </td>
                                <td className="px-3 py-2 font-semibold">{item.courier_name}</td>
                                <td className="px-3 py-2">{item.phone || '—'}</td>
                                <td className="px-3 py-2">
                                  <span
                                    className={`px-2 py-0.5 rounded font-bold ${
                                      item.status === 'sent'
                                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                        : item.status === 'partial'
                                        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                                        : 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                    }`}
                                    title={item.error || undefined}
                                  >
                                    {item.status === 'sent'
                                      ? 'Texto + Áudio OK'
                                      : item.status === 'partial'
                                      ? `${item.text_sent ? 'Texto OK' : ''}${item.audio_sent ? ' Áudio OK' : ''}`
                                      : item.error || 'Falhou'}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>

                {/* 2. Existing Client Stage Notifications (Preserved Intact) */}
                <form onSubmit={handleSaveWaConfig} className="space-y-5 max-w-3xl">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/25 p-4">
                    <div>
                      <h3 className="font-display text-base font-bold text-emerald-900 dark:text-emerald-200">
                        Mensagens Automáticas por WhatsApp aos Clientes
                      </h3>
                      <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                        Avisa o cliente a cada etapa da entrega (com link de rastreio ao vivo). Use envio 100% automático via Webhook API ou envio rápido em 1 clique na Central.
                      </p>
                    </div>
                    <label className="inline-flex items-center gap-2 cursor-pointer px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-emerald-300 dark:border-emerald-800 text-xs font-bold">
                      <input
                        type="checkbox"
                        checked={waConfig.enabled}
                        onChange={(e) =>
                          setWaConfig((prev) => ({ ...prev, enabled: e.target.checked }))
                        }
                        className="accent-emerald-600"
                      />
                      <span>{waConfig.enabled ? 'Ativado' : 'Desativado'}</span>
                    </label>
                  </div>

                  <div>
                    <div className="text-xs font-bold text-purple-900 dark:text-purple-300 mb-2">
                      Etapas em que o aviso é disparado:
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(
                        [
                          ['created', 'Corrida criada'],
                          ['accepted', 'Motoboy aceitou'],
                          ['arrived', 'Chegou na coleta'],
                          ['collected', 'Pedido coletado'],
                          ['in_transit', 'Em rota de entrega'],
                          ['delivered', 'Entregue'],
                          ['cancelled', 'Cancelada'],
                        ] as Array<[WhatsAppNotifyStage, string]>
                      ).map(([stageKey, stageLabel]) => {
                        const checked = Boolean(waConfig.notify_stages?.[stageKey]);
                        return (
                          <label
                            key={stageKey}
                            className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-semibold cursor-pointer ${
                              checked
                                ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                                : 'border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-600 dark:text-zinc-300'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setWaConfig((prev) => ({
                                  ...prev,
                                  notify_stages: {
                                    ...prev.notify_stages,
                                    [stageKey]: !checked,
                                  },
                                }));
                              }}
                              className="accent-emerald-600"
                            />
                            <span>{stageLabel}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <p className="text-xs text-blue-700 dark:text-blue-300 font-medium">
                    📍 O link simples de rastreamento ao vivo é anexado automaticamente em todas as mensagens de andamento.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                    <div>
                      <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                        URL do Webhook API WhatsApp (opcional — Evolution / Z-API / Gateway)
                      </label>
                      <input
                        type="url"
                        value={waConfig.webhook_url}
                        onChange={(e) =>
                          setWaConfig((prev) => ({ ...prev, webhook_url: e.target.value }))
                        }
                        placeholder="https://seu-gateway-whatsapp.com/send"
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                        Token / API Key do Webhook (opcional)
                      </label>
                      <input
                        type="password"
                        value={waConfig.webhook_token}
                        onChange={(e) =>
                          setWaConfig((prev) => ({ ...prev, webhook_token: e.target.value }))
                        }
                        placeholder="Bearer token ou apikey"
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="submit"
                      disabled={savingWaConfig}
                      className="px-5 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold disabled:opacity-50"
                    >
                      {savingWaConfig ? 'Salvando...' : 'Salvar Configuração WhatsApp'}
                    </button>

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={waTestPhone}
                        onChange={(e) => setWaTestPhone(maskPhone(e.target.value))}
                        placeholder="Telefone p/ teste (41) 9..."
                        className="px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 w-44"
                      />
                      <button
                        type="button"
                        disabled={testingWa}
                        onClick={handleTestWaConfig}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {testingWa ? 'Testando...' : 'Testar Envio'}
                      </button>
                    </div>
                  </div>
                </form>

                <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="font-display text-sm font-bold text-purple-900 dark:text-purple-300">
                      Últimos Avisos Gerados ({waOutbox.length})
                    </h4>
                    {loadingWaConfig && (
                      <span className="text-xs text-zinc-500">Atualizando...</span>
                    )}
                  </div>
                  {waOutbox.length === 0 ? (
                    <p className="text-xs text-zinc-500">
                      Nenhuma notificação automática registrada ainda.
                    </p>
                  ) : (
                    <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                      <table className="w-full text-xs">
                        <thead className="bg-zinc-950 text-zinc-200">
                          <tr>
                            <th className="text-left px-3 py-2">Horário</th>
                            <th className="text-left px-3 py-2">Corrida</th>
                            <th className="text-left px-3 py-2">Cliente</th>
                            <th className="text-left px-3 py-2">Etapa</th>
                            <th className="text-left px-3 py-2">Status</th>
                            <th className="text-right px-3 py-2">Ação</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                          {waOutbox.slice(0, 25).map((item) => (
                            <tr key={item.id}>
                              <td className="px-3 py-2 text-zinc-500 whitespace-nowrap">
                                {formatDateTime(item.created_at)}
                              </td>
                              <td className="px-3 py-2 font-mono font-bold text-purple-800 dark:text-purple-300">
                                {item.order_code}
                              </td>
                              <td className="px-3 py-2 font-semibold">
                                {item.client_name}
                                {item.phone ? (
                                  <span className="text-zinc-500 font-normal ml-1">
                                    ({item.phone})
                                  </span>
                                ) : null}
                              </td>
                              <td className="px-3 py-2">{item.stage}</td>
                              <td className="px-3 py-2">
                                <span
                                  className={`px-2 py-0.5 rounded font-bold ${
                                    item.sent_via_webhook
                                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                      : item.webhook_error
                                      ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                                  }`}
                                  title={item.webhook_error || undefined}
                                >
                                  {item.sent_via_webhook
                                    ? 'Enviado API'
                                    : item.webhook_error
                                    ? 'Falha API'
                                    : 'Pronto p/ envio'}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right">
                                {item.wa_url && (
                                  <a
                                    href={item.wa_url}
                                    target="superexpress_whatsapp"
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                                  >
                                    Abrir WhatsApp
                                  </a>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {settingsSubTab === 'security' && (
              <form onSubmit={handleChangeAdminPassword} className="space-y-4 max-w-md">
                <div className="flex items-center gap-2 text-sm text-blue-700 dark:text-blue-300">
                  <KeyRound className="w-4 h-4 text-orange-600" />
                  <span>Atualize a senha de acesso administrativo da Central.</span>
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Senha atual</label>
                  <PasswordInput
                    required
                    value={currentAdminPass}
                    onChange={(e) => setCurrentAdminPass(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Nova senha</label>
                  <PasswordInput
                    required
                    minLength={6}
                    value={newAdminPass}
                    onChange={(e) => setNewAdminPass(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-1">Confirmar nova senha</label>
                  <PasswordInput
                    required
                    minLength={6}
                    value={confirmAdminPass}
                    onChange={(e) => setConfirmAdminPass(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold"
                >
                  Atualizar Senha Admin
                </button>
              </form>
            )}

            {settingsSubTab === 'backups' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                      Backup Automático Diário do Banco de Dados
                    </h3>
                    <p className="text-xs text-zinc-500">
                      Todos os dados são salvos diariamente de forma automática (retenção dos últimos 30 dias).
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={runningBackup}
                    onClick={handleRunBackupNow}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    <Database className="w-4 h-4" />
                    {runningBackup ? 'Gerando...' : 'Gerar Backup Agora'}
                  </button>
                </div>

                {loadingBackups ? (
                  <p className="text-xs text-zinc-500">Carregando backups...</p>
                ) : backupsList.length === 0 ? (
                  <p className="text-xs text-zinc-500">Nenhum arquivo de backup encontrado ainda.</p>
                ) : (
                  <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                    <table className="w-full text-sm">
                      <thead className="bg-zinc-950 text-xs text-zinc-200">
                        <tr>
                          <th className="text-left px-4 py-2.5">Arquivo</th>
                          <th className="text-left px-4 py-2.5">Data</th>
                          <th className="text-right px-4 py-2.5">Tamanho</th>
                          <th className="text-right px-4 py-2.5">Download</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                        {backupsList.map((b) => (
                          <tr key={b.filename}>
                            <td className="px-4 py-2.5 font-mono text-xs font-semibold text-purple-800 dark:text-purple-300">
                              {b.filename}
                            </td>
                            <td className="px-4 py-2.5 text-xs text-zinc-500">
                              {formatDateTime(b.created_at)}
                            </td>
                            <td className="px-4 py-2.5 text-right text-xs font-mono tabular-nums">
                              {(b.size_bytes / 1024).toFixed(1)} KB
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => handleDownloadBackup(b.filename)}
                                className="inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-blue-300 dark:border-blue-700 text-blue-700 dark:text-blue-300 text-xs font-semibold hover:bg-blue-50 dark:hover:bg-blue-950/40"
                              >
                                <Download className="w-3.5 h-3.5" />
                                Baixar
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal: Designar Motoboy (APROVADOS + ONLINE + Busca rápida + Status/Bateria) */}
      {assignModalOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-lg w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between shrink-0">
              <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                Designar Motoboy — {assignModalOrder.order_code}
              </h3>
              <button type="button" onClick={() => setAssignModalOrder(null)}>
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>
            <div className="relative shrink-0">
              <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={assignCourierSearch}
                onChange={(e) => setAssignCourierSearch(e.target.value)}
                placeholder="Buscar motoboy pelo nome ou placa..."
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
              />
            </div>

            {sortedOnlineCouriersForModal.length === 0 ? (
              <div className="p-6 text-center text-sm text-zinc-500 border border-zinc-200 dark:border-zinc-800 rounded-xl">
                Nenhum motoboy Online encontrado.
              </div>
            ) : (
              <div className="space-y-2 flex-1 min-h-0 overflow-y-auto overscroll-contain">
                {sortedOnlineCouriersForModal.map(({ courier, distKm }) => {
                  const isBusy = activeCourierIds.has(courier.id);
                  return (
                    <div
                      key={courier.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 dark:border-zinc-800 p-3"
                    >
                      <div>
                        <div className="text-sm font-semibold flex flex-wrap items-center gap-2">
                          <span>{courier.full_name}</span>
                          <span className="text-xs font-bold">
                            {isBusy ? '🟡 Ocupado' : '🟢 Disponível'}
                          </span>
                          {courier.battery_level != null && (
                            <span
                              title={
                                courier.battery_updated_at
                                  ? `Atualizada em ${formatDateTime(courier.battery_updated_at)}`
                                  : undefined
                              }
                              className={`text-xs font-mono font-bold ${
                                courier.battery_level <= 15
                                  ? 'text-red-600'
                                  : courier.battery_level <= 30
                                  ? 'text-amber-500'
                                  : 'text-emerald-600'
                              }`}
                            >
                              🔋 {courier.battery_level}%
                              {courier.battery_updated_at && (
                                <span className="text-[10px] font-normal text-zinc-400 ml-1">
                                  ({formatShortTimeOrDate(courier.battery_updated_at)})
                                </span>
                              )}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-zinc-500 tabular-nums">
                          {courier.plate || 'Sem placa'} · Aprox. {distKm.toFixed(1)} km da coleta
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAssignCourier(assignModalOrder.id, courier.id)}
                        className="px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold"
                      >
                        Designar
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal: Ficha Completa do Cliente ou Motoboy */}
      {selectedPerson && (
        <PersonDetailModal
          person={users.find((u) => u.id === selectedPerson.id) || selectedPerson}
          zones={zones}
          couriers={approvedCouriers}
          orders={orders}
          payments={payments}
          onClose={() => setSelectedPerson(null)}
          onUpdated={onRefresh}
          onRequestBlock={(p) => setConfirmBlockUser(p)}
          onRequestDelete={(p) => setConfirmDeleteUser(p)}
        />
      )}

      {/* Modal: Aprovar Cadastro (com Forma de Pagamento + Zona/Preço) */}
      {approvingUser && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={confirmApprovalModal}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
              <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                Aprovar {approvingUser.role === 'client' ? 'Cliente' : 'Motoboy'}
              </h3>
              <button type="button" onClick={() => setApprovingUser(null)}>
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-4">
            <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 p-3 text-sm space-y-1">
              <div className="font-bold">
                {approvingUser.full_name}{' '}
                <span className="font-mono text-xs text-orange-600">
                  ({approvingUser.registration_number})
                </span>
              </div>
              <div className="text-xs text-zinc-500">
                {approvingUser.phone} · {approvingUser.email}
              </div>
              {approvingUser.address && (
                <div className="text-xs text-zinc-500">
                  {approvingUser.address} — {approvingUser.neighborhood}, {approvingUser.city}
                </div>
              )}
              {approvingUser.role === 'courier' && (
                <div className="text-xs text-zinc-500">
                  Placa: {approvingUser.plate || 'Não informada'}{' '}
                  {approvingUser.vehicle_model ? `· ${approvingUser.vehicle_model}` : ''}
                </div>
              )}
            </div>

            {approvingUser.role === 'client' ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1.5">
                    Forma de pagamento (somente a Central define)
                  </label>
                  <div className="space-y-1.5">
                    {[
                      { value: 'a_vista' as PaymentMethod, label: 'À Vista (no ato da corrida)' },
                      { value: 'dinheiro' as PaymentMethod, label: 'Dinheiro (no ato da corrida)' },
                      { value: 'pix' as PaymentMethod, label: 'Pix (no ato da corrida)' },
                      { value: 'bloco_semanal' as PaymentMethod, label: 'Semanal' },
                      { value: 'bloco_quinzenal' as PaymentMethod, label: 'Quinzenal' },
                      { value: 'bloco_mensal' as PaymentMethod, label: 'Mensal' },
                    ].map((opt) => (
                      <label
                        key={opt.value}
                        className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border text-sm cursor-pointer transition-colors ${
                          approvePaymentMethod === opt.value
                            ? 'border-orange-500 bg-orange-50/70 dark:bg-orange-950/30 font-semibold text-orange-900 dark:text-orange-200'
                            : 'border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-900'
                        }`}
                      >
                        <input
                          type="radio"
                          name="approve_payment_method"
                          value={opt.value}
                          checked={approvePaymentMethod === opt.value}
                          onChange={() => {
                            setApprovePaymentMethod(opt.value);
                            if (!isPeriodicPaymentMethod(opt.value)) {
                              setApproveDueDate('');
                            }
                          }}
                          className="accent-orange-600"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                {isPeriodicPaymentMethod(approvePaymentMethod) && (
                  <div className="rounded-xl border border-purple-200 dark:border-purple-900 bg-purple-50/60 dark:bg-purple-950/30 p-3 space-y-1.5">
                    <label className="block text-xs font-bold text-purple-900 dark:text-purple-200">
                      Data de vencimento do primeiro pagamento *
                    </label>
                    <input
                      type="date"
                      required
                      value={approveDueDate}
                      onChange={(e) => setApproveDueDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-purple-300 dark:border-purple-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                    <p className="text-[11px] text-blue-700 dark:text-blue-300">
                      O cliente não paga no ato da corrida — os valores ficam acumulados até o fechamento nessa data.
                    </p>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    Tabela de Preço do Cliente *
                  </label>
                  <SearchableSelect
                    required
                    value={approveZoneId}
                    onChange={(val) => setApproveZoneId(val)}
                    placeholder="Digite o nome da tabela..."
                    emptyLabel="Selecione a tabela deste cliente..."
                    emptySearchText="Nenhuma tabela encontrada."
                    options={zones.map((z) => ({
                      value: String(z.id),
                      label: z.name,
                      keywords: `${z.name} ${z.description || ''}`,
                    }))}
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    Chave PIX padrão
                  </label>
                  <SearchableSelect
                    allowClear={false}
                    value={String(approvePixSlot)}
                    onChange={(val) => {
                      const num = Number(val);
                      setApprovePixSlot(num === 3 ? 3 : num === 2 ? 2 : 1);
                    }}
                    placeholder="Buscar chave PIX..."
                    options={[
                      { value: '1', label: 'Chave PIX 1 (CNPJ — Com Nota Fiscal)' },
                      { value: '2', label: 'Chave PIX 2 (Telefone — Sem Nota Fiscal)' },
                      {
                        value: '3',
                        label: `${settings.pix_key_3_label?.trim() || 'Chave PIX 3'}${
                          settings.pix_key_3?.trim() ? ` (${settings.pix_key_3.trim()})` : ' (Opcional)'
                        }`,
                      },
                    ]}
                  />
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-orange-200 dark:border-orange-900 bg-orange-50/50 dark:bg-orange-950/20 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-orange-900 dark:text-orange-200">
                    Porcentagem Individual do Motoboy
                  </span>
                  <span className="text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                    Soma sempre 100%
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      Porcentagem do Motoboy (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      value={approveCourierPercentStr}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setApproveCourierPercentStr(raw);
                        const num = parseFloat(raw.replace(',', '.'));
                        if (!Number.isNaN(num)) {
                          const clamped = Math.min(100, Math.max(0, Number(num.toFixed(2))));
                          setApproveAdminPercentStr(String(Number((100 - clamped).toFixed(2))));
                        }
                      }}
                      className="w-full px-3 py-2 text-sm font-mono font-bold text-orange-700 dark:text-orange-300 rounded-lg border border-orange-300 dark:border-orange-800 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      Porcentagem da Central/Aplicativo (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      value={approveAdminPercentStr}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setApproveAdminPercentStr(raw);
                        const num = parseFloat(raw.replace(',', '.'));
                        if (!Number.isNaN(num)) {
                          const clamped = Math.min(100, Math.max(0, Number(num.toFixed(2))));
                          setApproveCourierPercentStr(String(Number((100 - clamped).toFixed(2))));
                        }
                      }}
                      className="w-full px-3 py-2 text-sm font-mono font-bold text-purple-800 dark:text-purple-300 rounded-lg border border-purple-300 dark:border-purple-800 bg-white dark:bg-zinc-950"
                    />
                  </div>
                </div>
              </div>
            )}

            </div>

            <div className="px-4 sm:px-6 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setApprovingUser(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={approvingSaving}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-orange-600 hover:bg-orange-700 text-white"
              >
                {approvingSaving ? 'Aprovando...' : 'Confirmar Aprovação'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Confirmar Exclusão de Corrida (move para a Lixeira por 30 dias) */}
      {confirmDeleteOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400">
              Mover para Lixeira — {confirmDeleteOrder.order_code}
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-300 overflow-y-auto">
              Tem certeza? A corrida sairá das listas ativas e do financeiro, mas ficará salva na{' '}
              <strong>Lixeira por 30 dias</strong> caso você precise restaurá-la depois.
            </p>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDeleteOrder(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => handleDeleteOrder(confirmDeleteOrder.id)}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white"
              >
                Mover para Lixeira
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirmar Exclusão Definitiva na Lixeira */}
      {confirmPermanentDeleteOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400">
              Apagar definitivamente — {confirmPermanentDeleteOrder.order_code}
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-300 overflow-y-auto">
              Esta ação apaga a corrida permanentemente da Lixeira e não poderá mais ser restaurada.
            </p>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmPermanentDeleteOrder(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deletingPermanentId === confirmPermanentDeleteOrder.id}
                onClick={() => handlePermanentDeleteOrder(confirmPermanentDeleteOrder)}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
              >
                {deletingPermanentId === confirmPermanentDeleteOrder.id
                  ? 'Apagando...'
                  : 'Apagar de vez'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirmar Exclusão de Registro no Histórico (Somente Central) */}
      {confirmDeleteHistory && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400">
              Excluir registro — {confirmDeleteHistory.order_code}
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-300 overflow-y-auto">
              Tem certeza? Esta ação remove apenas este registro da lista do Histórico e não pode ser desfeita. A corrida, os valores financeiros, relatórios e planilhas permanecem intactos.
            </p>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDeleteHistory(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => handleDeleteHistoryEntry(confirmDeleteHistory.id)}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white"
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirmar Exclusão de Cliente / Motoboy / Cadastro Pendente */}
      {confirmDeleteUser && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400">
              Excluir {confirmDeleteUser.full_name}
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-300 overflow-y-auto">
              Tem certeza? Esta ação não pode ser desfeita.
            </p>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDeleteUser(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={processingUserAction}
                onClick={() => handleDeleteUser(confirmDeleteUser)}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
              >
                {processingUserAction ? 'Excluindo...' : 'Confirmar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirmar Bloqueio / Desbloqueio de Cliente ou Motoboy */}
      {confirmBlockUser && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3
              className={`font-display text-lg font-bold shrink-0 ${
                confirmBlockUser.is_blocked === 1
                  ? 'text-blue-700 dark:text-blue-400'
                  : 'text-red-700 dark:text-red-400'
              }`}
            >
              {confirmBlockUser.is_blocked === 1
                ? 'Desbloquear acesso'
                : `Bloquear ${confirmBlockUser.role === 'courier' ? 'Motoboy' : 'Cliente'}`}
            </h3>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
              {confirmBlockUser.is_blocked === 1 ? (
                <p className="text-sm text-zinc-600 dark:text-zinc-300">
                  Deseja liberar novamente o acesso de{' '}
                  <strong>{confirmBlockUser.full_name}</strong>{' '}
                  <span className="font-mono text-xs">({confirmBlockUser.registration_number})</span> ao aplicativo?
                </p>
              ) : (
                <div className="space-y-2 text-sm text-zinc-600 dark:text-zinc-300">
                  <p>
                    Tem certeza que deseja bloquear{' '}
                    <strong>{confirmBlockUser.full_name}</strong>{' '}
                    <span className="font-mono text-xs">({confirmBlockUser.registration_number})</span>?
                  </p>
                  <div className="rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 p-3 text-xs text-red-800 dark:text-red-200">
                    Mensagem exibida ao tentar acessar:{' '}
                    <strong>
                      "
                      {confirmBlockUser.role === 'courier'
                        ? 'Acesso bloqueado — não está mais ativo na plataforma'
                        : 'Seu cadastro está bloqueado por pagamento em atraso. Regularize para voltar a utilizar.'}
                      "
                    </strong>
                  </div>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmBlockUser(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={processingUserAction}
                onClick={() => handleToggleBlockUser(confirmBlockUser)}
                className={`px-4 py-2 text-xs font-bold rounded-lg text-white disabled:opacity-50 ${
                  confirmBlockUser.is_blocked === 1
                    ? 'bg-blue-600 hover:bg-blue-700'
                    : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {processingUserAction
                  ? 'Salvando...'
                  : confirmBlockUser.is_blocked === 1
                  ? 'Confirmar Desbloqueio'
                  : 'Confirmar Bloqueio'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Lista de Clientes em Atraso (Prazo de 15 dias) */}
      {overdueModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-2xl w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-800 pb-3 shrink-0">
              <div>
                <h3 className="font-display text-lg font-bold text-amber-800 dark:text-amber-300">
                  ⚠️ Clientes em atraso ({overdueClients.length})
                </h3>
                <p className="text-xs text-zinc-500">
                  Tolerância de 15 dias após o vencimento. Clientes vencidos são bloqueados automaticamente até a regularização.
                </p>
              </div>
              <button type="button" onClick={() => setOverdueModalOpen(false)}>
                <X className="w-5 h-5 text-zinc-400 hover:text-zinc-700" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
            {overdueClients.length === 0 ? (
              <p className="text-sm text-zinc-500 py-6 text-center">
                Nenhum cliente em atraso no momento.
              </p>
            ) : (
              <div className="space-y-2.5">
                {overdueClients.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20 p-3.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="space-y-0.5">
                      <div className="text-sm font-bold text-zinc-900 dark:text-white flex flex-wrap items-center gap-2">
                        <span>{c.full_name}</span>
                        <span className="font-mono text-xs text-orange-600">
                          ({c.registration_number})
                        </span>
                        {c.is_blocked === 1 && (
                          <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 text-[11px] font-bold">
                            Bloqueado
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-zinc-600 dark:text-zinc-300">
                        Forma: <strong>{formatPaymentMethodLabel(c.payment_method)}</strong> · Em atraso há{' '}
                        <strong className="text-red-600">{c.overdue_days || 0} dia(s)</strong> · Saldo:{' '}
                        <strong className="text-orange-700 dark:text-orange-400">
                          {formatCurrency(c.overdue_balance)}
                        </strong>
                      </div>
                      {c.block_reason && (
                        <div className="text-[11px] text-red-700 dark:text-red-300 font-medium">
                          {c.block_reason}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setOverdueModalOpen(false);
                        setSelectedPerson(c);
                      }}
                      className="px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
                    >
                      Abrir Ficha / Regularizar
                    </button>
                  </div>
                ))}
              </div>
            )}
            </div>
          </div>
        </div>
      )}

      {/* Modal: Dar Baixa Manual / Marcar como Entregue (Somente Central) */}
      {deliverOrderModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleConfirmAdminDeliver}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                  Dar Baixa — {deliverOrderModal.order_code}
                </h3>
              </div>
              <button type="button" onClick={() => setDeliverOrderModal(null)}>
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-4">
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3 text-xs space-y-1">
                <div className="font-bold text-zinc-900 dark:text-white">
                  {deliverOrderModal.client_name} · {formatCurrency(deliverOrderModal.total_amount)}
                </div>
                <div className="text-zinc-600 dark:text-zinc-300">
                  {deliverOrderModal.pickup_neighborhood || deliverOrderModal.pickup_address} →{' '}
                  {deliverOrderModal.delivery_neighborhood || deliverOrderModal.delivery_address}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                  Motoboy que realizou a entrega (opcional)
                </label>
                <SearchableSelect
                  value={deliverCourierId}
                  onChange={(val) => setDeliverCourierId(val)}
                  placeholder="Digite o nome, código ou placa do motoboy..."
                  emptyLabel="Sem motoboy vinculado no app (WhatsApp / externo)"
                  emptySearchText="Nenhum motoboy encontrado."
                  options={[
                    {
                      value: '',
                      label: 'Sem motoboy vinculado no app (WhatsApp / externo)',
                      keywords: 'whatsapp externo sem motoboy',
                    },
                    ...approvedCouriers.map((c) => ({
                      value: String(c.id),
                      label: `${c.full_name}${c.plate ? ` (${c.plate})` : ''}`,
                      sublabel: [c.registration_number, c.phone].filter(Boolean).join(' · ') || undefined,
                      keywords: `${c.full_name} ${c.registration_number} ${c.plate || ''} ${c.phone || ''}`,
                    })),
                  ]}
                />
                <p className="text-[11px] text-zinc-500 mt-1">
                  Se você passou a corrida pelo WhatsApp a um motoboy cadastrado, selecione-o acima para registrar o repasse dele corretamente.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                  Nome da pessoa que recebeu a encomenda (opcional)
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={deliverReceiverName}
                  onChange={(e) => setDeliverReceiverName(e.target.value)}
                  placeholder="Ex: Maria (Recepção) / Confirmado via WhatsApp"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div
                onPaste={(e) => {
                  const imgFile = extractImageFileFromClipboardEvent(e);
                  if (imgFile) {
                    e.preventDefault();
                    void setDeliverPhotoFromFile(imgFile);
                  }
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e: DragEvent<HTMLDivElement>) => {
                  const f = e.dataTransfer?.files?.[0];
                  if (f && f.type.startsWith('image/')) {
                    e.preventDefault();
                    void setDeliverPhotoFromFile(f);
                  }
                }}
                className="space-y-2"
              >
                <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300">
                  Foto da entrega (anexar ou colar — opcional)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-300 dark:border-blue-700 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 text-xs font-semibold cursor-pointer hover:bg-blue-100 dark:hover:bg-blue-900/40">
                    <ImageIcon className="w-3.5 h-3.5" />
                    {deliverPhotoData ? 'Trocar foto' : 'Anexar foto'}
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e: ChangeEvent<HTMLInputElement>) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (f) void setDeliverPhotoFromFile(f);
                      }}
                      className="hidden"
                    />
                  </label>

                  <button
                    type="button"
                    onClick={async () => {
                      const f = await readClipboardImageFile();
                      if (f) {
                        await setDeliverPhotoFromFile(f);
                        notify('Foto colada da área de transferência!');
                      } else {
                        notifyErr(
                          'Copie a imagem e aperte Ctrl+V (ou segure e toque em Colar) na caixa abaixo.'
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 bg-purple-50/70 dark:bg-purple-950/30 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-100 dark:hover:bg-purple-900/40"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    Colar foto
                  </button>

                  {deliverPhotoData && (
                    <button
                      type="button"
                      onClick={() => setDeliverPhotoData('')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-800 text-red-600 text-xs font-semibold hover:bg-red-50 dark:hover:bg-red-950/40"
                    >
                      <X className="w-3.5 h-3.5" />
                      Remover
                    </button>
                  )}
                </div>

                <div
                  contentEditable
                  suppressContentEditableWarning
                  role="textbox"
                  aria-label="Área para colar foto da entrega no modal de baixa"
                  onInput={(e) => {
                    e.currentTarget.textContent = '';
                  }}
                  className="rounded-lg border border-dashed border-purple-300 dark:border-purple-700 bg-zinc-50 dark:bg-zinc-950 px-3 py-2 text-xs text-zinc-500 dark:text-zinc-400 cursor-text focus:outline-none focus:ring-2 focus:ring-purple-500"
                >
                  <span className="pointer-events-none select-none">
                    Clique ou toque e segure aqui para COLAR a foto (Ctrl+V)
                  </span>
                </div>

                {deliverPhotoData && (
                  <img
                    src={deliverPhotoData}
                    alt="Prévia da foto da entrega"
                    className="w-full max-h-44 object-contain rounded-xl border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Observação interna (opcional)
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={deliverNote}
                  onChange={(e) => setDeliverNote(e.target.value)}
                  placeholder="Ex: Entrega concluída pelo WhatsApp"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>
            </div>

            <div className="px-4 sm:px-6 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeliverOrderModal(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Voltar
              </button>
              <button
                type="submit"
                disabled={deliveringOrder}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 shadow-sm"
              >
                <CheckCircle2 className="w-4 h-4" />
                {deliveringOrder ? 'Finalizando...' : 'Confirmar Baixa (Entregue)'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Ajustar Alfinetes no Mapa da Corrida (Coleta e Entrega) */}
      {pinOrderModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleSaveOrderPin}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-2xl w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
              <div className="flex items-center gap-2">
                <MapPin className="w-5 h-5 text-blue-600" />
                <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                  Ajustar Pino no Mapa — {pinOrderModal.order_code}
                </h3>
              </div>
              <button type="button" onClick={() => setPinOrderModal(null)}>
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-xl p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPinEditActive('pickup')}
                    className={`px-3 py-1.5 rounded-lg font-bold border transition-colors ${
                      pinEditActive === 'pickup'
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 border-zinc-300 dark:border-zinc-700'
                    }`}
                  >
                    👤 Mover Pino CLIENTE (Coleta)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPinEditActive('delivery')}
                    className={`px-3 py-1.5 rounded-lg font-bold border transition-colors ${
                      pinEditActive === 'delivery'
                        ? 'bg-orange-600 text-white border-orange-600'
                        : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 border-zinc-300 dark:border-zinc-700'
                    }`}
                  >
                    📍 Mover Pino ENTREGA
                  </button>
                </div>
                <span className="text-[11px] text-zinc-500">
                  Arraste o alfinete no mapa ou clique no ponto exato
                </span>
              </div>

              <OsmMap
                mode="preview"
                heightClass="h-64"
                pickupLat={pinPickupLat}
                pickupLng={pinPickupLng}
                pickupLabel={`Coleta: ${pinOrderModal.pickup_address}`}
                deliveryLat={pinDeliveryLat}
                deliveryLng={pinDeliveryLng}
                deliveryLabel={`Entrega: ${pinOrderModal.delivery_address}`}
                activePin={pinEditActive}
                fitKey={pinMapFitKey}
                onMovePickup={(lat, lng) => {
                  setPinPickupLat(lat);
                  setPinPickupLng(lng);
                }}
                onMoveDelivery={(lat, lng) => {
                  setPinDeliveryLat(lat);
                  setPinDeliveryLng(lng);
                }}
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Coleta */}
                <div
                  className={`rounded-xl border p-3 space-y-2 ${
                    pinEditActive === 'pickup'
                      ? 'border-emerald-400 dark:border-emerald-700 bg-emerald-50/40 dark:bg-emerald-950/20'
                      : 'border-zinc-200 dark:border-zinc-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-emerald-800 dark:text-emerald-300">
                      👤 CLIENTE (Coleta)
                    </span>
                    <button
                      type="button"
                      disabled={recalcPinLoading !== null}
                      onClick={() => handleRecalcPinFromAddress('pickup')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-200 font-semibold hover:bg-emerald-200 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${recalcPinLoading === 'pickup' ? 'animate-spin' : ''}`} />
                      {recalcPinLoading === 'pickup' ? 'Buscando...' : 'Recalcular'}
                    </button>
                  </div>
                  <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                    {pinOrderModal.pickup_address}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={pinPickupNeighborhood}
                      onChange={(e) => setPinPickupNeighborhood(e.target.value)}
                      placeholder="Bairro coleta"
                      className="px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                    <input
                      type="text"
                      value={pinPickupCity}
                      onChange={(e) => setPinPickupCity(e.target.value)}
                      placeholder="Cidade"
                      className="px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div className="text-[11px] font-mono text-zinc-500">
                    Lat/Lng: {pinPickupLat.toFixed(6)}, {pinPickupLng.toFixed(6)}
                  </div>
                  <label className="flex items-center gap-1.5 text-[11px] text-zinc-700 dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={savePickupOverridePin}
                      onChange={(e) => setSavePickupOverridePin(e.target.checked)}
                      className="accent-emerald-600"
                    />
                    Salvar este ponto para futuras corridas nesta rua
                  </label>
                </div>

                {/* Entrega */}
                <div
                  className={`rounded-xl border p-3 space-y-2 ${
                    pinEditActive === 'delivery'
                      ? 'border-orange-400 dark:border-orange-700 bg-orange-50/40 dark:bg-orange-950/20'
                      : 'border-zinc-200 dark:border-zinc-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-orange-700 dark:text-orange-300">
                      ENTREGA (Destino)
                    </span>
                    <button
                      type="button"
                      disabled={recalcPinLoading !== null}
                      onClick={() => handleRecalcPinFromAddress('delivery')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-orange-100 dark:bg-orange-950 text-orange-800 dark:text-orange-200 font-semibold hover:bg-orange-200 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${recalcPinLoading === 'delivery' ? 'animate-spin' : ''}`} />
                      {recalcPinLoading === 'delivery' ? 'Buscando...' : 'Recalcular'}
                    </button>
                  </div>
                  <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                    {pinOrderModal.delivery_address}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={pinDeliveryNeighborhood}
                      onChange={(e) => setPinDeliveryNeighborhood(e.target.value)}
                      placeholder="Bairro entrega"
                      className="px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                    <input
                      type="text"
                      value={pinDeliveryCity}
                      onChange={(e) => setPinDeliveryCity(e.target.value)}
                      placeholder="Cidade"
                      className="px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div className="text-[11px] font-mono text-zinc-500">
                    Lat/Lng: {pinDeliveryLat.toFixed(6)}, {pinDeliveryLng.toFixed(6)}
                  </div>
                  <label className="flex items-center gap-1.5 text-[11px] text-zinc-700 dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={saveDeliveryOverridePin}
                      onChange={(e) => setSaveDeliveryOverridePin(e.target.checked)}
                      className="accent-orange-600"
                    />
                    Salvar este ponto para futuras corridas nesta rua
                  </label>
                </div>
              </div>
            </div>

            <div className="px-4 sm:px-6 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPinOrderModal(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingOrderPin}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 shadow-sm"
              >
                <Check className="w-4 h-4" />
                {savingOrderPin ? 'Salvando...' : 'Salvar Localização no Mapa'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Editar Valor / Informações para o Motoboy (Somente Central) */}
      {editOrderModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleSaveOrderEdit}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
              <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                Editar Corrida — {editOrderModal.order_code}
              </h3>
              <button type="button" onClick={() => setEditOrderModal(null)}>
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-4">
              {(editOrderModal.is_paid === 1 || editOrderModal.pix_payment_status === 'paid') && (
                <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300 font-semibold">
                  Esta corrida já está marcada como Paga — edição liberada para a Central e registrada no histórico.
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                  Valor total da corrida / Cliente (R$)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={editOrderAmount}
                  onChange={(e) => handleEditOrderAmountChange(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono font-bold rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
                <p className="text-[10px] text-zinc-500 mt-1">
                  Atualiza automaticamente o valor exibido para o cliente, motoboy e Central.
                </p>
              </div>

              {(() => {
                const parsedTot = parseFloat(editOrderAmount.replace(',', '.'));
                const parsedCour = parseFloat(editOrderCourierAmount.replace(',', '.'));
                const safeTot = Number.isNaN(parsedTot) || parsedTot < 0 ? 0 : parsedTot;
                const safeCour = Number.isNaN(parsedCour) || parsedCour < 0 ? 0 : Math.min(parsedCour, safeTot);
                const centralVal = Math.max(0, Number((safeTot - safeCour).toFixed(2)));
                const pctLabel = Number(editOrderModal.courier_percent ?? 75);
                return (
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                        Repasse do motoboy (R$)
                      </label>
                      {editOrderCourierManual ? (
                        <button
                          type="button"
                          onClick={() => {
                            setEditOrderCourierManual(false);
                            setEditOrderCourierAmount(((safeTot * pctLabel) / 100).toFixed(2));
                          }}
                          className="text-[10px] font-semibold text-purple-700 dark:text-purple-300 hover:underline"
                        >
                          Voltar p/ automático ({pctLabel}%)
                        </button>
                      ) : (
                        <span className="text-[10px] text-zinc-500">
                          Automático ({pctLabel}%) — edite se quiser
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={editOrderCourierAmount}
                      onChange={(e) => {
                        setEditOrderCourierManual(true);
                        setEditOrderCourierAmount(e.target.value);
                      }}
                      className="w-full px-3 py-1.5 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                    />
                    <div className="flex items-center justify-between text-xs pt-1 border-t border-zinc-200 dark:border-zinc-800">
                      <span className="text-zinc-500">Valor da Central:</span>
                      <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                        {formatCurrency(centralVal)}
                      </span>
                    </div>
                  </div>
                );
              })()}

              <div>
                <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Motivo do ajuste (opcional — fica no histórico)
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={editOrderReason}
                  onChange={(e) => setEditOrderReason(e.target.value)}
                  placeholder="Ex: Ajuste conforme tabela do cliente"
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-amber-800 dark:text-amber-300 mb-1">
                  Informações para o motoboy (destaque piscando antes de aceitar)
                </label>
                <textarea
                  rows={3}
                  value={editOrderInstructions}
                  onChange={(e) => setEditOrderInstructions(e.target.value)}
                  placeholder="Ex: Cliente paga R$16,00 na entrega / Você recebe R$100,00 quando entregar"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-zinc-950"
                />
              </div>
            </div>

            <div className="px-4 sm:px-6 py-3.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditOrderModal(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingOrderEdit}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-orange-600 hover:bg-orange-700 text-white disabled:opacity-50"
              >
                {savingOrderEdit ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Cancelar Corrida com Motivo */}
      {cancelOrderModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <form
            onSubmit={handleConfirmCancelOrder}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4"
          >
            <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400 shrink-0">
              Cancelar corrida — {cancelOrderModal.order_code}
            </h3>
            <div className="flex-1 min-h-0 overflow-y-auto">
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Motivo do cancelamento
              </label>
              <textarea
                rows={3}
                value={cancelOrderReason}
                onChange={(e) => setCancelOrderReason(e.target.value)}
                placeholder="Informe o motivo do cancelamento..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-red-500"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setCancelOrderModal(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white"
              >
                Confirmar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Aviso de Corrida Duplicada (Manual) */}
      {confirmDuplicateManualModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-amber-700 dark:text-amber-400 shrink-0">
              Possível corrida duplicada
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-300 overflow-y-auto">
              {confirmDuplicateManualModal.message}
            </p>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDuplicateManualModal(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => submitManualOrder(true, confirmDuplicateManualModal.recordOnly)}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-orange-600 hover:bg-orange-700 text-white"
              >
                Criar mesmo assim
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal: Pré-visualização da Corrida antes de enviar */}
      {manualPreviewOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3 sm:p-4"
          onClick={() => setManualPreviewOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-lg w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-800 pb-3 shrink-0">
              <div className="flex items-center gap-2">
                <Eye className="w-5 h-5 text-purple-600 dark:text-purple-400" />
                <h3 className="font-display text-lg font-bold text-zinc-950 dark:text-white">
                  Pré-visualização da Corrida
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setManualPreviewOpen(false)}
                className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-3 text-sm">
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 p-3 space-y-1">
                <div className="text-xs font-bold uppercase tracking-wide text-zinc-500">Cliente</div>
                <div className="font-bold text-zinc-900 dark:text-white">
                  {manualClientName.trim()}
                  {manualRegNum.trim() ? ` (${manualRegNum.trim().toUpperCase()})` : ''}
                </div>
                {manualClientPhone.trim() && (
                  <div className="text-xs text-zinc-600 dark:text-zinc-400">Tel: {manualClientPhone.trim()}</div>
                )}
                <div className="text-xs text-zinc-600 dark:text-zinc-400">
                  Pagamento: <strong>{formatPaymentMethodLabel(manualPaymentMethod)}</strong>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 p-3 space-y-2 text-xs">
                <div>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400">Coleta (C): </span>
                  <span className="text-zinc-800 dark:text-zinc-200">
                    {manualPickup?.address || manualPickupText.trim()}
                    {manualPickup?.neighborhood ? ` — ${manualPickup.neighborhood}` : ''}
                    {manualPickup?.city ? `, ${manualPickup.city}` : ''}
                    {manualPickup?.cep ? ` · CEP ${manualPickup.cep}` : ''}
                  </span>
                </div>
                <div>
                  <span className="font-bold text-orange-600 dark:text-orange-400">Entrega (E): </span>
                  <span className="text-zinc-800 dark:text-zinc-200">
                    {manualDelivery?.address || manualDeliveryText.trim()}
                    {manualDelivery?.neighborhood ? ` — ${manualDelivery.neighborhood}` : ''}
                    {manualDelivery?.city ? `, ${manualDelivery.city}` : ''}
                    {manualDelivery?.cep ? ` · CEP ${manualDelivery.cep}` : ''}
                  </span>
                </div>
                {manualPickup && manualDelivery && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-zinc-200 dark:border-zinc-800">
                    <span className="font-bold text-purple-800 dark:text-purple-300 tabular-nums">
                      Distância calculada:{' '}
                      {loadingManualDistance
                        ? 'Calculando...'
                        : manualRouteDistance
                        ? `${manualRouteDistance.distanceKm.toFixed(2).replace('.', ',')} km (${
                            manualRouteDistance.source === 'osrm' ? 'rota real' : 'linha reta'
                          })`
                        : `${haversineKm(
                            manualPickup.lat,
                            manualPickup.lng,
                            manualDelivery.lat,
                            manualDelivery.lng
                          )
                            .toFixed(2)
                            .replace('.', ',')} km`}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setManualActiveMapPin('pickup')}
                        className={`px-2 py-0.5 rounded font-semibold ${
                          manualActiveMapPin === 'pickup'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300'
                        }`}
                      >
                        Mover C
                      </button>
                      <button
                        type="button"
                        onClick={() => setManualActiveMapPin('delivery')}
                        className={`px-2 py-0.5 rounded font-semibold ${
                          manualActiveMapPin === 'delivery'
                            ? 'bg-orange-600 text-white'
                            : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300'
                        }`}
                      >
                        Mover E
                      </button>
                    </div>
                  </div>
                )}
                {(manualPickup || manualDelivery) && (
                  <div className="pt-1 space-y-1">
                    <OsmMap
                      mode="preview"
                      heightClass="h-44"
                      pickupLat={manualPickup?.lat ?? null}
                      pickupLng={manualPickup?.lng ?? null}
                      pickupLabel={manualPickup ? `Coleta: ${manualPickup.address}` : 'Coleta'}
                      deliveryLat={manualDelivery?.lat ?? null}
                      deliveryLng={manualDelivery?.lng ?? null}
                      deliveryLabel={manualDelivery ? `Entrega: ${manualDelivery.address}` : 'Entrega'}
                      activePin={manualActiveMapPin}
                      fitKey={`modal-${manualPickup?.address || ''}|${manualDelivery?.address || ''}`}
                      onMovePickup={
                        manualPickup
                          ? (lat, lng) =>
                              setManualPickup((prev) => (prev ? { ...prev, lat, lng, confirmed: true } : prev))
                          : undefined
                      }
                      onMoveDelivery={
                        manualDelivery
                          ? (lat, lng) =>
                              setManualDelivery((prev) => (prev ? { ...prev, lat, lng, confirmed: true } : prev))
                          : undefined
                      }
                    />
                    <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                      Confirme os pinos <strong>C</strong> e <strong>E</strong> acima. Se precisar, arraste o pino antes de enviar.
                    </div>
                  </div>
                )}
                {(manualIsFull || manualHasReturn || manualIsScheduled) && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {manualIsFull && (
                      <span className="px-2 py-0.5 rounded bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 font-bold">
                        CORRIDA FULL (Sirene)
                      </span>
                    )}
                    {manualHasReturn && (
                      <span className="px-2 py-0.5 rounded bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-200 font-bold">
                        Com Retorno
                      </span>
                    )}
                    {manualIsScheduled && manualScheduledFor && (
                      <span className="px-2 py-0.5 rounded bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-200 font-bold">
                        Agendada: {new Date(manualScheduledFor).toLocaleString('pt-BR')}
                      </span>
                    )}
                  </div>
                )}
                {manualCourierInstructions.trim() && (
                  <div className="pt-1 text-amber-800 dark:text-amber-300 font-semibold">
                    Aviso motoboy: {manualCourierInstructions.trim()}
                  </div>
                )}
                {manualNotes.trim() && (
                  <div className="text-zinc-600 dark:text-zinc-400">Obs: {manualNotes.trim()}</div>
                )}
              </div>

              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 p-3 grid grid-cols-3 gap-2 text-center tabular-nums">
                <div>
                  <div className="text-[11px] text-zinc-500">Total Cliente</div>
                  <div className="font-mono font-bold text-base text-zinc-950 dark:text-white">
                    {formatCurrency(parsedManualTotal)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-zinc-500">Motoboy ({manualCourierPercentPreview}%)</div>
                  <div className="font-mono font-bold text-base text-orange-600 dark:text-orange-400">
                    {formatCurrency(manualCourierShare)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-zinc-500">Casa ({manualHousePercentPreview}%)</div>
                  <div className="font-mono font-bold text-base text-purple-700 dark:text-purple-300">
                    {formatCurrency(manualHouseShare)}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 p-3 space-y-2 text-xs">
                <div className="font-bold text-zinc-800 dark:text-zinc-100">
                  Destino do aviso:
                </div>
                {manualCourierId ? (
                  <div className="text-blue-700 dark:text-blue-300 font-semibold">
                    Designação manual exclusiva para:{' '}
                    {approvedCouriers.find((c) => String(c.id) === manualCourierId)?.full_name || 'Motoboy selecionado'}
                  </div>
                ) : (
                  <>
                    <div className="text-emerald-700 dark:text-emerald-400 font-semibold">
                      Modo automático ativo (menor acumulado / mais próximo)
                    </div>
                    {(() => {
                      const allowed = approvedCouriers.filter((c) => !manualExcludedCourierIds.includes(c.id));
                      const allowedOnline = allowed.filter((c) => c.is_online === 1);
                      const blocked = approvedCouriers.filter((c) => manualExcludedCourierIds.includes(c.id));
                      return (
                        <div className="space-y-1.5">
                          <div className="text-zinc-700 dark:text-zinc-300">
                            <strong>Liberados online ({allowedOnline.length}):</strong>{' '}
                            {allowedOnline.length > 0
                              ? allowedOnline.map((c) => c.full_name).join(', ')
                              : 'Nenhum motoboy online no momento'}
                          </div>
                          {blocked.length > 0 && (
                            <div className="text-red-600 dark:text-red-400">
                              <strong>Bloqueados desta corrida ({blocked.length}):</strong>{' '}
                              {blocked.map((c) => c.full_name).join(', ')}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 shrink-0">
              <button
                type="button"
                onClick={() => setManualPreviewOpen(false)}
                className="px-4 py-2 rounded-xl border border-zinc-300 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                Voltar e editar
              </button>
              <button
                type="button"
                disabled={creatingManual}
                onClick={async () => {
                  setManualPreviewOpen(false);
                  await submitManualOrder(false, false);
                }}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5" />
                {creatingManual ? 'Enviando...' : 'Confirmar e disparar aviso'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Ampliar Foto do Comprovante de Entrega */}
      {previewPhotoUrl && (
        <div
          onClick={() => setPreviewPhotoUrl(null)}
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-2xl w-full bg-white dark:bg-zinc-900 rounded-2xl p-3 border border-zinc-200 dark:border-zinc-700 shadow-2xl space-y-2"
          >
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-bold text-purple-900 dark:text-purple-300">
                Foto do Comprovante de Entrega
              </span>
              <button
                type="button"
                onClick={() => setPreviewPhotoUrl(null)}
                className="p-1 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="w-5 h-5 text-zinc-500" />
              </button>
            </div>
            <img
              src={previewPhotoUrl}
              alt="Comprovante da entrega ampliado"
              className="w-full max-h-[75vh] object-contain rounded-xl bg-zinc-50 dark:bg-zinc-950"
            />
          </div>
        </div>
      )}
      {/* Modal: Compartilhar no WhatsApp sem abrir abas duplicadas */}
      {waSharePrompt && (
        <div
          onClick={() => setWaSharePrompt(null)}
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-2">
                <MessageCircle className="w-5 h-5" />
                Compartilhar {waSharePrompt.orderCode} no WhatsApp
              </h3>
              <button type="button" onClick={() => setWaSharePrompt(null)}>
                <X className="w-4 h-4 text-zinc-400" />
              </button>
            </div>
            <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
              A mensagem da corrida já foi <strong>copiada automaticamente</strong>. Para não abrir
              várias abas repetidas no navegador, escolha como você usa o WhatsApp:
            </p>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  const code = waSharePrompt.orderCode;
                  const url = waSharePrompt.url;
                  try {
                    localStorage.setItem('superexpress_wa_share_mode', 'reuse_open_tab');
                  } catch {
                    // ignore
                  }
                  setWaShareMode('reuse_open_tab');
                  setWaSharePrompt(null);
                  notify(
                    `Mensagem da corrida ${code} copiada! Cole (Ctrl+V) na aba do WhatsApp Web que já está aberta.`,
                    { waActionUrl: url, durationMs: 7000 }
                  );
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors"
              >
                Já estou com o WhatsApp Web aberto (só copiar — não abrir nova aba)
              </button>
              <button
                type="button"
                onClick={() => {
                  const url = waSharePrompt.url;
                  setWaSharePrompt(null);
                  const win = window.open(url, 'superexpress_whatsapp');
                  if (win) {
                    waWindowRef.current = win;
                    try {
                      sessionStorage.setItem('superexpress_wa_tab_opened', '1');
                    } catch {
                      // ignore
                    }
                  }
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors"
              >
                Abrir WhatsApp Web agora (abrir apenas esta aba)
              </button>
              <button
                type="button"
                onClick={() => {
                  const text = waSharePrompt.text;
                  try {
                    localStorage.setItem('superexpress_wa_share_mode', 'desktop_app');
                  } catch {
                    // ignore
                  }
                  setWaShareMode('desktop_app');
                  setWaSharePrompt(null);
                  window.location.href = `whatsapp://send?text=${encodeURIComponent(text)}`;
                }}
                className="w-full text-left px-3.5 py-2.5 rounded-xl border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-100 text-xs font-semibold transition-colors"
              >
                Usar aplicativo WhatsApp Desktop instalado no PC
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
