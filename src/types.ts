export type UserRole = 'admin' | 'client' | 'courier';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type PaymentMethod =
  | 'a_vista'
  | 'dinheiro'
  | 'pix'
  | 'bloco_semanal'
  | 'bloco_quinzenal'
  | 'bloco_mensal';

export type OrderStatus =
  | 'waiting'
  | 'accepted'
  | 'collected'
  | 'in_transit'
  | 'delivered'
  | 'cancelled';

export type PixPaymentStatus =
  | 'none'
  | 'awaiting_confirmation'
  | 'paid'
  | 'rejected';

export interface AppSettings {
  id: number;
  company_name: string;
  company_phone: string;
  pix_key_1: string;
  pix_key_1_label: string;
  pix_key_2: string;
  pix_key_2_label: string;
  pix_key_3?: string;
  pix_key_3_label?: string;
  full_extra_percent: number;
  default_cancel_fee: number;
  fixed_return_fee: number;
  out_of_table_km_rate: number;
  ringtone_id?: string;
  custom_ringtone_name?: string | null;
  custom_ringtone_updated_at?: string | null;
}

export interface ZoneRate {
  id: number;
  zone_id: number;
  neighborhood: string;
  city: string;
  outbound_price: number;
  return_price: number;
}

export interface Zone {
  id: number;
  name: string;
  description: string;
  created_at: string;
  rates: ZoneRate[];
}

export interface UserProfile {
  id: number;
  registration_number: string;
  email: string;
  role: UserRole;
  approval_status: ApprovalStatus;
  rejected_at: string | null;
  full_name: string;
  phone: string;
  address: string;
  neighborhood: string;
  city: string;
  cpf: string;
  cnpj: string;
  rg?: string;
  payment_method: PaymentMethod;
  payment_due_date?: string | null;
  assigned_zone_id: number | null;
  assigned_pix_slot: 1 | 2 | 3;
  plate: string;
  vehicle_model: string;
  photo_data?: string;
  pix_key?: string;
  restrict_to_assigned_zone?: number;
  rating_avg?: number | null;
  rating_count?: number;
  is_online: number;
  online_status_changed_at: string | null;
  lat: number | null;
  lng: number | null;
  location_updated_at?: string | null;
  battery_level?: number | null;
  battery_updated_at?: string | null;
  is_blocked?: number;
  blocked_at?: string | null;
  block_reason?: string | null;
  internal_notes?: string;
  overdue_balance?: number;
  overdue_days?: number;
  oldest_unpaid_at?: string | null;
  is_overdue?: boolean;
  is_deleted?: number;
  deleted_at?: string | null;
  courier_percent?: number;
  admin_percent?: number;
  preferred_courier_id?: number | null;
  blocked_courier_ids?: number[];
  created_at: string;
}

export interface FavoriteAddress {
  id: number;
  user_id: number;
  label: string;
  address: string;
  neighborhood: string;
  city: string;
  cep: string;
  lat: number | null;
  lng: number | null;
  created_at: string;
}

export interface RejectionReasonEntry {
  courier_id: number;
  courier_name: string;
  reason: string;
  created_at: string;
}

export interface OrderCourierNotifiedEntry {
  courier_id: number;
  courier_name: string;
  notified_at: string;
}

export interface OrderCourierViewedEntry {
  courier_id: number;
  courier_name: string;
  viewed_at: string;
}

export interface OrderExtraStop {
  id: string;
  type: 'pickup' | 'delivery';
  address: string;
  neighborhood: string;
  city: string;
  note?: string;
  completed_at?: string | null;
}

export interface ZoneSummary {
  id: number;
  name: string;
  description: string;
}

export interface Order {
  id: number;
  order_code: string;
  client_id: number | null;
  client_name: string;
  client_reg_number: string;
  zone_name?: string;
  is_manual: number;

  pickup_address: string;
  pickup_neighborhood: string;
  pickup_city: string;
  pickup_cep: string;
  pickup_lat: number | null;
  pickup_lng: number | null;

  delivery_address: string;
  delivery_neighborhood: string;
  delivery_city: string;
  delivery_cep: string;
  delivery_lat: number | null;
  delivery_lng: number | null;

  has_return: number;
  is_full: number;
  full_extra_percent: number;
  notes: string;
  courier_instructions?: string;
  created_by_name?: string;

  base_amount: number;
  return_amount: number;
  full_amount: number;
  total_amount: number;
  courier_amount: number;
  admin_amount: number;
  courier_percent?: number;
  admin_percent?: number;
  cancel_fee: number;
  cancel_reason?: string | null;

  payment_method: PaymentMethod;
  status: OrderStatus;

  courier_id: number | null;
  courier_name: string | null;
  courier_plate?: string | null;
  courier_phone?: string | null;
  courier_lat?: number | null;
  courier_lng?: number | null;
  courier_location_updated_at?: string | null;
  courier_photo_data?: string | null;
  courier_rating_avg?: number | null;
  client_phone?: string | null;
  online_couriers_viewing_count?: number;
  assignment_type: 'self' | 'manual' | 'auto' | 'open' | null;
  assigned_at: string | null;
  accepted_at: string | null;
  arrived_at?: string | null;
  collected_at?: string | null;
  started_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;

  is_deleted?: number;
  deleted_at?: string | null;

  is_scheduled?: number;
  scheduled_for?: string | null;
  schedule_notified_60?: number;
  schedule_notified_40?: number;
  schedule_notified_20?: number;
  schedule_opened?: number;
  wait_3m_notified?: number;

  rejected_by_couriers: number[];
  rejection_reasons?: RejectionReasonEntry[];
  excluded_courier_ids?: number[];
  notified_couriers?: OrderCourierNotifiedEntry[];
  viewed_by_couriers?: OrderCourierViewedEntry[];

  receiver_name: string | null;
  delivery_photo_data: string | null;
  delivery_signature_data?: string | null;
  extra_stops?: OrderExtraStop[];
  tracking_token?: string | null;
  courier_rating?: number | null;
  courier_rating_comment?: string;
  tip_amount?: number;
  rated_at?: string | null;

  pix_needs_invoice: number | null;
  pix_key_used: string | null;
  pix_proof_text: string | null;
  pix_proof_image: string | null;
  pix_payment_status: PixPaymentStatus;
  pix_paid_at: string | null;
  is_paid?: number;
  paid_at?: string | null;

  last_alert_at: string | null;
  created_at: string;
  updated_at: string;
}

export type HistoryEventType =
  | 'created'
  | 'scheduled'
  | 'scheduled_alert'
  | 'assigned'
  | 'accepted'
  | 'arrived'
  | 'collected'
  | 'in_transit'
  | 'rejected'
  | 'cancelled'
  | 'deleted'
  | 'restored'
  | 'return_marked'
  | 'return_unmarked'
  | 'delivered'
  | 'rated'
  | 'paid'
  | 'updated'
  | 'blocked'
  | 'unblocked'
  | 'security_alert';

export type ChatChannel = 'client_courier' | 'client_central' | 'courier_central';

export interface ChatMessage {
  id: number;
  channel: ChatChannel;
  order_id: number | null;
  client_id: number | null;
  courier_id: number | null;
  sender_id: number;
  sender_name: string;
  sender_role: UserRole;
  message: string;
  read_by_client: number;
  read_by_courier: number;
  read_by_admin: number;
  created_at: string;
}

export interface ChatThread {
  thread_key: string;
  channel: ChatChannel;
  title: string;
  subtitle: string;
  order_id: number | null;
  order_code: string | null;
  order_status: OrderStatus | null;
  client_id: number | null;
  courier_id: number | null;
  can_send: boolean;
  unread_count: number;
  last_message: string | null;
  last_message_at: string | null;
}

export interface SecurityAlert {
  id: number;
  alert_type: string;
  who_label: string;
  attempt_type: 'login' | 'register' | 'emergency' | 'courier_help' | string;
  message: string;
  is_acknowledged: number;
  created_at: string;
}

export interface OrderHistoryEvent {
  id: number;
  order_id: number | null;
  order_code: string;
  event_type: HistoryEventType;
  actor_id: number | null;
  actor_name: string;
  actor_role: string;
  details: string;
  created_at: string;
  client_name?: string | null;
  client_reg_number?: string | null;
  pickup_address?: string | null;
  pickup_neighborhood?: string | null;
  pickup_city?: string | null;
  delivery_address?: string | null;
  delivery_neighborhood?: string | null;
  delivery_city?: string | null;
  receiver_name?: string | null;
  total_amount?: number | null;
  cancel_fee?: number | null;
  order_status?: OrderStatus | string | null;
  has_delivery_photo?: boolean | null;
}

export interface ClientPayment {
  id: number;
  client_id: number;
  amount: number;
  method: string;
  note: string;
  recorded_by: number | null;
  created_at: string;
}

export interface CourierPayout {
  id: string;
  courier_id: number;
  courier_name: string;
  courier_reg_number: string;
  period_start: string;
  period_end: string;
  rides_count: number;
  gross_amount: number;
  commission_amount: number;
  tips_amount: number;
  deductions_amount: number;
  net_amount: number;
  method: string;
  note: string;
  paid_at: string;
  recorded_by_name: string;
}

export interface NoticeReadEntry {
  user_id: number;
  full_name: string;
  registration_number: string;
  role: UserRole;
  read_at: string;
}

export interface Notice {
  id: number;
  title: string;
  message: string;
  target_type: 'all' | 'all_clients' | 'all_couriers' | 'client' | 'courier';
  target_user_id: number | null;
  sender_id: number | null;
  created_at: string;
  is_read?: boolean;
  reads?: NoticeReadEntry[];
}

export interface GeocodeSuggestion {
  id: string;
  street: string;
  number: string;
  neighborhood: string;
  city: string;
  cep: string;
  lat: number;
  lng: number;
  display_label: string;
  detection_source?:
    | 'saved_override'
    | 'official_street_number'
    | 'viacep'
    | 'center_tiebreak'
    | 'osm'
    | 'arcgis'
    | 'catalog';
  coord_precision?: 'exact' | 'street' | 'approximate';
  is_ambiguous?: boolean;
  ambiguous_neighborhoods?: string[];
  distance_to_center_km?: number;
}

export interface RouteStop {
  orderId: number;
  orderCode: string;
  type: 'pickup' | 'delivery';
  address: string;
  neighborhood: string;
  city: string;
  lat: number;
  lng: number;
  coordsVerified?: boolean;
  isFull: boolean;
  clientName: string;
  stopKey?: string;
  isReturn?: boolean;
  legDurationSec?: number;
  legDistanceKm?: number;
  cumulativeDurationSec?: number;
}

export interface OptimizedRouteResult {
  stops: RouteStop[];
  totalKm: number;
  totalDurationSec: number;
  source: 'osrm' | 'haversine';
  polyline?: [number, number][];
}

export type WhatsAppNotifyStage =
  | 'created'
  | 'accepted'
  | 'arrived'
  | 'collected'
  | 'in_transit'
  | 'delivered'
  | 'cancelled';

export interface WhatsAppAutoConfig {
  enabled: boolean;
  webhook_url: string;
  webhook_token: string;
  notify_stages: Record<WhatsAppNotifyStage, boolean>;
}

export interface WhatsAppOutboxItem {
  id: string;
  order_id: number;
  order_code: string;
  stage: WhatsAppNotifyStage;
  client_name: string;
  phone: string;
  message: string;
  tracking_url: string;
  wa_url: string;
  sent_via_webhook: boolean;
  webhook_error?: string;
  created_at: string;
}

export interface CourierWhatsAppConfig {
  enabled: boolean;
  sender_phone: string;
  send_text: boolean;
  send_audio: boolean;
}

export interface CourierWhatsAppStatus {
  connectionState: 'disconnected' | 'connecting' | 'qr_ready' | 'pairing_ready' | 'connected';
  connectedPhone: string | null;
  connectedName: string | null;
  qrDataUrl: string | null;
  pairingCode: string | null;
  lastError: string | null;
  lastConnectedAt: string | null;
  senderPhone: string;
  hasSavedSession: boolean;
}

export interface CourierWhatsAppDispatchLog {
  id: string;
  order_id: number;
  order_code: string;
  courier_id: number;
  courier_name: string;
  phone: string;
  text_sent: boolean;
  audio_sent: boolean;
  status: 'sent' | 'partial' | 'failed' | 'skipped';
  error?: string;
  reason?: string;
  created_at: string;
}

export interface DailyReportCourierRow {
  courier_id: number | null;
  courier_name: string;
  deliveries: number;
  gross_amount: number;
  commission_amount: number;
  tips_amount: number;
  cash_collected: number;
  net_settlement: number;
}

export interface DailyReportClientRow {
  client_id: number | null;
  client_name: string;
  rides_count: number;
  total_amount: number;
}

export interface DailyReportSummary {
  date: string;
  generated_at: string;
  counts: {
    created: number;
    delivered: number;
    in_progress: number;
    waiting: number;
    cancelled: number;
    overdue: number;
  };
  financials: {
    gross_revenue: number;
    cancel_fees: number;
    central_commission: number;
    courier_payouts: number;
    tips_total: number;
    cash_collected_by_couriers: number;
    pix_total: number;
    cash_total: number;
    a_vista_total: number;
    bloco_total: number;
  };
  couriers: DailyReportCourierRow[];
  clients: DailyReportClientRow[];
}

