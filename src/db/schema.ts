import { relations } from 'drizzle-orm';
import {
  bigint,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  serial,
  text,
} from 'drizzle-orm/pg-core';

export const settings = pgTable('settings', {
  id: integer('id').primaryKey(),
  company_name: text('company_name').notNull().default('Motoboy'),
  company_phone: text('company_phone').notNull().default('(41) 99999-0000'),
  pix_key_1: text('pix_key_1').notNull().default('12.345.678/0001-99'),
  pix_key_1_label: text('pix_key_1_label').notNull().default('Chave PIX 1 (CNPJ — Com Nota Fiscal)'),
  pix_key_2: text('pix_key_2').notNull().default('41999990000'),
  pix_key_2_label: text('pix_key_2_label').notNull().default('Chave PIX 2 (Telefone — Sem Nota Fiscal)'),
  pix_key_3: text('pix_key_3').notNull().default(''),
  pix_key_3_label: text('pix_key_3_label').notNull().default('Chave PIX 3'),
  full_extra_percent: doublePrecision('full_extra_percent').notNull().default(30),
  default_cancel_fee: doublePrecision('default_cancel_fee').notNull().default(16),
  fixed_return_fee: doublePrecision('fixed_return_fee').notNull().default(7.0),
  out_of_table_km_rate: doublePrecision('out_of_table_km_rate').notNull().default(2.25),
  ringtone_id: text('ringtone_id').notNull().default('sirene_express'),
});

export const zones = pgTable('zones', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  created_at: text('created_at').notNull().default(''),
});

export const zoneRates = pgTable('zone_rates', {
  id: serial('id').primaryKey(),
  zone_id: integer('zone_id')
    .notNull()
    .references(() => zones.id, { onDelete: 'cascade' }),
  neighborhood: text('neighborhood').notNull(),
  city: text('city').notNull(),
  outbound_price: doublePrecision('outbound_price').notNull().default(0),
  return_price: doublePrecision('return_price').notNull().default(0),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  firebase_uid: text('firebase_uid').unique(),
  registration_number: text('registration_number').notNull().unique(),
  email: text('email').notNull(),
  password_hash: text('password_hash').notNull(),
  role: text('role').notNull(),
  approval_status: text('approval_status').notNull().default('pending'),
  rejected_at: text('rejected_at'),
  full_name: text('full_name').notNull(),
  phone: text('phone').notNull().default(''),
  address: text('address').notNull().default(''),
  neighborhood: text('neighborhood').notNull().default(''),
  city: text('city').notNull().default('Curitiba'),
  cpf: text('cpf').notNull().default(''),
  cnpj: text('cnpj').notNull().default(''),
  rg: text('rg').notNull().default(''),
  payment_method: text('payment_method').notNull().default('dinheiro'),
  payment_due_date: text('payment_due_date'),
  assigned_zone_id: integer('assigned_zone_id').references(() => zones.id, { onDelete: 'set null' }),
  assigned_pix_slot: integer('assigned_pix_slot').notNull().default(1),
  plate: text('plate').notNull().default(''),
  vehicle_model: text('vehicle_model').notNull().default(''),
  photo_data: text('photo_data').notNull().default(''),
  pix_key: text('pix_key').notNull().default(''),
  restrict_to_assigned_zone: integer('restrict_to_assigned_zone').notNull().default(0),
  is_online: integer('is_online').notNull().default(0),
  online_status_changed_at: text('online_status_changed_at'),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  location_updated_at: text('location_updated_at'),
  battery_level: integer('battery_level'),
  battery_updated_at: text('battery_updated_at'),
  is_blocked: integer('is_blocked').notNull().default(0),
  blocked_at: text('blocked_at'),
  block_reason: text('block_reason'),
  internal_notes: text('internal_notes').notNull().default(''),
  courier_percent: doublePrecision('courier_percent').notNull().default(75),
  admin_percent: doublePrecision('admin_percent').notNull().default(25),
  is_deleted: integer('is_deleted').notNull().default(0),
  deleted_at: text('deleted_at'),
  created_at: text('created_at').notNull().default(''),
});

export const orders = pgTable('orders', {
  id: serial('id').primaryKey(),
  order_code: text('order_code').notNull().unique(),
  client_id: integer('client_id').references(() => users.id, { onDelete: 'set null' }),
  client_name: text('client_name').notNull(),
  client_reg_number: text('client_reg_number').notNull().default(''),
  is_manual: integer('is_manual').notNull().default(0),

  pickup_address: text('pickup_address').notNull(),
  pickup_neighborhood: text('pickup_neighborhood').notNull().default(''),
  pickup_city: text('pickup_city').notNull().default('Curitiba'),
  pickup_cep: text('pickup_cep').notNull().default(''),
  pickup_lat: doublePrecision('pickup_lat'),
  pickup_lng: doublePrecision('pickup_lng'),

  delivery_address: text('delivery_address').notNull(),
  delivery_neighborhood: text('delivery_neighborhood').notNull().default(''),
  delivery_city: text('delivery_city').notNull().default('Curitiba'),
  delivery_cep: text('delivery_cep').notNull().default(''),
  delivery_lat: doublePrecision('delivery_lat'),
  delivery_lng: doublePrecision('delivery_lng'),

  has_return: integer('has_return').notNull().default(0),
  is_full: integer('is_full').notNull().default(0),
  full_extra_percent: doublePrecision('full_extra_percent').notNull().default(0),
  notes: text('notes').notNull().default(''),
  courier_instructions: text('courier_instructions').notNull().default(''),
  created_by_name: text('created_by_name').notNull().default(''),

  base_amount: doublePrecision('base_amount').notNull().default(0),
  return_amount: doublePrecision('return_amount').notNull().default(0),
  full_amount: doublePrecision('full_amount').notNull().default(0),
  total_amount: doublePrecision('total_amount').notNull().default(0),
  courier_amount: doublePrecision('courier_amount').notNull().default(0),
  admin_amount: doublePrecision('admin_amount').notNull().default(0),
  courier_percent: doublePrecision('courier_percent').notNull().default(75),
  admin_percent: doublePrecision('admin_percent').notNull().default(25),
  cancel_fee: doublePrecision('cancel_fee').notNull().default(0),
  cancel_reason: text('cancel_reason'),

  payment_method: text('payment_method').notNull().default('dinheiro'),
  status: text('status').notNull().default('waiting'),

  courier_id: integer('courier_id').references(() => users.id, { onDelete: 'set null' }),
  courier_name: text('courier_name'),
  assignment_type: text('assignment_type'),
  assigned_at: text('assigned_at'),
  accepted_at: text('accepted_at'),
  arrived_at: text('arrived_at'),
  collected_at: text('collected_at'),
  started_at: text('started_at'),
  delivered_at: text('delivered_at'),
  cancelled_at: text('cancelled_at'),

  is_deleted: integer('is_deleted').notNull().default(0),
  deleted_at: text('deleted_at'),

  is_scheduled: integer('is_scheduled').notNull().default(0),
  scheduled_for: text('scheduled_for'),
  schedule_notified_60: integer('schedule_notified_60').notNull().default(0),
  schedule_notified_40: integer('schedule_notified_40').notNull().default(0),
  schedule_notified_20: integer('schedule_notified_20').notNull().default(0),
  schedule_opened: integer('schedule_opened').notNull().default(1),
  wait_3m_notified: integer('wait_3m_notified').notNull().default(0),

  rejected_by_couriers: text('rejected_by_couriers').notNull().default('[]'),
  rejection_reasons: text('rejection_reasons').notNull().default('[]'),

  receiver_name: text('receiver_name'),
  delivery_photo_data: text('delivery_photo_data'),
  courier_rating: integer('courier_rating'),
  courier_rating_comment: text('courier_rating_comment').notNull().default(''),
  tip_amount: doublePrecision('tip_amount').notNull().default(0),
  rated_at: text('rated_at'),

  pix_needs_invoice: integer('pix_needs_invoice'),
  pix_key_used: text('pix_key_used'),
  pix_proof_text: text('pix_proof_text'),
  pix_proof_image: text('pix_proof_image'),
  pix_payment_status: text('pix_payment_status').notNull().default('none'),
  pix_paid_at: text('pix_paid_at'),
  is_paid: integer('is_paid').notNull().default(0),
  paid_at: text('paid_at'),

  last_alert_at: text('last_alert_at'),
  zone_name: text('zone_name').notNull().default(''),
  created_at: text('created_at').notNull().default(''),
  updated_at: text('updated_at').notNull().default(''),
});

export const favoriteAddresses = pgTable(
  'favorite_addresses',
  {
    id: serial('id').primaryKey(),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    address: text('address').notNull(),
    neighborhood: text('neighborhood').notNull().default(''),
    city: text('city').notNull().default('Curitiba'),
    cep: text('cep').notNull().default(''),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    created_at: text('created_at').notNull().default(''),
  },
  (table) => [index('idx_favorite_addresses_user').on(table.user_id)]
);

export const addressNeighborhoodOverrides = pgTable(
  'address_neighborhood_overrides',
  {
    id: serial('id').primaryKey(),
    street_key: text('street_key').notNull(),
    street_display: text('street_display').notNull(),
    street_number: text('street_number').notNull().default(''),
    neighborhood: text('neighborhood').notNull(),
    city: text('city').notNull().default('Curitiba'),
    cep: text('cep').notNull().default(''),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    updated_by_user_id: integer('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    updated_at: text('updated_at').notNull().default(''),
  },
  (table) => [
    index('idx_addr_override_lookup').on(table.street_key, table.street_number, table.city),
  ]
);

export const orderHistory = pgTable('order_history', {
  id: serial('id').primaryKey(),
  order_id: integer('order_id').references(() => orders.id, { onDelete: 'set null' }),
  order_code: text('order_code').notNull(),
  event_type: text('event_type').notNull(),
  actor_id: integer('actor_id'),
  actor_name: text('actor_name').notNull().default(''),
  actor_role: text('actor_role').notNull().default(''),
  details: text('details').notNull().default(''),
  created_at: text('created_at').notNull().default(''),
});

export const clientPayments = pgTable('client_payments', {
  id: serial('id').primaryKey(),
  client_id: integer('client_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  amount: doublePrecision('amount').notNull(),
  method: text('method').notNull().default('pix'),
  note: text('note').notNull().default(''),
  recorded_by: integer('recorded_by').references(() => users.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(''),
});

export const notices = pgTable('notices', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  message: text('message').notNull(),
  target_type: text('target_type').notNull(),
  target_user_id: integer('target_user_id').references(() => users.id, { onDelete: 'cascade' }),
  sender_id: integer('sender_id').references(() => users.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(''),
});

export const noticeReads = pgTable(
  'notice_reads',
  {
    notice_id: integer('notice_id')
      .notNull()
      .references(() => notices.id, { onDelete: 'cascade' }),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    read_at: text('read_at').notNull().default(''),
  },
  (table) => [primaryKey({ columns: [table.notice_id, table.user_id] })]
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: serial('id').primaryKey(),
    channel: text('channel').notNull(),
    order_id: integer('order_id').references(() => orders.id, { onDelete: 'cascade' }),
    client_id: integer('client_id').references(() => users.id, { onDelete: 'cascade' }),
    courier_id: integer('courier_id').references(() => users.id, { onDelete: 'cascade' }),
    sender_id: integer('sender_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sender_name: text('sender_name').notNull(),
    sender_role: text('sender_role').notNull(),
    message: text('message').notNull(),
    read_by_client: integer('read_by_client').notNull().default(0),
    read_by_courier: integer('read_by_courier').notNull().default(0),
    read_by_admin: integer('read_by_admin').notNull().default(0),
    created_at: text('created_at').notNull().default(''),
  },
  (table) => [
    index('idx_chat_channel_order').on(table.channel, table.order_id, table.client_id, table.courier_id),
  ]
);

export const authAttempts = pgTable(
  'auth_attempts',
  {
    id: serial('id').primaryKey(),
    attempt_key: text('attempt_key').notNull(),
    attempt_type: text('attempt_type').notNull(),
    identifier: text('identifier').notNull().default(''),
    ip_address: text('ip_address').notNull().default(''),
    created_at_ms: bigint('created_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [index('idx_auth_attempts_key').on(table.attempt_key, table.created_at_ms)]
);

export const authLockouts = pgTable('auth_lockouts', {
  lock_key: text('lock_key').primaryKey(),
  attempt_type: text('attempt_type').notNull(),
  who_label: text('who_label').notNull(),
  locked_until_ms: bigint('locked_until_ms', { mode: 'number' }).notNull(),
  created_at: text('created_at').notNull().default(''),
});

export const securityAlerts = pgTable('security_alerts', {
  id: serial('id').primaryKey(),
  alert_type: text('alert_type').notNull().default('rate_limit_block'),
  who_label: text('who_label').notNull(),
  attempt_type: text('attempt_type').notNull(),
  message: text('message').notNull(),
  is_acknowledged: integer('is_acknowledged').notNull().default(0),
  created_at: text('created_at').notNull().default(''),
});

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: serial('id').primaryKey(),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    user_agent: text('user_agent').notNull().default(''),
    created_at: text('created_at').notNull().default(''),
  },
  (table) => [index('idx_push_subs_user').on(table.user_id)]
);

export const nativePushTokens = pgTable(
  'native_push_tokens',
  {
    id: serial('id').primaryKey(),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    platform: text('platform').notNull(),
    device_manufacturer: text('device_manufacturer').notNull().default(''),
    device_model: text('device_model').notNull().default(''),
    app_version: text('app_version').notNull().default(''),
    updated_at: text('updated_at').notNull().default(''),
    created_at: text('created_at').notNull().default(''),
  },
  (table) => [index('idx_native_push_user').on(table.user_id)]
);

export const passwordResets = pgTable(
  'password_resets',
  {
    id: serial('id').primaryKey(),
    user_id: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    code_hash: text('code_hash').notNull(),
    expires_at_ms: bigint('expires_at_ms', { mode: 'number' }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    used: integer('used').notNull().default(0),
    created_at: text('created_at').notNull().default(''),
  },
  (table) => [index('idx_password_resets_email').on(table.email, table.used, table.expires_at_ms)]
);

export const seedMigrations = pgTable('seed_migrations', {
  name: text('name').primaryKey(),
  applied_at: text('applied_at').notNull().default(''),
});

export const revokedTokens = pgTable('revoked_tokens', {
  token_hash: text('token_hash').primaryKey(),
  expires_at: bigint('expires_at', { mode: 'number' }).notNull(),
});

export const appSecrets = pgTable('app_secrets', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  created_at: text('created_at').notNull().default(''),
});

// Drizzle Relations
export const zonesRelations = relations(zones, ({ many }) => ({
  rates: many(zoneRates),
  users: many(users),
}));

export const zoneRatesRelations = relations(zoneRates, ({ one }) => ({
  zone: one(zones, {
    fields: [zoneRates.zone_id],
    references: [zones.id],
  }),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  assignedZone: one(zones, {
    fields: [users.assigned_zone_id],
    references: [zones.id],
  }),
  clientOrders: many(orders, { relationName: 'clientOrders' }),
  courierOrders: many(orders, { relationName: 'courierOrders' }),
  payments: many(clientPayments),
  pushSubscriptions: many(pushSubscriptions),
  favoriteAddresses: many(favoriteAddresses),
}));

export const favoriteAddressesRelations = relations(favoriteAddresses, ({ one }) => ({
  user: one(users, {
    fields: [favoriteAddresses.user_id],
    references: [users.id],
  }),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  client: one(users, {
    fields: [orders.client_id],
    references: [users.id],
    relationName: 'clientOrders',
  }),
  courier: one(users, {
    fields: [orders.courier_id],
    references: [users.id],
    relationName: 'courierOrders',
  }),
  history: many(orderHistory),
  chatMessages: many(chatMessages),
}));

export const orderHistoryRelations = relations(orderHistory, ({ one }) => ({
  order: one(orders, {
    fields: [orderHistory.order_id],
    references: [orders.id],
  }),
}));

export const clientPaymentsRelations = relations(clientPayments, ({ one }) => ({
  client: one(users, {
    fields: [clientPayments.client_id],
    references: [users.id],
  }),
}));

export const chatMessagesRelations = relations(chatMessages, ({ one }) => ({
  order: one(orders, {
    fields: [chatMessages.order_id],
    references: [orders.id],
  }),
}));

export const pushSubscriptionsRelations = relations(pushSubscriptions, ({ one }) => ({
  user: one(users, {
    fields: [pushSubscriptions.user_id],
    references: [users.id],
  }),
}));

export const nativePushTokensRelations = relations(nativePushTokens, ({ one }) => ({
  user: one(users, {
    fields: [nativePushTokens.user_id],
    references: [users.id],
  }),
}));
