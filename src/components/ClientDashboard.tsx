import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bookmark,
  BookmarkPlus,
  CalendarClock,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  FileText,
  Headphones,
  History,
  Link2,
  MapPin,
  MessageCircle,
  Phone,
  PlusCircle,
  QrCode,
  Repeat,
  Share2,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  UserCog,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../utils/api';
import {
  formatClientPaymentSummary,
  formatCurrency,
  formatDateBR,
  formatDateTime,
  formatPaymentMethodLabel,
  haversineKm,
  isPeriodicPaymentMethod,
} from '../utils/geo';
import { buildPixPayload, generatePixQrDataUrl } from '../utils/pix';
import { getBusinessHoursStatus } from '../utils/businessHours';
import { compressImageFile } from '../utils/imageCompress';
import { exportRowsToCsv } from '../utils/tableImportExport';
import { useChatMenuBadgeCount, useSeenTokenCounts } from '../utils/menuSeen';
import {
  flushOfflineOrders,
  getOfflineOrders,
  isNetworkOfflineError,
  queueOfflineAction,
  queueOfflineOrder,
  type QueuedOrder,
} from '../utils/offlineQueue';
import AddressPicker, { type SelectedAddressValue } from './AddressPicker';
import ChatPanel from './ChatPanel';
import NoticesBanner from './NoticesBanner';
import OsmMap from './OsmMap';
import type {
  AppSettings,
  ChatMessage,
  ChatThread,
  ClientPayment,
  FavoriteAddress,
  Notice,
  Order,
  OrderHistoryEvent,
  RouteStop,
  UserProfile,
} from '../types';

interface ClientDashboardProps {
  user: UserProfile;
  settings: AppSettings;
  orders: Order[];
  history: OrderHistoryEvent[];
  payments: ClientPayment[];
  notices: Notice[];
  chatThreads: ChatThread[];
  latestIncomingMessage: { thread_key: string; message: ChatMessage } | null;
  latestDeletedMessage?: { thread_key: string; message_id: number } | null;
  onRefreshChatThreads: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onMarkNoticeRead: (id: number) => void;
  onUserUpdated?: (user: UserProfile) => void;
  onOpenPermissions?: () => void;
  onOpenAudioCenter?: () => void;
}

const STEPS = [
  { key: 'accepted', label: 'Motoboy a caminho' },
  { key: 'collected', label: 'Coletado' },
  { key: 'in_transit', label: 'Em rota de entrega' },
  { key: 'delivered', label: 'Entregue' },
];

function getLocalDatetimeMin(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function ClientDashboard({
  user,
  settings,
  orders,
  history,
  payments,
  notices,
  chatThreads,
  latestIncomingMessage,
  latestDeletedMessage,
  onRefreshChatThreads,
  onRefresh,
  onMarkNoticeRead,
  onUserUpdated,
  onOpenPermissions,
  onOpenAudioCenter,
}: ClientDashboardProps) {
  const [tab, setTab] = useState<'new' | 'orders' | 'report' | 'history' | 'profile' | 'chat'>('new');
  const [orderListFilter, setOrderListFilter] = useState<'active' | 'finished'>('active');
  const [preferredChatThreadKey, setPreferredChatThreadKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const notified3mRef = useRef<Set<number>>(new Set());

  // Favorite addresses
  const [favorites, setFavorites] = useState<FavoriteAddress[]>([]);
  const [savingFavTarget, setSavingFavTarget] = useState<'pickup' | 'delivery' | null>(null);
  const [favLabel, setFavLabel] = useState('');
  const [savingFav, setSavingFav] = useState(false);

  // Emergency modal
  const [showEmergencyModal, setShowEmergencyModal] = useState(false);
  const [emergencyNote, setEmergencyNote] = useState('');
  const [sendingEmergency, setSendingEmergency] = useState(false);

  // Rating drafts per order (stars + comment + optional 100% courier tip)
  const [ratingDrafts, setRatingDrafts] = useState<
    Record<
      number,
      {
        stars: number;
        comment: string;
        tipPreset: '0' | '2' | '5' | '10' | 'custom';
        tipCustom: string;
        saving: boolean;
      }
    >
  >({});

  // Profile self-edit
  const [profName, setProfName] = useState(user.full_name || '');
  const [profPhone, setProfPhone] = useState(user.phone || '');
  const [profAddress, setProfAddress] = useState(user.address || '');
  const [profNeighborhood, setProfNeighborhood] = useState(user.neighborhood || '');
  const [profCity, setProfCity] = useState(user.city || 'Curitiba');
  const [profPhotoData, setProfPhotoData] = useState(user.photo_data || '');
  const [profCurrentPassword, setProfCurrentPassword] = useState('');
  const [profNewPassword, setProfNewPassword] = useState('');
  const [profConfirmPassword, setProfConfirmPassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [confirmAddressModal, setConfirmAddressModal] = useState(false);

  const buildClientOriginPickup = (u: UserProfile): SelectedAddressValue | null => {
    if (!u.address || !u.address.trim()) return null;
    return {
      address: u.address.trim(),
      neighborhood: (u.neighborhood || '').trim(),
      city: (u.city || 'Curitiba').trim() || 'Curitiba',
      cep: '',
      lat: u.lat ?? -25.4372,
      lng: u.lng ?? -49.27,
      confirmed: true,
    };
  };

  // New Ride Form
  const [pickup, setPickup] = useState<SelectedAddressValue | null>(() =>
    buildClientOriginPickup(user)
  );
  const lastSyncedClientAddrRef = useRef<string>(
    `${user.address || ''}|${user.neighborhood || ''}|${user.city || ''}|${user.lat ?? ''}|${user.lng ?? ''}`
  );
  const [delivery, setDelivery] = useState<SelectedAddressValue | null>(null);
  const [hasReturn, setHasReturn] = useState(false);
  const [isFull, setIsFull] = useState(false);
  const [isScheduled, setIsScheduled] = useState(false);
  const [scheduledFor, setScheduledFor] = useState('');
  const [notes, setNotes] = useState('');
  const [quote, setQuote] = useState<{
    zoneId?: number | null;
    zoneName?: string;
    missingClientZone?: boolean;
    baseAmount: number;
    returnAmount: number;
    fullAmount: number;
    totalAmount: number;
    fullPercent: number;
    distanceKm?: number;
    kmRate?: number;
    pricingRule?: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [queuedOrders, setQueuedOrders] = useState<QueuedOrder[]>(() => getOfflineOrders());

  useEffect(() => {
    setProfName(user.full_name || '');
    setProfPhone(user.phone || '');
    setProfAddress(user.address || '');
    setProfNeighborhood(user.neighborhood || '');
    setProfCity(user.city || 'Curitiba');
    setProfPhotoData(user.photo_data || '');
    const nextKey = `${user.address || ''}|${user.neighborhood || ''}|${user.city || ''}|${user.lat ?? ''}|${user.lng ?? ''}`;
    if (nextKey !== lastSyncedClientAddrRef.current) {
      const prevAddr = lastSyncedClientAddrRef.current.split('|')[0] || '';
      lastSyncedClientAddrRef.current = nextKey;
      if (!pickup || pickup.address.trim() === prevAddr.trim()) {
        setPickup(buildClientOriginPickup(user));
      }
    }
  }, [user]);

  useEffect(() => {
    apiFetch<{ addresses: FavoriteAddress[] }>('/api/favorite-addresses')
      .then((res) => setFavorites(res.addresses || []))
      .catch(() => {});
  }, [user.id]);

  const hasWaitingOrderTicker = orders.some(
    (o) => o.status === 'waiting' && !(o.is_scheduled === 1 && o.schedule_opened !== 1)
  );

  useEffect(() => {
    if (!hasWaitingOrderTicker) return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [hasWaitingOrderTicker]);

  useEffect(() => {
    for (const o of orders) {
      if (o.status !== 'waiting' || (o.is_scheduled === 1 && o.schedule_opened !== 1)) continue;
      const elapsedMs = nowMs - new Date(o.created_at).getTime();
      if ((o.wait_3m_notified === 1 || elapsedMs >= 180000) && !notified3mRef.current.has(o.id)) {
        notified3mRef.current.add(o.id);
      }
    }
  }, [orders, nowMs]);

  useEffect(() => {
    const syncOrders = async () => {
      const res = await flushOfflineOrders();
      setQueuedOrders(getOfflineOrders());
      if (res.syncedCount > 0) {
        setFeedback(
          `Conexão restaurada! ${res.syncedCount} corrida(s) salva(s) offline enviada(s): ${res.orderCodes.join(', ')}.`
        );
        await onRefresh();
      }
    };
    syncOrders().catch(() => {});
    window.addEventListener('online', syncOrders);
    return () => window.removeEventListener('online', syncOrders);
  }, []);

  // Cancel confirmation modal + reason
  const [confirmCancelOrder, setConfirmCancelOrder] = useState<Order | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [confirmDuplicateModal, setConfirmDuplicateModal] = useState<{ message: string } | null>(null);
  const [copiedOrderId, setCopiedOrderId] = useState<number | null>(null);
  const [creatingTrackOrderId, setCreatingTrackOrderId] = useState<number | null>(null);
  const [trackCopiedOrderId, setTrackCopiedOrderId] = useState<number | null>(null);
  const [trackTokensByOrderId, setTrackTokensByOrderId] = useState<Record<number, string>>({});

  // Manual PIX flow modal
  const [pixOrder, setPixOrder] = useState<Order | null>(null);
  const [needsInvoice, setNeedsInvoice] = useState<boolean | null>(null);
  const [selectedPixSlot, setSelectedPixSlot] = useState<1 | 2 | 3 | null>(null);
  const [pixPayload, setPixPayload] = useState('');
  const [pixQrUrl, setPixQrUrl] = useState('');
  const [copiedPix, setCopiedPix] = useState(false);
  const [showProofForm, setShowProofForm] = useState(false);
  const [proofText, setProofText] = useState('');
  const [proofImage, setProofImage] = useState('');
  const [submittingPix, setSubmittingPix] = useState(false);

  // Fetch live price quote whenever pickup/delivery, return, FULL, or global pricing settings change
  useEffect(() => {
    if (!delivery) {
      setQuote(null);
      return;
    }
    let active = true;
    apiFetch<{
      zoneId?: number | null;
      zoneName?: string;
      missingClientZone?: boolean;
      baseAmount: number;
      returnAmount: number;
      fullAmount: number;
      totalAmount: number;
      fullPercent: number;
      distanceKm?: number;
      kmRate?: number;
      pricingRule?: string;
    }>('/api/orders/quote', {
      method: 'POST',
      body: JSON.stringify({
        pickup_address: pickup?.address || user.address || '',
        pickup_neighborhood: pickup?.neighborhood || user.neighborhood || '',
        pickup_city: pickup?.city || user.city || 'Curitiba',
        pickup_cep: pickup?.cep || '',
        pickup_lat: pickup?.lat ?? user.lat,
        pickup_lng: pickup?.lng ?? user.lng,
        delivery_address: delivery.address,
        delivery_neighborhood: delivery.neighborhood,
        delivery_city: delivery.city,
        delivery_cep: delivery.cep || '',
        delivery_lat: delivery.lat,
        delivery_lng: delivery.lng,
        has_return: hasReturn,
        is_full: isFull,
      }),
    })
      .then((q) => {
        if (active) setQuote(q);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    pickup?.address,
    pickup?.neighborhood,
    pickup?.city,
    pickup?.cep,
    pickup?.lat,
    pickup?.lng,
    delivery?.address,
    delivery?.neighborhood,
    delivery?.city,
    delivery?.cep,
    delivery?.lat,
    delivery?.lng,
    hasReturn,
    isFull,
    user.address,
    user.neighborhood,
    user.city,
    user.lat,
    user.lng,
    user.assigned_zone_id,
    settings.fixed_return_fee,
    settings.out_of_table_km_rate,
    settings.full_extra_percent,
  ]);

  // Generate QR code when invoice choice is made
  useEffect(() => {
    if (!pixOrder || needsInvoice === null) {
      setPixPayload('');
      setPixQrUrl('');
      return;
    }
    const thirdKey = String(settings.pix_key_3 || '').trim();
    const key =
      selectedPixSlot === 3 && thirdKey
        ? thirdKey
        : needsInvoice
        ? settings.pix_key_1
        : settings.pix_key_2;
    const payload = buildPixPayload({
      pixKey: key,
      merchantName: settings.company_name,
      amount: pixOrder.total_amount,
      txid: pixOrder.order_code,
    });
    setPixPayload(payload);
    generatePixQrDataUrl(payload)
      .then(setPixQrUrl)
      .catch(() => setPixQrUrl(''));
  }, [pixOrder, needsInvoice, selectedPixSlot, settings]);

  function validateOrderBeforeConfirm(): boolean {
    setErrorMsg('');
    setFeedback('');

    if (!pickup || !pickup.address.trim()) {
      setErrorMsg('Campo obrigatório: preencha e selecione "1. Endereço de Coleta" na lista (ou clique em Selecionar no Mapa).');
      return false;
    }
    if (!delivery || !delivery.address.trim()) {
      setErrorMsg('Campo obrigatório: preencha e selecione "2. Endereço de Entrega" na lista (ou clique em Selecionar no Mapa).');
      return false;
    }
    if (!pickup.confirmed) {
      setErrorMsg('Confirme o ponto no mapa em "1. Endereço de Coleta" clicando em "Sim, confirmar ponto".');
      return false;
    }
    if (!delivery.confirmed) {
      setErrorMsg('Confirme o ponto no mapa em "2. Endereço de Entrega" clicando em "Sim, confirmar ponto".');
      return false;
    }
    if (isScheduled) {
      if (!scheduledFor) {
        setErrorMsg('Campo obrigatório: informe a data e hora em "Agendar Corrida".');
        return false;
      }
      const scheduledDt = new Date(scheduledFor);
      if (Number.isNaN(scheduledDt.getTime()) || scheduledDt.getTime() <= Date.now()) {
        setErrorMsg('Não é permitido agendar corrida em data ou horário anterior ao momento atual.');
        return false;
      }
    } else {
      const liveHours = getBusinessHoursStatus();
      if (!liveHours.isOpen) {
        setErrorMsg(liveHours.closedMessage);
        return false;
      }
    }
    return true;
  }

  async function submitOrderRequest(confirmDuplicate = false) {
    if (!validateOrderBeforeConfirm() || !pickup || !delivery) return;

    const orderPayload = {
      pickup_address: pickup.address,
      pickup_neighborhood: pickup.neighborhood,
      pickup_city: pickup.city,
      pickup_cep: pickup.cep,
      pickup_lat: pickup.lat,
      pickup_lng: pickup.lng,
      delivery_address: delivery.address,
      delivery_neighborhood: delivery.neighborhood,
      delivery_city: delivery.city,
      delivery_cep: delivery.cep,
      delivery_lat: delivery.lat,
      delivery_lng: delivery.lng,
      has_return: hasReturn,
      is_full: isFull,
      is_scheduled: isScheduled,
      scheduled_for: isScheduled ? new Date(scheduledFor).toISOString() : null,
      payment_method: user.payment_method || 'dinheiro',
      notes,
      confirm_duplicate: confirmDuplicate,
    };

    const saveOrderOffline = () => {
      queueOfflineOrder(
        orderPayload,
        `${pickup.neighborhood || pickup.address} → ${delivery.neighborhood || delivery.address}`
      );
      setQueuedOrders(getOfflineOrders());
      setConfirmDuplicateModal(null);
      setFeedback(
        'Sem conexão: corrida salva localmente e será enviada automaticamente quando a internet voltar!'
      );
      setPickup(buildClientOriginPickup(user));
      setDelivery(null);
      setHasReturn(false);
      setIsFull(false);
      setIsScheduled(false);
      setScheduledFor('');
      setNotes('');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      saveOrderOffline();
      return;
    }

    setSubmitting(true);
    try {
      const data = await apiFetch<{ order: Order }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify(orderPayload),
      });
      setConfirmAddressModal(false);
      setConfirmDuplicateModal(null);
      setFeedback(
        isScheduled
          ? `Corrida agendada enviada com sucesso! (${data.order.order_code}) Programada para ${formatDateTime(data.order.scheduled_for)}.`
          : `Corrida enviada com sucesso! (${data.order.order_code}) Aguardando um motoboy aceitar.`
      );
      setPickup(buildClientOriginPickup(user));
      setDelivery(null);
      setHasReturn(false);
      setIsFull(false);
      setIsScheduled(false);
      setScheduledFor('');
      setNotes('');
      await onRefresh();
      setTab('orders');
      setOrderListFilter('active');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        setConfirmAddressModal(false);
        saveOrderOffline();
      } else if (err?.data?.code === 'DUPLICATE_ORDER_WARNING' && !confirmDuplicate) {
        setConfirmAddressModal(false);
        setConfirmDuplicateModal({
          message:
            err.message ||
            'Já existe uma corrida cadastrada para você no mesmo dia e horário. Deseja criar mesmo assim?',
        });
      } else {
        setConfirmAddressModal(false);
        setErrorMsg(err?.message || 'Erro ao solicitar corrida. Verifique os dados e tente novamente.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateOrder(e: FormEvent) {
    e.preventDefault();
    if (!validateOrderBeforeConfirm()) return;
    setConfirmAddressModal(true);
  }

  function handleRepeatOrder(o: Order) {
    setPickup({
      address: o.pickup_address,
      neighborhood: o.pickup_neighborhood,
      city: o.pickup_city,
      cep: o.pickup_cep,
      lat: o.pickup_lat ?? -25.4372,
      lng: o.pickup_lng ?? -49.27,
      confirmed: Boolean(o.pickup_lat != null && o.pickup_lng != null),
    });
    setDelivery({
      address: o.delivery_address,
      neighborhood: o.delivery_neighborhood,
      city: o.delivery_city,
      cep: o.delivery_cep,
      lat: o.delivery_lat ?? -25.4422,
      lng: o.delivery_lng ?? -49.2845,
      confirmed: Boolean(o.delivery_lat != null && o.delivery_lng != null),
    });
    setHasReturn(o.has_return === 1);
    setIsFull(o.is_full === 1);
    setNotes(o.notes || '');
    setTab('new');
    setFeedback('Dados preenchidos! Confira os endereços e clique em Confirmar Pedido.');
  }

  async function executeCancelOrder(order: Order) {
    if (order.status === 'in_transit') {
      setConfirmCancelOrder(null);
      setErrorMsg('Cancelamento bloqueado: o motoboy já saiu em rota de entrega.');
      return;
    }
    if ((order.status === 'accepted' || order.status === 'collected') && !cancelReason.trim()) {
      setErrorMsg('Informe o motivo do cancelamento após o aceite do motoboy.');
      return;
    }
    try {
      await apiFetch(`/api/orders/${order.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          reason: order.status === 'waiting' ? '' : cancelReason.trim(),
        }),
      });
      setConfirmCancelOrder(null);
      setCancelReason('');
      setFeedback(`Corrida ${order.order_code} cancelada.`);
      await onRefresh();
    } catch (err: any) {
      setErrorMsg(err.message || 'Não foi possível cancelar.');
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

  async function ensureTrackingUrl(o: Order): Promise<string | null> {
    const cached = trackTokensByOrderId[o.id] || o.tracking_token;
    if (cached) {
      return `${window.location.origin}/?track=${encodeURIComponent(cached)}`;
    }
    setCreatingTrackOrderId(o.id);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ token: string; order_code: string }>(
        `/api/orders/${o.id}/tracking-link`,
        { method: 'POST' }
      );
      if (res.token) {
        setTrackTokensByOrderId((prev) => ({ ...prev, [o.id]: res.token }));
        return `${window.location.origin}/?track=${encodeURIComponent(res.token)}`;
      }
      return null;
    } catch (err: any) {
      setErrorMsg(
        isNetworkOfflineError(err)
          ? 'Sem conexão no momento para gerar o link de rastreio.'
          : err.message || 'Não foi possível gerar o link de rastreio.'
      );
      return null;
    } finally {
      setCreatingTrackOrderId(null);
    }
  }

  async function handleCopyTrackingLink(o: Order) {
    const url = await ensureTrackingUrl(o);
    if (!url) return;
    try {
      await navigator.clipboard?.writeText(url);
    } catch {
      // fallback: toast below still shows feedback
    }
    setTrackCopiedOrderId(o.id);
    setFeedback(`Link de rastreio da corrida ${o.order_code} copiado!`);
    setTimeout(() => setTrackCopiedOrderId((prev) => (prev === o.id ? null : prev)), 2500);
  }

  async function handleProofFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file, 900, 0.72);
      setProofImage(compressed);
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao processar imagem.');
    }
  }

  async function handleSubmitPixProof(e: FormEvent) {
    e.preventDefault();
    if (!pixOrder || needsInvoice === null) return;
    setSubmittingPix(true);
    try {
      await apiFetch(`/api/orders/${pixOrder.id}/pix-submit`, {
        method: 'POST',
        body: JSON.stringify({
          needs_invoice: needsInvoice,
          pix_slot: selectedPixSlot || (needsInvoice ? 1 : 2),
          proof_text: proofText,
          proof_image: proofImage,
        }),
      });
      setPixOrder(null);
      setNeedsInvoice(null);
      setSelectedPixSlot(null);
      setShowProofForm(false);
      setProofText('');
      setProofImage('');
      await onRefresh();
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao enviar comprovante.');
    } finally {
      setSubmittingPix(false);
    }
  }

  function applyFavoriteAddress(fav: FavoriteAddress, target: 'pickup' | 'delivery') {
    const val: SelectedAddressValue = {
      address: fav.address,
      neighborhood: fav.neighborhood || 'Centro',
      city: fav.city || 'Curitiba',
      cep: fav.cep || '',
      lat: fav.lat ?? -25.4372,
      lng: fav.lng ?? -49.27,
      confirmed: true,
    };
    if (target === 'pickup') setPickup(val);
    else setDelivery(val);
    setFeedback(`Endereço favorito "${fav.label}" aplicado na ${target === 'pickup' ? 'coleta' : 'entrega'}.`);
  }

  async function handleSaveFavoriteAddress(e: FormEvent) {
    e.preventDefault();
    if (!savingFavTarget) return;
    const addrObj = savingFavTarget === 'pickup' ? pickup : delivery;
    if (!addrObj || !addrObj.address.trim() || !favLabel.trim()) {
      setErrorMsg('Informe um nome (ex: Casa, Trabalho) e um endereço válido para salvar.');
      return;
    }
    setSavingFav(true);
    setErrorMsg('');
    try {
      const res = await apiFetch<{ address: FavoriteAddress }>('/api/favorite-addresses', {
        method: 'POST',
        body: JSON.stringify({
          label: favLabel.trim(),
          address: addrObj.address,
          neighborhood: addrObj.neighborhood,
          city: addrObj.city,
          cep: addrObj.cep,
          lat: addrObj.lat,
          lng: addrObj.lng,
        }),
      });
      setFavorites((prev) => [...prev, res.address]);
      setSavingFavTarget(null);
      setFavLabel('');
      setFeedback(`Endereço "${res.address.label}" salvo nos seus favoritos!`);
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao salvar endereço favorito.');
    } finally {
      setSavingFav(false);
    }
  }

  async function handleDeleteFavorite(id: number) {
    try {
      await apiFetch(`/api/favorite-addresses/${id}`, { method: 'DELETE' });
      setFavorites((prev) => prev.filter((f) => f.id !== id));
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao remover endereço favorito.');
    }
  }

  async function handleSendEmergencyAlert(e: FormEvent) {
    e.preventDefault();
    setSendingEmergency(true);
    setErrorMsg('');
    const activeOrder = activeOrders[0];
    const sendWithCoords = async (lat?: number | null, lng?: number | null) => {
      try {
        await apiFetch('/api/emergency-alert', {
          method: 'POST',
          body: JSON.stringify({
            type: 'client_emergency',
            order_id: activeOrder?.id ?? null,
            lat: lat ?? user.lat ?? null,
            lng: lng ?? user.lng ?? null,
            message: emergencyNote.trim(),
          }),
        });
        setShowEmergencyModal(false);
        setEmergencyNote('');
        setFeedback('🚨 Alerta de emergência e sua localização foram enviados para a Central!');
      } catch (err: any) {
        setErrorMsg(err.message || 'Não foi possível enviar o alerta de emergência.');
      } finally {
        setSendingEmergency(false);
      }
    };

    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          sendWithCoords(pos.coords.latitude, pos.coords.longitude);
        },
        () => {
          sendWithCoords(user.lat, user.lng);
        },
        { enableHighAccuracy: true, timeout: 4000 }
      );
    } else {
      await sendWithCoords(user.lat, user.lng);
    }
  }

  function computeDraftTip(draft?: {
    tipPreset: '0' | '2' | '5' | '10' | 'custom';
    tipCustom: string;
  }): number {
    if (!draft) return 0;
    if (draft.tipPreset === 'custom') {
      const parsed = Number(String(draft.tipCustom || '').replace(',', '.'));
      return Number.isFinite(parsed) && parsed > 0 ? Number(parsed.toFixed(2)) : 0;
    }
    const presetVal = Number(draft.tipPreset || 0);
    return Number.isFinite(presetVal) && presetVal > 0 ? presetVal : 0;
  }

  async function handleSubmitRating(orderId: number) {
    const draft = ratingDrafts[orderId];
    if (!draft || draft.stars < 1 || draft.stars > 5) {
      setErrorMsg('Escolha de 1 a 5 estrelas para avaliar o motoboy.');
      return;
    }
    const tipAmount = computeDraftTip(draft);
    if (draft.tipPreset === 'custom' && tipAmount > 500) {
      setErrorMsg('A gorjeta máxima permitida por corrida é de R$ 500,00.');
      return;
    }
    setRatingDrafts((prev) => ({ ...prev, [orderId]: { ...draft, saving: true } }));
    setErrorMsg('');
    try {
      await apiFetch(`/api/orders/${orderId}/rate`, {
        method: 'POST',
        body: JSON.stringify({ rating: draft.stars, comment: draft.comment, tip_amount: tipAmount }),
      });
      setFeedback(
        tipAmount > 0
          ? `Avaliação e gorjeta de ${formatCurrency(tipAmount)} enviadas! 100% da gorjeta vai para o motoboy.`
          : 'Avaliação enviada! Obrigado pelo retorno.'
      );
      await onRefresh();
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        queueOfflineAction(
          `/api/orders/${orderId}/rate`,
          'POST',
          { rating: draft.stars, comment: draft.comment, tip_amount: tipAmount },
          `Avaliação da corrida #${orderId}`
        );
        setFeedback('Sem conexão: avaliação salva e será enviada quando o sinal voltar.');
      } else {
        setErrorMsg(err.message || 'Erro ao enviar avaliação.');
      }
    } finally {
      setRatingDrafts((prev) =>
        prev[orderId] ? { ...prev, [orderId]: { ...prev[orderId], saving: false } } : prev
      );
    }
  }

  async function handleProfilePhotoChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file, 480, 0.72);
      setProfPhotoData(compressed);
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro ao processar foto.');
    }
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    if (profNewPassword) {
      if (!profCurrentPassword) {
        setErrorMsg('Para alterar a senha, informe sua senha atual.');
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
    const offlineSafePayload = {
      full_name: profName.trim() || user.full_name,
      phone: profPhone.trim(),
      address: profAddress.trim(),
      neighborhood: profNeighborhood.trim(),
      city: profCity.trim() || 'Curitiba',
      photo_data: profPhotoData,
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
      onUserUpdated?.(res.user);
      setProfCurrentPassword('');
      setProfNewPassword('');
      setProfConfirmPassword('');
      setFeedback(
        profNewPassword
          ? 'Dados e nova senha atualizados com sucesso!'
          : 'Dados do seu perfil atualizados com sucesso!'
      );
      await onRefresh();
    } catch (err: any) {
      if (isNetworkOfflineError(err) && !profNewPassword) {
        queueOfflineAction('/api/profile/me', 'PUT', offlineSafePayload, 'Atualização do Perfil');
        setFeedback('Sem conexão: alterações do perfil salvas e serão enviadas quando voltar.');
      } else {
        setErrorMsg(err.message || 'Erro ao salvar dados do perfil.');
      }
    } finally {
      setSavingProfile(false);
    }
  }

  // Financial report math for this client
  const billableOrders = orders.filter(
    (o) => o.status !== 'cancelled' || Number(o.cancel_fee || 0) > 0
  );
  const totalOrdersBilled = billableOrders.reduce(
    (acc, o) => acc + (o.status === 'cancelled' ? Number(o.cancel_fee || 0) : Number(o.total_amount || 0)),
    0
  );
  const totalPixOrdersPaid = orders
    .filter((o) => (o.pix_payment_status === 'paid' || o.is_paid === 1) && o.status !== 'cancelled')
    .reduce((acc, o) => acc + Number(o.total_amount || 0), 0);
  const totalManualPayments = payments.reduce((acc, p) => acc + Number(p.amount || 0), 0);
  const totalPaid = totalPixOrdersPaid + totalManualPayments;
  const balanceDue = Math.max(0, Number((totalOrdersBilled - totalPaid).toFixed(2)));

  const isPeriodicClient = isPeriodicPaymentMethod(user.payment_method);
  const nowLocal = new Date();
  const todayLocalKey = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;
  const dueDateKey = user.payment_due_date ? String(user.payment_due_date).slice(0, 10) : '';
  const isDueDateReached = Boolean(isPeriodicClient && dueDateKey && todayLocalKey >= dueDateKey);
  const clientPaymentSummary = formatClientPaymentSummary(
    user.payment_method,
    user.payment_due_date
  );

  const activeOrders = orders.filter((o) => o.status !== 'delivered' && o.status !== 'cancelled');
  const finishedOrders = orders.filter((o) => o.status === 'delivered' || o.status === 'cancelled');
  const displayedOrders = orderListFilter === 'active' ? activeOrders : finishedOrders;

  const clientTabTokens = useMemo<
    Partial<Record<'new' | 'orders' | 'report' | 'history' | 'profile' | 'chat', string[]>>
  >(
    () => ({
      orders: orders.map((o) => `o:${o.id}:${o.status}`),
    }),
    [orders]
  );

  const unseenClientTabCounts = useSeenTokenCounts<
    'new' | 'orders' | 'report' | 'history' | 'profile' | 'chat'
  >(`motoboy_menu_seen_client_${user.id}`, tab, clientTabTokens);
  const unseenChatCount = useChatMenuBadgeCount(
    `motoboy_chat_seen_client_${user.id}`,
    tab === 'chat',
    chatThreads
  );

  const openCentralChat = () => {
    setPreferredChatThreadKey(`client_central:${user.id}`);
    setTab('chat');
  };

  return (
    <div className="max-w-[1200px] w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
      <NoticesBanner notices={notices} onMarkRead={onMarkNoticeRead} />

      {/* Segmented Navigation & Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap sm:inline-flex items-center gap-1 p-1 bg-zinc-950 rounded-xl max-w-full">
          <button
            type="button"
            onClick={() => setTab('new')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
              tab === 'new'
                ? 'bg-orange-600 text-white shadow-sm'
                : 'text-zinc-300 hover:text-white'
            }`}
          >
            <PlusCircle className="w-4 h-4" />
            Pedir Corrida
          </button>
          <button
            type="button"
            onClick={() => setTab('orders')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
              tab === 'orders'
                ? 'bg-orange-600 text-white shadow-sm'
                : 'text-zinc-300 hover:text-white'
            }`}
          >
            Minhas Corridas
            {unseenClientTabCounts.orders > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-purple-700 text-white text-[10px] font-mono font-bold tabular-nums">
                {unseenClientTabCounts.orders}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('report')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
              tab === 'report'
                ? 'bg-orange-600 text-white shadow-sm'
                : 'text-zinc-300 hover:text-white'
            }`}
          >
            <FileText className="w-4 h-4" />
            Meu Relatório
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
              tab === 'history'
                ? 'bg-orange-600 text-white shadow-sm'
                : 'text-zinc-300 hover:text-white'
            }`}
          >
            <History className="w-4 h-4" />
            Histórico
          </button>
          <button
            type="button"
            onClick={() => setTab('profile')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
              tab === 'profile'
                ? 'bg-orange-600 text-white shadow-sm'
                : 'text-zinc-300 hover:text-white'
            }`}
          >
            <UserCog className="w-4 h-4" />
            Meu Perfil
          </button>
          <button
            type="button"
            onClick={() => setTab('chat')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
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

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openCentralChat}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-semibold whitespace-nowrap shadow-sm"
          >
            <Headphones className="w-3.5 h-3.5" />
            Falar com a Central
          </button>
          {settings.company_phone && (
            <a
              href={`tel:${settings.company_phone.replace(/\D/g, '')}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-semibold whitespace-nowrap"
            >
              <Phone className="w-3.5 h-3.5 text-emerald-600" />
              Ligar Central
            </a>
          )}
          <button
            type="button"
            onClick={() => setShowEmergencyModal(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold whitespace-nowrap shadow-sm"
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            EMERGÊNCIA
          </button>
          <div className="text-xs text-zinc-600 dark:text-zinc-400">
            Cadastro <span className="font-mono font-semibold text-purple-800 dark:text-purple-300">{user.registration_number}</span>
            <span className="mx-1.5">·</span>
            <span className="font-medium text-zinc-800 dark:text-zinc-200">
              {clientPaymentSummary}
              {!isPeriodicClient ? ' (no ato da corrida)' : ''}
            </span>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg('')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {queuedOrders.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/60 px-4 py-3 text-xs sm:text-sm text-amber-900 dark:text-amber-200 space-y-1">
          <div className="font-semibold">
            {queuedOrders.length} corrida(s) salva(s) offline — enviando automaticamente assim que a conexão voltar:
          </div>
          <div className="text-xs opacity-90">
            {queuedOrders.map((q) => q.summary).join(' · ')}
          </div>
        </div>
      )}

      {feedback && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 px-4 py-3 text-sm text-blue-800 dark:text-blue-200 flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* TAB 1: NEW RIDE */}
      {tab === 'new' && (
        <form
          onSubmit={handleCreateOrder}
          className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 sm:p-7 space-y-6 shadow-sm"
        >
          <div className="border-b border-zinc-200 dark:border-zinc-800 pb-4">
            <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300">
              Solicitar Nova Entrega
            </h2>
            <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">
              Escolha os endereços na lista com bairro e cidade exatos. O valor é calculado automaticamente pela sua tabela.
            </p>
          </div>

          {/* Favorite Addresses Quick Bar */}
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-purple-900 dark:text-purple-300">
                <Bookmark className="w-3.5 h-3.5 text-orange-600" />
                Endereços Favoritos (Casa, Trabalho...)
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {pickup?.address && (
                  <button
                    type="button"
                    onClick={() => {
                      setFavLabel('');
                      setSavingFavTarget('pickup');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-orange-300 dark:border-orange-800 text-orange-700 dark:text-orange-300 hover:bg-orange-50 dark:hover:bg-orange-950/40 text-[11px] font-semibold"
                  >
                    <BookmarkPlus className="w-3 h-3" />
                    Salvar Coleta
                  </button>
                )}
                {delivery?.address && (
                  <button
                    type="button"
                    onClick={() => {
                      setFavLabel('');
                      setSavingFavTarget('delivery');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-800 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/40 text-[11px] font-semibold"
                  >
                    <BookmarkPlus className="w-3 h-3" />
                    Salvar Entrega
                  </button>
                )}
              </div>
            </div>

            {favorites.length === 0 ? (
              <p className="text-[11px] text-zinc-500">
                Preencha uma coleta ou entrega e clique em &ldquo;Salvar Coleta/Entrega&rdquo; para preencher com 1 toque nas próximas corridas.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {favorites.map((fav) => (
                  <div
                    key={fav.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-xs"
                  >
                    <span className="font-bold text-zinc-800 dark:text-zinc-100">{fav.label}:</span>
                    <span className="text-zinc-500 truncate max-w-[160px]" title={fav.address}>
                      {fav.neighborhood || fav.address}
                    </span>
                    <button
                      type="button"
                      onClick={() => applyFavoriteAddress(fav, 'pickup')}
                      className="px-1.5 py-0.5 rounded bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300 text-[10px] font-bold hover:bg-orange-200"
                    >
                      Coleta
                    </button>
                    <button
                      type="button"
                      onClick={() => applyFavoriteAddress(fav, 'delivery')}
                      className="px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-300 text-[10px] font-bold hover:bg-purple-200"
                    >
                      Entrega
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteFavorite(fav.id)}
                      title="Excluir favorito"
                      className="text-zinc-400 hover:text-red-600 p-0.5"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <AddressPicker
              label="1. Endereço de Coleta (Origem)"
              value={pickup}
              onChange={setPickup}
              placeholder="Rua e número da coleta (ex: Marechal Floriano Peixoto, 250)..."
              allowTypedAddress
            />
            {user.address && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 px-1">
                <span>
                  Origem padrão do cadastro:{' '}
                  <strong className="text-zinc-700 dark:text-zinc-200">
                    {user.address}
                    {user.neighborhood ? ` — ${user.neighborhood}` : ''}
                  </strong>
                </span>
                {pickup?.address?.trim() !== user.address.trim() && (
                  <button
                    type="button"
                    onClick={() => setPickup(buildClientOriginPickup(user))}
                    className="font-semibold text-orange-600 hover:underline"
                  >
                    Restaurar meu endereço
                  </button>
                )}
              </div>
            )}
          </div>

          <AddressPicker
            label="2. Endereço de Entrega"
            value={delivery}
            onChange={setDelivery}
            placeholder="Rua e número da entrega (ex: República Argentina, 5)..."
            allowTypedAddress
          />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
            <div>
              <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1.5">
                Forma de Pagamento (definida pela Central)
              </label>
              <div className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 space-y-0.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-purple-900 dark:text-purple-300">
                    {formatPaymentMethodLabel(user.payment_method)}
                  </span>
                  {isPeriodicClient && user.payment_due_date && (
                    <span className="text-xs font-semibold text-orange-700 dark:text-orange-400">
                      Vencimento: {formatDateBR(user.payment_due_date)}
                    </span>
                  )}
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                  {isPeriodicClient
                    ? 'Você não paga no ato da corrida — os valores acumulam para fechamento.'
                    : 'Pagamento realizado no ato da corrida.'}
                </div>
              </div>
            </div>

            <div className="flex items-end">
              <label className="w-full flex items-center justify-between px-4 py-2.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 cursor-pointer">
                <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  Ida e Volta (Retorno)
                </span>
                <input
                  type="checkbox"
                  checked={hasReturn}
                  onChange={(e) => setHasReturn(e.target.checked)}
                  className="w-4 h-4 accent-orange-600"
                />
              </label>
            </div>
          </div>

          {/* Schedule Ride Option */}
          <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 p-4 space-y-3">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-blue-900 dark:text-blue-200">
                <CalendarClock className="w-4 h-4 text-blue-600" />
                Agendar Corrida para data e horário específico
              </span>
              <input
                type="checkbox"
                checked={isScheduled}
                onChange={(e) => setIsScheduled(e.target.checked)}
                className="w-4 h-4 accent-blue-600"
              />
            </label>
            {isScheduled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <input
                  type="datetime-local"
                  min={getLocalDatetimeMin()}
                  value={scheduledFor}
                  onChange={(e) => setScheduledFor(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-blue-300 dark:border-blue-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <p className="text-xs text-blue-700 dark:text-blue-300">
                  Avisaremos 1h, 40min e 20min antes, e abriremos aos motoboys automaticamente no horário marcado.
                </p>
              </div>
            )}
          </div>

          <div>
            <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1.5">
              Observações para o motoboy
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ex: Procurar por João na recepção, pacote frágil..."
              className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-sm font-medium text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
              <span>{errorMsg}</span>
              <button type="button" onClick={() => setErrorMsg('')}>
                <X className="w-4 h-4 shrink-0" />
              </button>
            </div>
          )}

          {/* Price & FULL Priority Bar */}
          <div className="rounded-xl border border-purple-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-xs font-medium text-purple-800 dark:text-purple-300">
                {quote?.missingClientZone || !user.assigned_zone_id
                  ? 'Cadastro sem tabela vinculada — consulte a Central (cálculo por KM / padrão)'
                  : quote?.pricingRule === 'out_of_table_km'
                  ? `Bairro fora da sua tabela (${quote?.zoneName || 'vinculada'}) — cálculo direto Coleta → Entrega por KM`
                  : quote?.zoneName
                  ? `Valor calculado rigorosamente pela sua tabela (${quote.zoneName})`
                  : 'Valor calculado pela tabela vinculada ao seu cadastro'}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-display text-2xl sm:text-3xl font-bold text-zinc-950 dark:text-white tabular-nums">
                  {quote ? formatCurrency(quote.totalAmount) : 'Selecione a entrega'}
                </span>

                {/* Compact, attractive FULL Priority button next to price */}
                <button
                  type="button"
                  onClick={() => setIsFull(!isFull)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-all whitespace-nowrap shrink-0 ${
                    isFull
                      ? 'bg-purple-700 border-purple-700 text-white shadow-sm'
                      : 'bg-white dark:bg-zinc-900 border-purple-400 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-zinc-800'
                  }`}
                >
                  <Zap className="w-3.5 h-3.5" />
                  Full {isFull ? `(+${settings.full_extra_percent}%)` : ''}
                </button>
              </div>
              {quote && (
                <div className="text-xs text-blue-700 dark:text-blue-300 tabular-nums">
                  Corrida: {formatCurrency(quote.baseAmount)}
                  {quote.pricingRule === 'out_of_table_km' && quote.distanceKm
                    ? ` (Fora da tabela: ${quote.distanceKm.toFixed(2)} km × ${formatCurrency(quote.kmRate || 2.25)}/km)`
                    : ''}
                  {quote.returnAmount > 0 ? ` · Retorno fixo: ${formatCurrency(quote.returnAmount)}` : ''}
                  {quote.fullAmount > 0 ? ` · Prioridade Full: ${formatCurrency(quote.fullAmount)}` : ''}
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="px-6 py-3 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-semibold text-sm transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 shadow-sm"
            >
              {submitting ? 'Confirmando...' : 'Confirmar Pedido'}
            </button>
          </div>
        </form>
      )}

      {/* TAB 2: ORDERS */}
      {tab === 'orders' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-1 bg-zinc-950 rounded-lg">
              <button
                type="button"
                onClick={() => setOrderListFilter('active')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                  orderListFilter === 'active'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-zinc-300 hover:text-white'
                }`}
              >
                Em Andamento ({activeOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setOrderListFilter('finished')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                  orderListFilter === 'finished'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-zinc-300 hover:text-white'
                }`}
              >
                Corridas Finalizadas ({finishedOrders.length})
              </button>
            </div>
          </div>

          {displayedOrders.length === 0 ? (
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-8 text-center text-sm text-zinc-500">
              Nenhuma corrida nesta lista.
            </div>
          ) : (
            <div className="space-y-4">
              {displayedOrders.map((o) => {
                const currentStepIdx = STEPS.findIndex((s) => s.key === o.status);

                return (
                  <div
                    key={o.id}
                    className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4 shadow-sm"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                          <span className="font-mono font-bold text-purple-900 dark:text-purple-300 text-sm">
                            {o.order_code}
                          </span>
                          <span>·</span>
                          <span>{formatDateTime(o.created_at)}</span>
                          <span>·</span>
                          <span>{formatPaymentMethodLabel(o.payment_method)}</span>
                          {o.is_full === 1 && (
                            <>
                              <span>·</span>
                              <span className="px-2 py-0.5 rounded bg-purple-700 text-white font-bold">
                                FULL
                              </span>
                            </>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-1">
                          Criado por: <span className="font-semibold text-zinc-700 dark:text-zinc-200">{o.created_by_name || o.client_name}</span>
                        </div>
                        <div className="mt-2 space-y-1 text-sm">
                          <div>
                            <span className="font-semibold text-orange-700 dark:text-orange-400">Coleta: </span>
                            {o.pickup_address} — {o.pickup_neighborhood}, {o.pickup_city}
                          </div>
                          <div>
                            <span className="font-semibold text-purple-800 dark:text-purple-300">Entrega: </span>
                            {o.delivery_address} — {o.delivery_neighborhood}, {o.delivery_city}
                          </div>
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="font-display text-xl font-bold text-zinc-950 dark:text-white tabular-nums">
                          {o.status === 'cancelled'
                            ? o.cancel_fee > 0
                              ? `Taxa: ${formatCurrency(o.cancel_fee)}`
                              : 'Cancelada (R$ 0,00)'
                            : formatCurrency(o.total_amount)}
                        </div>
                        {o.has_return === 1 && (
                          <div className="text-[11px] font-semibold text-purple-700 dark:text-purple-300 mt-0.5">
                            Com Retorno
                          </div>
                        )}
                        {o.is_scheduled === 1 && o.scheduled_for && (
                          <div className="text-[11px] font-semibold text-blue-700 dark:text-blue-300 mt-0.5">
                            Agendada: {formatDateTime(o.scheduled_for)}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Live Accepted Courier Card (Photo, Rating, ETA, Call, Chat, Arrival, Live GPS Map) */}
                    {o.status !== 'waiting' && o.status !== 'cancelled' && o.courier_name && (() => {
                      const isActiveRide = ['accepted', 'collected', 'in_transit'].includes(o.status);
                      const hasCourierPos = o.courier_lat != null && o.courier_lng != null;
                      const targetLat =
                        o.status === 'accepted'
                          ? o.pickup_lat ?? -25.4372
                          : o.delivery_lat ?? -25.4422;
                      const targetLng =
                        o.status === 'accepted'
                          ? o.pickup_lng ?? -49.27
                          : o.delivery_lng ?? -49.2845;
                      const distKm = hasCourierPos
                        ? haversineKm(o.courier_lat!, o.courier_lng!, targetLat, targetLng)
                        : null;
                      const etaMin =
                        distKm != null ? Math.max(1, Math.round((distKm / 30) * 60)) : null;

                      const routeStops: RouteStop[] = [];
                      if (o.pickup_lat != null && o.pickup_lng != null) {
                        routeStops.push({
                          orderId: o.id,
                          orderCode: o.order_code,
                          type: 'pickup',
                          address: o.pickup_address,
                          neighborhood: o.pickup_neighborhood,
                          city: o.pickup_city,
                          lat: o.pickup_lat,
                          lng: o.pickup_lng,
                          isFull: o.is_full === 1,
                          clientName: o.client_name,
                        });
                      }
                      if (o.delivery_lat != null && o.delivery_lng != null) {
                        routeStops.push({
                          orderId: o.id,
                          orderCode: o.order_code,
                          type: 'delivery',
                          address: o.delivery_address,
                          neighborhood: o.delivery_neighborhood,
                          city: o.delivery_city,
                          lat: o.delivery_lat,
                          lng: o.delivery_lng,
                          isFull: o.is_full === 1,
                          clientName: o.client_name,
                        });
                      }

                      return (
                        <div className="space-y-3">
                          <div className="rounded-xl border border-orange-200 dark:border-orange-900 bg-orange-50/70 dark:bg-orange-950/30 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                            <div className="flex items-center gap-3">
                              {o.courier_photo_data ? (
                                <img
                                  src={o.courier_photo_data}
                                  alt={o.courier_name}
                                  loading="lazy"
                                  decoding="async"
                                  className="w-11 h-11 rounded-full object-cover border-2 border-orange-500 shrink-0"
                                />
                              ) : (
                                <div className="w-11 h-11 rounded-full bg-orange-600 text-white font-bold flex items-center justify-center text-sm shrink-0">
                                  {o.courier_name.charAt(0).toUpperCase()}
                                </div>
                              )}
                              <div className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-bold text-orange-800 dark:text-orange-300">
                                    {o.arrived_at && o.status === 'in_transit'
                                      ? '📍 Motoboy chegou — Aguardando entrega!'
                                      : o.arrived_at && o.status === 'accepted'
                                      ? '📍 Motoboy chegou — Aguardando retirada!'
                                      : o.status === 'accepted'
                                      ? 'Motoboy a caminho da coleta'
                                      : o.status === 'collected'
                                      ? 'Pedido coletado'
                                      : o.status === 'in_transit'
                                      ? 'Em rota para entrega'
                                      : 'Corrida finalizada'}
                                  </span>
                                  {o.courier_rating_avg != null && (
                                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold">
                                      <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                                      {Number(o.courier_rating_avg).toFixed(1)}
                                    </span>
                                  )}
                                </div>
                                <div className="text-zinc-800 dark:text-zinc-200 font-semibold">
                                  Motoboy: <span className="text-blue-700 dark:text-blue-300">{o.courier_name}</span>
                                  {' · '}
                                  Placa: <span className="font-mono text-purple-800 dark:text-purple-300">{o.courier_plate || 'Não informada'}</span>
                                </div>
                                {isActiveRide && etaMin != null && distKm != null && (
                                  <div className="text-emerald-700 dark:text-emerald-400 font-semibold">
                                    Chegada estimada: ~{etaMin} min ({distKm.toFixed(1)} km{' '}
                                    {o.status === 'accepted' ? 'até a coleta' : 'até a entrega'})
                                  </div>
                                )}
                              </div>
                            </div>

                            {isActiveRide && (
                              <div className="flex flex-wrap items-center gap-2">
                                {o.courier_phone && (
                                  <a
                                    href={`tel:${o.courier_phone.replace(/\D/g, '')}`}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold whitespace-nowrap"
                                  >
                                    <Phone className="w-3.5 h-3.5" />
                                    Ligar
                                  </a>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPreferredChatThreadKey(
                                      o.courier_id ? `client_courier:${o.id}` : `client_central:${user.id}`
                                    );
                                    setTab('chat');
                                  }}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold whitespace-nowrap"
                                >
                                  <MessageCircle className="w-3.5 h-3.5" />
                                  Mensagem
                                </button>
                              </div>
                            )}
                          </div>

                          {isActiveRide && (hasCourierPos || routeStops.length > 0) && (
                            <div className="rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-800 space-y-1.5 p-2 bg-zinc-50 dark:bg-zinc-950">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-zinc-600 dark:text-zinc-300 px-1">
                                <span className="inline-flex items-center gap-1.5">
                                  <MapPin className="w-3.5 h-3.5 text-blue-600" />
                                  Localização do motoboy em tempo real
                                  {hasCourierPos ? (
                                    <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-bold">
                                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                                      Ao vivo
                                      {o.courier_location_updated_at && (
                                        <span className="font-mono font-normal text-[10px] text-zinc-500 dark:text-zinc-400">
                                          · {new Date(o.courier_location_updated_at).toLocaleTimeString('pt-BR', {
                                            hour: '2-digit',
                                            minute: '2-digit',
                                            second: '2-digit',
                                          })}
                                        </span>
                                      )}
                                    </span>
                                  ) : (
                                    <span className="text-amber-600 dark:text-amber-400">
                                      {o.courier_id
                                        ? '(Aguardando sinal GPS...)'
                                        : '(Em atendimento pela Central / WhatsApp)'}
                                    </span>
                                  )}
                                </span>
                                {etaMin != null && (
                                  <span className="text-blue-700 dark:text-blue-300">
                                    ETA ~{etaMin} min
                                  </span>
                                )}
                              </div>
                              <OsmMap
                                mode="route"
                                hasCourierPos={hasCourierPos}
                                activeLeg={o.status === 'accepted' ? 'pickup' : 'delivery'}
                                courierLat={o.courier_lat ?? targetLat}
                                courierLng={o.courier_lng ?? targetLng}
                                stops={routeStops}
                                heightClass="h-52"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Status Badge when waiting: Viewers count + Timer + 3-min alert */}
                    {o.status === 'waiting' && (() => {
                      const isWaitingOpen = !(o.is_scheduled === 1 && o.schedule_opened !== 1);
                      const createdMs = new Date(o.created_at).getTime();
                      const elapsedSec = Math.max(0, Math.floor((nowMs - createdMs) / 1000));
                      const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
                      const ss = String(elapsedSec % 60).padStart(2, '0');
                      const autoRemSec =
                        o.assignment_type === 'auto' && o.assigned_at
                          ? Math.max(
                              0,
                              Math.ceil((new Date(o.assigned_at).getTime() + 15000 - nowMs) / 1000)
                            )
                          : null;
                      const show3mAlert =
                        isWaitingOpen && (o.wait_3m_notified === 1 || elapsedSec >= 180);

                      return (
                        <div className="space-y-2">
                          <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-blue-800 dark:text-blue-200">
                              {!isWaitingOpen
                                ? `Corrida agendada para ${formatDateTime(o.scheduled_for)} — aguardando horário`
                                : 'Aguardando um motoboy aceitar...'}
                            </span>
                            {isWaitingOpen && (
                              <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold">
                                <span className="inline-flex items-center gap-1 text-purple-800 dark:text-purple-300">
                                  <Eye className="w-3.5 h-3.5" />
                                  {o.online_couriers_viewing_count ?? 0} motoboy(s) vendo agora
                                </span>
                                <span className="inline-flex items-center gap-1 font-mono text-zinc-700 dark:text-zinc-200">
                                  <Clock className="w-3.5 h-3.5 text-orange-600" />
                                  Aguardando há {mm}:{ss}
                                </span>
                                {autoRemSec !== null && autoRemSec > 0 && (
                                  <span className="px-2 py-0.5 rounded bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300">
                                    Resposta atual: {autoRemSec}s
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {show3mAlert && (
                            <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
                              <span className="font-semibold">
                                ⚠️ Já se passaram 3 minutos sem aceite — continuamos chamando motoboys disponíveis.
                              </span>
                              <button
                                type="button"
                                onClick={openCentralChat}
                                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px]"
                              >
                                Falar com a Central
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Progress Bar: Motoboy a caminho -> Coletado -> Em rota de entrega -> Entregue */}
                    {o.status !== 'cancelled' && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                        {STEPS.map((step, idx) => {
                          const done = currentStepIdx >= idx;
                          return (
                            <div key={step.key} className="space-y-1">
                              <div
                                className={`h-1.5 rounded-full ${
                                  done
                                    ? 'bg-orange-600'
                                    : 'bg-zinc-200 dark:bg-zinc-800'
                                }`}
                              />
                              <div
                                className={`text-[11px] font-medium truncate ${
                                  done
                                    ? 'text-zinc-900 dark:text-zinc-100 font-semibold'
                                    : 'text-zinc-400 dark:text-zinc-500'
                                }`}
                              >
                                {step.label}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {o.status === 'cancelled' && o.cancel_reason && (
                      <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300 font-medium">
                        Corrida cancelada — Motivo: {o.cancel_reason}
                      </div>
                    )}

                    {/* Delivery Proof Display + Rating Prompt */}
                    {o.status === 'delivered' && (
                      <div className="space-y-3">
                        {(o.receiver_name || o.delivery_photo_data || o.courier_name) && (
                          <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-3 flex flex-wrap items-center gap-4">
                            {o.delivery_photo_data && (
                              <img
                                src={o.delivery_photo_data}
                                alt="Comprovante da entrega"
                                loading="lazy"
                                decoding="async"
                                className="w-16 h-16 rounded-lg object-cover border border-blue-300"
                              />
                            )}
                            <div className="text-xs space-y-0.5">
                              <div className="font-semibold text-blue-800 dark:text-blue-300">
                                Entregue para: {o.receiver_name || '—'}
                                {o.courier_name ? ` · Entregue por: ${o.courier_name}` : ''}
                              </div>
                              <div className="text-zinc-600 dark:text-zinc-400">
                                Finalizada em {formatDateTime(o.delivered_at)}
                              </div>
                            </div>
                          </div>
                        )}

                        {o.courier_rating ? (
                          <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/25 px-3.5 py-2.5 text-xs space-y-1">
                            <div className="flex flex-wrap items-center gap-2 font-bold text-amber-800 dark:text-amber-300">
                              <span>Sua avaliação:</span>
                              <span className="inline-flex items-center gap-0.5">
                                {[1, 2, 3, 4, 5].map((s) => (
                                  <Star
                                    key={s}
                                    className={`w-3.5 h-3.5 ${
                                      s <= (o.courier_rating || 0)
                                        ? 'fill-amber-500 text-amber-500'
                                        : 'text-zinc-300 dark:text-zinc-600'
                                    }`}
                                  />
                                ))}
                              </span>
                              {Number(o.tip_amount || 0) > 0 && (
                                <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-bold">
                                  Gorjeta: {formatCurrency(Number(o.tip_amount || 0))} (100% motoboy)
                                </span>
                              )}
                            </div>
                            {o.courier_rating_comment && (
                              <p className="text-zinc-700 dark:text-zinc-300">
                                &ldquo;{o.courier_rating_comment}&rdquo;
                              </p>
                            )}
                          </div>
                        ) : (
                          <div className="rounded-xl border border-purple-200 dark:border-purple-900 bg-purple-50/60 dark:bg-purple-950/25 p-3.5 space-y-3">
                            <div className="text-xs font-bold text-purple-900 dark:text-purple-200">
                              Avalie o atendimento de {o.courier_name || 'seu motoboy'}:
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {[1, 2, 3, 4, 5].map((starVal) => {
                                const curStars = ratingDrafts[o.id]?.stars || 0;
                                return (
                                  <button
                                    key={starVal}
                                    type="button"
                                    onClick={() =>
                                      setRatingDrafts((prev) => ({
                                        ...prev,
                                        [o.id]: {
                                          stars: starVal,
                                          comment: prev[o.id]?.comment || '',
                                          tipPreset: prev[o.id]?.tipPreset || '0',
                                          tipCustom: prev[o.id]?.tipCustom || '',
                                          saving: false,
                                        },
                                      }))
                                    }
                                    className="p-1 rounded hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors"
                                    aria-label={`Avaliar com ${starVal} estrela(s)`}
                                  >
                                    <Star
                                      className={`w-6 h-6 ${
                                        starVal <= curStars
                                          ? 'fill-amber-500 text-amber-500'
                                          : 'text-zinc-300 dark:text-zinc-600'
                                      }`}
                                    />
                                  </button>
                                );
                              })}
                            </div>

                            {/* Optional Tip Selector (100% to Courier) */}
                            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/25 p-2.5 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                                <span className="font-bold text-emerald-900 dark:text-emerald-200">
                                  Deixar uma gorjeta? (opcional)
                                </span>
                                <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                  100% vai para o motoboy
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {[
                                  { id: '0', label: 'Sem gorjeta' },
                                  { id: '2', label: 'R$ 2,00' },
                                  { id: '5', label: 'R$ 5,00' },
                                  { id: '10', label: 'R$ 10,00' },
                                  { id: 'custom', label: 'Outro valor' },
                                ].map((opt) => {
                                  const active = (ratingDrafts[o.id]?.tipPreset || '0') === opt.id;
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() =>
                                        setRatingDrafts((prev) => ({
                                          ...prev,
                                          [o.id]: {
                                            stars: prev[o.id]?.stars || 5,
                                            comment: prev[o.id]?.comment || '',
                                            tipPreset: opt.id as '0' | '2' | '5' | '10' | 'custom',
                                            tipCustom: prev[o.id]?.tipCustom || '',
                                            saving: false,
                                          },
                                        }))
                                      }
                                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                                        active
                                          ? 'bg-emerald-600 border-emerald-600 text-white'
                                          : 'bg-white dark:bg-zinc-900 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/60'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                              {ratingDrafts[o.id]?.tipPreset === 'custom' && (
                                <div className="flex items-center gap-2 pt-1">
                                  <span className="text-xs font-bold text-emerald-800 dark:text-emerald-200">
                                    R$
                                  </span>
                                  <input
                                    type="number"
                                    min="0"
                                    max="500"
                                    step="0.50"
                                    value={ratingDrafts[o.id]?.tipCustom || ''}
                                    onChange={(e) =>
                                      setRatingDrafts((prev) => ({
                                        ...prev,
                                        [o.id]: {
                                          stars: prev[o.id]?.stars || 5,
                                          comment: prev[o.id]?.comment || '',
                                          tipPreset: 'custom',
                                          tipCustom: e.target.value,
                                          saving: false,
                                        },
                                      }))
                                    }
                                    placeholder="Ex: 15.00"
                                    className="w-32 px-2.5 py-1 text-xs rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-zinc-900"
                                  />
                                </div>
                              )}
                            </div>

                            <div className="flex flex-col sm:flex-row gap-2">
                              <input
                                type="text"
                                value={ratingDrafts[o.id]?.comment || ''}
                                onChange={(e) =>
                                  setRatingDrafts((prev) => ({
                                    ...prev,
                                    [o.id]: {
                                      stars: prev[o.id]?.stars || 5,
                                      comment: e.target.value,
                                      tipPreset: prev[o.id]?.tipPreset || '0',
                                      tipCustom: prev[o.id]?.tipCustom || '',
                                      saving: false,
                                    },
                                  }))
                                }
                                placeholder="Comentário rápido (opcional)..."
                                className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                              />
                              <button
                                type="button"
                                disabled={Boolean(ratingDrafts[o.id]?.saving) || !(ratingDrafts[o.id]?.stars)}
                                onClick={() => handleSubmitRating(o.id)}
                                className="px-4 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold disabled:opacity-50 whitespace-nowrap"
                              >
                                {ratingDrafts[o.id]?.saving ? 'Enviando...' : 'Enviar Avaliação'}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* PIX / Paid Status Banner */}
                    {o.pix_payment_status === 'awaiting_confirmation' && (
                      <div className="text-xs font-medium text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-lg px-3 py-2">
                        Aguardando confirmação de pagamento pela Central · Precisava de Nota Fiscal:{' '}
                        <strong>{o.pix_needs_invoice === 1 ? 'SIM' : 'NÃO'}</strong>
                      </div>
                    )}
                    {(o.pix_payment_status === 'paid' || o.is_paid === 1) && (
                      <div className="text-xs font-semibold text-blue-800 dark:text-blue-200 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-lg px-3 py-2">
                        {o.pix_payment_status === 'paid'
                          ? `PAGA via PIX em ${formatDateTime(o.pix_paid_at)}`
                          : `PAGA${o.paid_at ? ` em ${formatDateTime(o.paid_at)}` : ''}`}
                      </div>
                    )}

                    {/* Actions Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleRepeatOrder(o)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40 whitespace-nowrap"
                        >
                          <Repeat className="w-3.5 h-3.5" />
                          Repetir corrida
                        </button>

                        <button
                          type="button"
                          onClick={() => handleCopyOrderData(o)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 whitespace-nowrap"
                        >
                          {copiedOrderId === o.id ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedOrderId === o.id ? 'Copiado!' : 'Copiar Dados'}
                        </button>

                        <button
                          type="button"
                          disabled={creatingTrackOrderId === o.id}
                          onClick={() => handleCopyTrackingLink(o)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-sky-300 dark:border-sky-700 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40 whitespace-nowrap disabled:opacity-50"
                        >
                          {trackCopiedOrderId === o.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Link2 className="w-3.5 h-3.5" />
                          )}
                          {creatingTrackOrderId === o.id
                            ? 'Gerando...'
                            : trackCopiedOrderId === o.id
                            ? 'Link copiado!'
                            : 'Link de Rastreio'}
                        </button>

                        {(trackTokensByOrderId[o.id] || o.tracking_token) && (
                          <a
                            href={`https://wa.me/?text=${encodeURIComponent(
                              `Acompanhe a entrega da corrida *${o.order_code}* ao vivo pelo celular:\n${window.location.origin}/?track=${encodeURIComponent(
                                trackTokensByOrderId[o.id] || o.tracking_token || ''
                              )}`
                            )}`}
                            target="superexpress_whatsapp"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 whitespace-nowrap"
                            title="Enviar link de rastreio pelo WhatsApp"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                            Enviar Rastreio
                          </a>
                        )}

                        {o.status !== 'cancelled' &&
                          o.pix_payment_status !== 'paid' &&
                          o.is_paid !== 1 &&
                          o.pix_payment_status !== 'awaiting_confirmation' &&
                          (!isPeriodicPaymentMethod(o.payment_method) || isDueDateReached ? (
                            <button
                              type="button"
                              onClick={() => {
                                setPixOrder(o);
                                setNeedsInvoice(null);
                                setSelectedPixSlot(null);
                                setShowProofForm(false);
                                setProofText('');
                                setProofImage('');
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-orange-600 text-white hover:bg-orange-700 whitespace-nowrap"
                            >
                              <QrCode className="w-3.5 h-3.5" />
                              {isPeriodicPaymentMethod(o.payment_method)
                                ? 'Fechar conta — Pagar com PIX'
                                : 'Pagar com PIX'}
                            </button>
                          ) : (
                            <span className="inline-flex items-center px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                              Acumulada para fechamento
                              {user.payment_due_date
                                ? ` · Venc.: ${formatDateBR(user.payment_due_date)}`
                                : ''}
                            </span>
                          ))}
                      </div>

                      {o.status !== 'delivered' && o.status !== 'cancelled' && (
                        o.status === 'in_transit' ? (
                          <span className="px-3 py-1.5 text-[11px] font-semibold rounded-lg bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400">
                            Em rota — cancelamento bloqueado
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setCancelReason('');
                              setErrorMsg('');
                              setConfirmCancelOrder(o);
                            }}
                            className="px-3 py-1.5 text-xs font-semibold rounded-lg text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/50 whitespace-nowrap"
                          >
                            Cancelar corrida
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: MY REPORT */}
      {tab === 'report' && (
        <div className="space-y-6">
          <div
            className={`rounded-xl border px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-2 ${
              isPeriodicClient && isDueDateReached && balanceDue > 0
                ? 'border-orange-300 dark:border-orange-800 bg-orange-50 dark:bg-orange-950/50 text-orange-900 dark:text-orange-200'
                : 'border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 text-blue-900 dark:text-blue-200'
            }`}
          >
            <div className="font-semibold">{clientPaymentSummary}</div>
            <div className="text-xs">
              {isPeriodicClient
                ? isDueDateReached && balanceDue > 0
                  ? `Dia de fechar a conta! Total acumulado em aberto: ${formatCurrency(balanceDue)}.`
                  : isDueDateReached
                  ? 'Fechamento em dia — conta quitada.'
                  : `Você não paga no ato da corrida — os valores acumulam até ${formatDateBR(user.payment_due_date)}.`
                : 'Pagamento realizado no ato de cada corrida.'}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5">
              <div className="text-xs text-purple-800 dark:text-purple-300 font-semibold">Total em Corridas / Taxas</div>
              <div className="font-display text-2xl font-bold text-zinc-900 dark:text-white mt-1 tabular-nums">
                {formatCurrency(totalOrdersBilled)}
              </div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5">
              <div className="text-xs text-purple-800 dark:text-purple-300 font-semibold">Total Já Pago</div>
              <div className="font-display text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1 tabular-nums">
                {formatCurrency(totalPaid)}
              </div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5">
              <div className="text-xs text-purple-800 dark:text-purple-300 font-semibold">Situação da Conta</div>
              <div
                className={`font-display text-2xl font-bold mt-1 tabular-nums ${
                  balanceDue === 0
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-orange-600 dark:text-orange-400'
                }`}
              >
                {balanceDue === 0 ? 'Conta quitada' : formatCurrency(balanceDue)}
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-sm text-purple-900 dark:text-purple-300">
                Histórico Financeiro ({billableOrders.length})
              </span>
              <button
                type="button"
                onClick={() =>
                  exportRowsToCsv(
                    `relatorio-financeiro-${user.registration_number.toLowerCase()}.csv`,
                    ['Código', 'Data', 'Destino', 'Situação', 'Valor'],
                    billableOrders.map((o) => [
                      o.order_code,
                      formatDateTime(o.created_at),
                      `${o.delivery_address} (${o.delivery_neighborhood})`,
                      o.status === 'cancelled'
                        ? 'Taxa de cancelamento'
                        : o.pix_payment_status === 'paid' || o.is_paid === 1
                        ? o.pix_payment_status === 'paid'
                          ? 'Pago via PIX'
                          : 'Pago'
                        : o.status === 'delivered'
                        ? 'Entregue'
                        : 'Em andamento',
                      formatCurrency(o.status === 'cancelled' ? o.cancel_fee : o.total_amount),
                    ])
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold"
              >
                <Download className="w-3.5 h-3.5" />
                Baixar / Exportar
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-zinc-950 text-xs text-zinc-200">
                  <tr>
                    <th className="text-left px-4 py-3">Código</th>
                    <th className="text-left px-4 py-3">Data</th>
                    <th className="text-left px-4 py-3">Destino</th>
                    <th className="text-left px-4 py-3">Situação</th>
                    <th className="text-right px-4 py-3">Valor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {billableOrders.map((o) => (
                    <tr key={o.id}>
                      <td className="px-4 py-3 font-mono font-semibold text-purple-800 dark:text-purple-300">{o.order_code}</td>
                      <td className="px-4 py-3 text-xs text-zinc-500">{formatDateTime(o.created_at)}</td>
                      <td className="px-4 py-3">
                        {o.delivery_address} ({o.delivery_neighborhood})
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {o.status === 'cancelled'
                          ? 'Taxa de cancelamento'
                          : o.pix_payment_status === 'paid' || o.is_paid === 1
                          ? o.pix_payment_status === 'paid'
                            ? 'Pago via PIX'
                            : 'Pago'
                          : o.status === 'delivered'
                          ? 'Entregue'
                          : 'Em andamento'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                        {formatCurrency(o.status === 'cancelled' ? o.cancel_fee : o.total_amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: READ-ONLY HISTORY (Summary Cards + Event Log) */}
      {tab === 'history' && (
        <div className="space-y-6">
          {/* Structured Ride History Summary */}
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-semibold text-sm text-purple-900 dark:text-purple-300">
                  Resumo das Corridas Realizadas ({finishedOrders.length})
                </span>
                <div className="text-xs text-zinc-500 mt-0.5">
                  Data, valor, motoboy responsável e avaliação dada
                </div>
              </div>
            </div>
            {finishedOrders.length === 0 ? (
              <div className="p-6 text-center text-sm text-zinc-500">
                Nenhuma corrida concluída ainda.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-4 py-3">Data</th>
                      <th className="text-left px-4 py-3">Corrida</th>
                      <th className="text-left px-4 py-3">Motoboy</th>
                      <th className="text-right px-4 py-3">Valor</th>
                      <th className="text-left px-4 py-3">Nota Dada</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {finishedOrders.map((o) => (
                      <tr key={o.id}>
                        <td className="px-4 py-3 text-xs text-zinc-500 whitespace-nowrap">
                          {formatDateTime(o.delivered_at || o.cancelled_at || o.created_at)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-mono font-bold text-purple-800 dark:text-purple-300">
                            {o.order_code}
                          </div>
                          <div className="text-[11px] text-zinc-500">
                            {o.pickup_neighborhood} → {o.delivery_neighborhood}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs font-semibold">
                          {o.courier_name || '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold tabular-nums">
                          {formatCurrency(o.status === 'cancelled' ? o.cancel_fee : o.total_amount)}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {o.status === 'cancelled' ? (
                            <span className="text-red-600 font-semibold">Cancelada</span>
                          ) : o.courier_rating ? (
                            <div>
                              <span className="font-bold text-amber-600 dark:text-amber-400">
                                {o.courier_rating}⭐
                              </span>
                              {Number(o.tip_amount || 0) > 0 && (
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-semibold">
                                  +Gorjeta {formatCurrency(Number(o.tip_amount || 0))}
                                </span>
                              )}
                              {o.courier_rating_comment && (
                                <span className="text-zinc-500 ml-1.5">
                                  &ldquo;{o.courier_rating_comment}&rdquo;
                                </span>
                              )}
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setTab('orders');
                                setOrderListFilter('finished');
                              }}
                              className="text-orange-600 hover:underline font-semibold"
                            >
                              Avaliar agora
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-semibold text-sm text-purple-900 dark:text-purple-300">
                  Registro Detalhado de Eventos ({history.length})
                </span>
                <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 mt-0.5">
                  {clientPaymentSummary}
                </div>
              </div>
              <span className="text-xs text-blue-600 dark:text-blue-400">Somente visualização</span>
            </div>
            {history.length === 0 ? (
              <div className="p-8 text-center text-sm text-zinc-500">
                Nenhum registro no histórico ainda.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-zinc-950 text-xs text-zinc-200">
                    <tr>
                      <th className="text-left px-4 py-3">Data / Hora</th>
                      <th className="text-left px-4 py-3">Corrida</th>
                      <th className="text-left px-4 py-3">Evento</th>
                      <th className="text-left px-4 py-3">Detalhes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {history.map((h) => (
                      <tr key={h.id}>
                        <td className="px-4 py-3 text-xs text-zinc-500 whitespace-nowrap">
                          {formatDateTime(h.created_at)}
                        </td>
                        <td className="px-4 py-3 font-mono font-bold text-purple-800 dark:text-purple-300 whitespace-nowrap">
                          {h.order_code}
                        </td>
                        <td className="px-4 py-3 text-xs font-semibold">
                          <span
                            className={`px-2 py-0.5 rounded ${
                              h.event_type === 'deleted' || h.event_type === 'cancelled'
                                ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                : h.event_type === 'delivered' || h.event_type === 'rated'
                                ? 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200'
                                : 'bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200'
                            }`}
                          >
                            {h.event_type === 'deleted'
                              ? 'Excluída'
                              : h.event_type === 'delivered'
                              ? 'Finalizada'
                              : h.event_type === 'rated'
                              ? 'Avaliada'
                              : h.event_type === 'arrived'
                              ? 'Motoboy chegou'
                              : h.event_type === 'cancelled'
                              ? 'Cancelada'
                              : h.event_type === 'accepted'
                              ? 'Aceita'
                              : h.event_type === 'collected'
                              ? 'Coletado'
                              : h.event_type === 'in_transit'
                              ? 'Em rota de entrega'
                              : h.event_type === 'return_marked'
                              ? 'Com Retorno'
                              : h.event_type === 'scheduled'
                              ? 'Agendada'
                              : h.event_type === 'paid'
                              ? 'Paga'
                              : h.event_type === 'updated'
                              ? 'Atualizada'
                              : 'Criada'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-zinc-700 dark:text-zinc-300">
                          {h.details}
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

      {/* TAB 5: MY PROFILE */}
      {tab === 'profile' && (
        <form
          onSubmit={handleSaveProfile}
          className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 sm:p-7 space-y-5 shadow-sm max-w-2xl"
        >
          <div className="border-b border-zinc-200 dark:border-zinc-800 pb-4 flex items-center justify-between">
            <div>
              <h2 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                Meus Dados Cadastrais
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                Mantenha seu telefone, endereço padrão e foto atualizados para agilizar suas corridas.
              </p>
            </div>
            {profPhotoData && (
              <img
                src={profPhotoData}
                alt="Foto de perfil"
                loading="lazy"
                decoding="async"
                className="w-14 h-14 rounded-full object-cover border-2 border-orange-500"
              />
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Nome / Empresa
              </label>
              <input
                type="text"
                required
                value={profName}
                onChange={(e) => setProfName(e.target.value)}
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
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
                placeholder="(41) 99999-0000"
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Endereço Padrão
              </label>
              <input
                type="text"
                value={profAddress}
                onChange={(e) => setProfAddress(e.target.value)}
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Bairro
              </label>
              <input
                type="text"
                value={profNeighborhood}
                onChange={(e) => setProfNeighborhood(e.target.value)}
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Cidade
              </label>
              <input
                type="text"
                value={profCity}
                onChange={(e) => setProfCity(e.target.value)}
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
          </div>

          <div>
            <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800">
              <Upload className="w-4 h-4 text-orange-600" />
              {profPhotoData ? 'Trocar foto de perfil' : 'Enviar foto de perfil'}
              <input type="file" accept="image/*" onChange={handleProfilePhotoChange} className="hidden" />
            </label>
          </div>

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

          {(onOpenPermissions || onOpenAudioCenter) && (
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold text-purple-900 dark:text-purple-200">
                  Notificações, Volume e Áudio em 2º Plano
                </div>
                <p className="text-[11px] text-zinc-500">
                  Gerencie volume, tipo de alerta, áudio contínuo e notificações quando o motoboy aceitar sua corrida.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {onOpenAudioCenter && (
                  <button
                    type="button"
                    onClick={onOpenAudioCenter}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold"
                  >
                    Central de Áudio
                  </button>
                )}
                {onOpenPermissions && (
                  <button
                    type="button"
                    onClick={onOpenPermissions}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    Permissões de Notificação
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={savingProfile}
              className="px-6 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold disabled:opacity-50"
            >
              {savingProfile ? 'Salvando...' : 'Salvar Alterações'}
            </button>
          </div>
        </form>
      )}

      {/* TAB: CHAT */}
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

      {/* Address confirmation modal before dispatching ride */}
      {confirmAddressModal && pickup && delivery && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between shrink-0">
              <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300 flex items-center gap-2">
                <MapPin className="w-5 h-5 text-orange-600" />
                Confirma este local?
              </h3>
              <button type="button" onClick={() => setConfirmAddressModal(false)}>
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto space-y-3 text-sm">
              <div className="rounded-xl border border-orange-200 dark:border-orange-900 bg-orange-50/70 dark:bg-orange-950/30 p-3">
                <div className="text-[11px] font-bold text-orange-800 dark:text-orange-300 uppercase">
                  1. Endereço de Coleta
                </div>
                <div className="font-semibold text-zinc-900 dark:text-zinc-100 mt-0.5">
                  {pickup.address}
                </div>
                <div className="text-xs text-zinc-600 dark:text-zinc-400">
                  {pickup.neighborhood} — {pickup.city}
                  {pickup.cep ? ` · CEP ${pickup.cep}` : ''}
                </div>
              </div>

              <div className="rounded-xl border border-purple-200 dark:border-purple-900 bg-purple-50/70 dark:bg-purple-950/30 p-3">
                <div className="text-[11px] font-bold text-purple-800 dark:text-purple-300 uppercase">
                  2. Endereço de Entrega
                </div>
                <div className="font-semibold text-zinc-900 dark:text-zinc-100 mt-0.5">
                  {delivery.address}
                </div>
                <div className="text-xs text-zinc-600 dark:text-zinc-400">
                  {delivery.neighborhood} — {delivery.city}
                  {delivery.cep ? ` · CEP ${delivery.cep}` : ''}
                </div>
              </div>

              {quote && (
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3 flex items-center justify-between text-xs">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                    Valor total estimado{hasReturn ? ' (c/ Retorno)' : ''}{isFull ? ' (FULL)' : ''}
                  </span>
                  <span className="font-display text-lg font-bold text-orange-600 dark:text-orange-400 tabular-nums">
                    {formatCurrency(quote.totalAmount)}
                  </span>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmAddressModal(false)}
                className="px-4 py-2 text-xs sm:text-sm font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Não, ajustar
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitOrderRequest(false)}
                className="px-4 py-2 text-xs sm:text-sm font-bold rounded-lg bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-50"
              >
                {submitting ? 'Enviando...' : 'Sim, confirmar e enviar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Duplicate order warning modal */}
      {confirmDuplicateModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-amber-700 dark:text-amber-400 shrink-0">
              Possível corrida duplicada
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-300 overflow-y-auto">
              {confirmDuplicateModal.message}
            </p>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDuplicateModal(null)}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => submitOrderRequest(true)}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-50"
              >
                {submitting ? 'Enviando...' : 'Criar mesmo assim'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel confirmation modal (clear rules by status) */}
      {confirmCancelOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400 shrink-0">
              Tem certeza que deseja cancelar? — {confirmCancelOrder.order_code}
            </h3>
            <div className="flex-1 min-h-0 overflow-y-auto space-y-3">
              {confirmCancelOrder.status === 'waiting' ? (
                <p className="text-sm text-zinc-700 dark:text-zinc-300">
                  Nenhum motoboy aceitou esta corrida ainda. O cancelamento será gratuito (<strong>R$ 0,00</strong>).
                </p>
              ) : (
                <>
                  <p className="text-sm text-zinc-600 dark:text-zinc-300">
                    O motoboy <strong>{confirmCancelOrder.courier_name}</strong> já aceitou esta corrida. Ao cancelar agora, será cobrada a taxa mínima do bairro (ou {formatCurrency(settings.default_cancel_fee)} se fora da tabela).
                  </p>
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      Motivo do cancelamento *
                    </label>
                    <textarea
                      rows={3}
                      required
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      placeholder="Informe o motivo do cancelamento..."
                      className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-red-500"
                    />
                  </div>
                </>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmCancelOrder(null)}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Não
              </button>
              <button
                type="button"
                disabled={
                  confirmCancelOrder.status !== 'waiting' && !cancelReason.trim()
                }
                onClick={() => executeCancelOrder(confirmCancelOrder)}
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
              >
                Sim, cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual PIX Modal with Nota Fiscal choice */}
      {pixOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-lg w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden p-4 sm:p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between shrink-0">
              <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
                Pagamento PIX — {pixOrder.order_code}
              </h3>
              <button type="button" onClick={() => setPixOrder(null)}>
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-5">

            {/* Step 1: Nota Fiscal Question */}
            <div className="space-y-2.5">
              <div className="text-sm font-semibold text-zinc-800 dark:text-zinc-100">
                Você precisa de Nota Fiscal para este pagamento?
              </div>
              <div
                className={`grid grid-cols-1 ${
                  settings.pix_key_3?.trim() ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                } gap-2.5`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setNeedsInvoice(true);
                    setSelectedPixSlot(1);
                  }}
                  className={`p-3 rounded-xl border text-left text-xs font-semibold transition-colors ${
                    needsInvoice === true && selectedPixSlot !== 3
                      ? 'border-orange-600 bg-orange-50 dark:bg-orange-950/50 text-orange-900 dark:text-orange-200'
                      : 'border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                  }`}
                >
                  SIM, preciso de Nota Fiscal
                  <div className="font-normal text-zinc-500 mt-0.5">Chave PIX CNPJ</div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNeedsInvoice(false);
                    setSelectedPixSlot(2);
                  }}
                  className={`p-3 rounded-xl border text-left text-xs font-semibold transition-colors ${
                    needsInvoice === false && selectedPixSlot !== 3
                      ? 'border-orange-600 bg-orange-50 dark:bg-orange-950/50 text-orange-900 dark:text-orange-200'
                      : 'border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                  }`}
                >
                  NÃO preciso de Nota Fiscal
                  <div className="font-normal text-zinc-500 mt-0.5">Chave PIX Telefone</div>
                </button>
                {settings.pix_key_3?.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setNeedsInvoice(false);
                      setSelectedPixSlot(3);
                    }}
                    className={`p-3 rounded-xl border text-left text-xs font-semibold transition-colors ${
                      selectedPixSlot === 3
                        ? 'border-orange-600 bg-orange-50 dark:bg-orange-950/50 text-orange-900 dark:text-orange-200'
                        : 'border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                    }`}
                  >
                    Outra Chave PIX
                    <div className="font-normal text-zinc-500 mt-0.5">
                      {settings.pix_key_3_label?.trim() || 'Chave PIX 3'}
                    </div>
                  </button>
                )}
              </div>
            </div>

            {/* Step 2: PIX Details + QR Code */}
            {needsInvoice !== null && (
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4 space-y-4">
                <div className="flex flex-col sm:flex-row items-center gap-4">
                  {pixQrUrl && (
                    <img
                      src={pixQrUrl}
                      alt="QR Code PIX"
                      className="w-40 h-40 rounded-lg border border-zinc-200 bg-white p-1.5 shrink-0"
                    />
                  )}
                  <div className="space-y-1.5 text-sm flex-1 min-w-0">
                    <div className="text-xs text-zinc-500">Favorecido</div>
                    <div className="font-bold text-zinc-900 dark:text-white">
                      {settings.company_name}
                    </div>
                    <div className="text-xs text-zinc-500 pt-1">
                      {selectedPixSlot === 3 && settings.pix_key_3?.trim()
                        ? settings.pix_key_3_label?.trim() || 'Chave PIX 3'
                        : needsInvoice
                        ? 'Chave PIX CNPJ'
                        : 'Chave PIX Telefone'}
                    </div>
                    <div className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 break-all">
                      {selectedPixSlot === 3 && settings.pix_key_3?.trim()
                        ? settings.pix_key_3.trim()
                        : needsInvoice
                        ? settings.pix_key_1
                        : settings.pix_key_2}
                    </div>
                    <div className="text-xs text-zinc-500 pt-1">Valor</div>
                    <div className="font-display text-xl font-bold text-orange-600 dark:text-orange-400 tabular-nums">
                      {formatCurrency(pixOrder.total_amount)}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(pixPayload);
                      setCopiedPix(true);
                      setTimeout(() => setCopiedPix(false), 2500);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-zinc-950 text-white text-xs font-semibold hover:bg-zinc-800"
                  >
                    {copiedPix ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    {copiedPix ? 'Código Pix copiado' : 'Copiar Código Pix'}
                  </button>

                  {!showProofForm && (
                    <button
                      type="button"
                      onClick={() => setShowProofForm(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold"
                    >
                      <Check className="w-4 h-4" />
                      Já paguei — Enviar comprovante
                    </button>
                  )}
                </div>

                {showProofForm && (
                  <form onSubmit={handleSubmitPixProof} className="space-y-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                    <div>
                      <label className="block text-xs font-medium mb-1">
                        Cole o texto ou ID do comprovante
                      </label>
                      <textarea
                        rows={2}
                        value={proofText}
                        onChange={(e) => setProofText(e.target.value)}
                        placeholder="Ex: E123456782026... ou observação do pagamento"
                        className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                      />
                    </div>
                    <div>
                      <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-blue-300 dark:border-blue-700 text-blue-700 dark:text-blue-300 text-xs font-medium cursor-pointer hover:bg-blue-50 dark:hover:bg-blue-950/40">
                        <Upload className="w-4 h-4" />
                        {proofImage ? 'Foto anexada (trocar)' : 'Anexar foto do comprovante'}
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleProofFileChange}
                          className="hidden"
                        />
                      </label>
                      {proofImage && (
                        <img
                          src={proofImage}
                          alt="Comprovante PIX"
                          className="mt-2 h-24 rounded-lg border border-zinc-200 object-cover"
                        />
                      )}
                    </div>
                    <button
                      type="submit"
                      disabled={submittingPix || (!proofText.trim() && !proofImage)}
                      className="w-full py-2.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold disabled:opacity-50"
                    >
                      {submittingPix ? 'Enviando...' : 'Enviar para confirmação da Central'}
                    </button>
                  </form>
                )}
              </div>
            )}
            </div>
            <div className="flex justify-end pt-2 border-t border-zinc-200 dark:border-zinc-800 shrink-0">
              <button
                type="button"
                onClick={() => setPixOrder(null)}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Save Favorite Address Modal */}
      {savingFavTarget && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4">
          <form
            onSubmit={handleSaveFavoriteAddress}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                Salvar Endereço Favorito ({savingFavTarget === 'pickup' ? 'Coleta' : 'Entrega'})
              </h3>
              <button type="button" onClick={() => setSavingFavTarget(null)}>
                <X className="w-4 h-4 text-zinc-400" />
              </button>
            </div>
            <div className="text-xs text-zinc-600 dark:text-zinc-300 bg-zinc-50 dark:bg-zinc-950 rounded-lg p-2.5 border border-zinc-200 dark:border-zinc-800">
              {(savingFavTarget === 'pickup' ? pickup : delivery)?.address}
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Nome do favorito</label>
              <input
                type="text"
                required
                value={favLabel}
                onChange={(e) => setFavLabel(e.target.value)}
                placeholder="Ex: Casa, Trabalho, Depósito..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {['Casa', 'Trabalho', 'Depósito', 'Loja'].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setFavLabel(preset)}
                  className="px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-xs font-semibold hover:bg-orange-100"
                >
                  {preset}
                </button>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSavingFavTarget(null)}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingFav}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-orange-600 hover:bg-orange-700 text-white disabled:opacity-50"
              >
                {savingFav ? 'Salvando...' : 'Salvar Favorito'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Emergency Modal */}
      {showEmergencyModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-3 sm:p-4">
          <form
            onSubmit={handleSendEmergencyAlert}
            className="bg-white dark:bg-zinc-900 border-2 border-red-600 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400 flex items-center gap-2">
                <AlertTriangle className="w-5 h-5" />
                Alerta de Emergência
              </h3>
              <button type="button" onClick={() => setShowEmergencyModal(false)}>
                <X className="w-5 h-5 text-zinc-400" />
              </button>
            </div>
            <p className="text-xs sm:text-sm text-zinc-700 dark:text-zinc-300">
              Ao confirmar, a Central receberá um <strong>alerta sonoro imediato</strong> com seus dados e sua localização GPS atual.
            </p>
            <div>
              <label className="block text-xs font-semibold mb-1">
                O que está acontecendo? (opcional)
              </label>
              <textarea
                rows={2}
                value={emergencyNote}
                onChange={(e) => setEmergencyNote(e.target.value)}
                placeholder="Ex: Preciso de contato urgente da Central sobre esta entrega..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowEmergencyModal(false)}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={sendingEmergency}
                className="px-4 py-2 text-sm font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
              >
                {sendingEmergency ? 'Enviando...' : '🚨 Enviar Alerta Agora'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
