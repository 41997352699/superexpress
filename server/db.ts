import crypto from 'crypto';
import { and, asc, count, eq, ilike, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  addressNeighborhoodOverrides,
  appSecrets,
  authAttempts,
  authLockouts,
  clientPayments,
  orderHistory,
  orders,
  revokedTokens,
  seedMigrations,
  settings,
  users,
  zoneRates,
  zones,
} from '../src/db/schema.ts';
import { ZONA_CENTRO_RATES } from './zonaCentroSeed.ts';
import { ZONA_BOA_VISTA_RATES } from './zonaBoaVistaSeed.ts';
import { ZONA_BAIRRO_ALTO_RATES } from './zonaBairroAltoSeed.ts';
import { ZONA_PILARZINHO_RATES } from './zonaPilarzinhoSeed.ts';
import { ZONA_CRISTO_REI_RATES } from './zonaCristoReiSeed.ts';

export { db };

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hexHash] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const target = Buffer.from(hexHash, 'hex');
  if (derived.length !== target.length) return false;
  return crypto.timingSafeEqual(derived, target);
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export async function getAppSecret(key: string): Promise<string | null> {
  try {
    const rows = await db.select().from(appSecrets).where(eq(appSecrets.key, key)).limit(1);
    return rows[0]?.value ?? null;
  } catch (error) {
    console.error('Database query failed:', error);
    return null;
  }
}

export async function setAppSecret(key: string, value: string): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    await db
      .insert(appSecrets)
      .values({ key, value, created_at: nowIso })
      .onConflictDoUpdate({
        target: appSecrets.key,
        set: { value },
      });
  } catch (error) {
    console.error('Database write failed:', error);
  }
}

export async function syncPostgresSequences(): Promise<void> {
  const serialTables = [
    'zones',
    'zone_rates',
    'users',
    'orders',
    'order_history',
    'client_payments',
    'notices',
    'chat_messages',
    'auth_attempts',
    'security_alerts',
    'push_subscriptions',
    'native_push_tokens',
    'password_resets',
  ] as const;

  for (const tbl of serialTables) {
    await db.execute(
      sql.raw(
        `SELECT setval(pg_get_serial_sequence('${tbl}', 'id'), COALESCE((SELECT MAX(id) FROM "${tbl}"), 1), (SELECT COUNT(*) > 0 FROM "${tbl}"))`
      )
    );
  }
}

async function insertRatesInChunks(
  zoneId: number,
  rates: ReadonlyArray<readonly [string, string, number, number]>
) {
  const chunkSize = 150;
  for (let i = 0; i < rates.length; i += chunkSize) {
    const chunk = rates.slice(i, i + chunkSize).map(([neighborhood, city, outbound_price, return_price]) => ({
      zone_id: zoneId,
      neighborhood,
      city,
      outbound_price,
      return_price,
    }));
    if (chunk.length > 0) {
      await db.insert(zoneRates).values(chunk);
    }
  }
}

const curitibaRates: Array<[string, string, number, number]> = [
  ['Centro', 'Curitiba', 16.0, 10.0],
  ['Água Verde', 'Curitiba', 18.0, 11.0],
  ['Batel', 'Curitiba', 18.0, 11.0],
  ['Rebouças', 'Curitiba', 17.0, 10.0],
  ['Portão', 'Curitiba', 20.0, 12.0],
  ['Bigorrilho', 'Curitiba', 19.0, 12.0],
  ['Juvevê', 'Curitiba', 19.0, 12.0],
  ['Cabral', 'Curitiba', 20.0, 12.0],
  ['Bacacheri', 'Curitiba', 23.0, 14.0],
  ['Jardim das Américas', 'Curitiba', 24.0, 15.0],
  ['Pinheirinho', 'Curitiba', 26.0, 16.0],
  ['Boqueirão', 'Curitiba', 25.0, 15.0],
  ['Sítio Cercado', 'Curitiba', 29.0, 17.0],
  ['Santa Felicidade', 'Curitiba', 26.0, 16.0],
  ['CIC', 'Curitiba', 28.0, 17.0],
  ['Iná', 'São José dos Pinhais', 34.0, 20.0],
  ['Centro', 'São José dos Pinhais', 32.0, 19.0],
  ['Centro', 'Colombo', 35.0, 21.0],
  ['Rio Verde', 'Colombo', 36.0, 22.0],
  ['Centro', 'Pinhais', 28.0, 17.0],
];

const rmcRates: Array<[string, string, number, number]> = [
  ['Centro', 'São José dos Pinhais', 30.0, 18.0],
  ['Afonso Pena', 'São José dos Pinhais', 32.0, 19.0],
  ['Iná', 'São José dos Pinhais', 32.0, 19.0],
  ['Centro', 'Colombo', 33.0, 20.0],
  ['Maracanã', 'Colombo', 34.0, 20.0],
  ['Rio Verde', 'Colombo', 35.0, 21.0],
  ['Centro', 'Pinhais', 26.0, 16.0],
  ['Centro', 'Araucária', 38.0, 23.0],
  ['Centro', 'Fazenda Rio Grande', 42.0, 25.0],
];

async function runDatabaseSeed(): Promise<void> {
  const nowIso = new Date().toISOString();

  // 1. Settings row (id = 1)
  const existingSettings = await db.select().from(settings).where(eq(settings.id, 1)).limit(1);
  if (existingSettings.length === 0) {
    await db
      .insert(settings)
      .values({ id: 1, company_name: 'Motoboy' })
      .onConflictDoNothing();
  }

  // 2. Zones & Zone Rates (preserve all 7 tables if empty)
  const zoneCountRes = await db.select({ c: count() }).from(zones);
  const zoneCount = Number(zoneCountRes[0]?.c || 0);

  if (zoneCount === 0) {
    const [z1] = await db
      .insert(zones)
      .values({
        name: 'Curitiba - Tabela Padrão',
        description: 'Bairros centrais e regionais de Curitiba',
        created_at: nowIso,
      })
      .returning({ id: zones.id });
    await insertRatesInChunks(z1.id, curitibaRates);

    const [z2] = await db
      .insert(zones)
      .values({
        name: 'Região Metropolitana (RMC)',
        description: 'Tabela dedicada para cidades vizinhas',
        created_at: nowIso,
      })
      .returning({ id: zones.id });
    await insertRatesInChunks(z2.id, rmcRates);

    const [z3] = await db
      .insert(zones)
      .values({
        name: 'VIP Corporativo',
        description: 'Tarifa especial para clientes de alto volume',
        created_at: nowIso,
      })
      .returning({ id: zones.id });
    await insertRatesInChunks(
      z3.id,
      curitibaRates.map(([b, c, ida, ret]) => [b, c, Math.max(14, ida - 2), Math.max(8, ret - 2)])
    );

    const [zBoaVista] = await db
      .insert(zones)
      .values({
        name: 'Boa Vista',
        description: 'Tabela completa Zona Boa Vista (Curitiba e Região Metropolitana)',
        created_at: nowIso,
      })
      .returning({ id: zones.id });
    await insertRatesInChunks(zBoaVista.id, ZONA_BOA_VISTA_RATES);

    const [zCentro] = await db
      .insert(zones)
      .values({
        name: 'Zona Centro',
        description: 'Tabela completa Zona Centro (Curitiba e Região Metropolitana)',
        created_at: nowIso,
      })
      .returning({ id: zones.id });
    await insertRatesInChunks(zCentro.id, ZONA_CENTRO_RATES);

    const [zBairroAlto] = await db
      .insert(zones)
      .values({
        name: 'Zona Bairro Alto',
        description: 'Tabela completa Zona Bairro Alto (Curitiba e Região Metropolitana)',
        created_at: nowIso,
      })
      .returning({ id: zones.id });
    await insertRatesInChunks(zBairroAlto.id, ZONA_BAIRRO_ALTO_RATES);

    const [zPilarzinho] = await db
      .insert(zones)
      .values({
        name: 'Zona Pilarzinho',
        description: 'Tabela completa Zona Pilarzinho (Curitiba e Região Metropolitana)',
        created_at: nowIso,
      })
      .returning({ id: zones.id });
    await insertRatesInChunks(zPilarzinho.id, ZONA_PILARZINHO_RATES);

    // Ensure the 6 missing Boa Vista additions and renames exist if not already in ZONA_BOA_VISTA_RATES
    const existingBvRates = await db
      .select()
      .from(zoneRates)
      .where(eq(zoneRates.zone_id, zBoaVista.id));
    const hasPair = (n: string, c: string) =>
      existingBvRates.some(
        (r) =>
          r.neighborhood.toLowerCase() === n.toLowerCase() &&
          r.city.toLowerCase() === c.toLowerCase()
      );
    const missing6: Array<[string, string, number, number]> = [
      ['Abranches', 'Curitiba', 18, 7],
      ['Cachoeira', 'São José dos Pinhais', 55, 7],
      ['Centro', 'São José dos Pinhais', 38, 7],
      ['Rio Branco do Sul', 'Rio Branco do Sul', 65, 7],
      ['São José dos Pinhais', 'São José dos Pinhais', 50, 7],
      ['Tranqueira', 'Almirante Tamandaré', 40, 7],
    ];
    for (const [n, c, ida, ret] of missing6) {
      if (!hasPair(n, c)) {
        await db.insert(zoneRates).values({
          zone_id: zBoaVista.id,
          neighborhood: n,
          city: c,
          outbound_price: ida,
          return_price: ret,
        });
      }
    }

    const migrationNames = [
      'zones_boa_vista_centro_v1',
      'zones_bairro_alto_v1',
      'zones_pilarzinho_v1',
      'zones_boa_vista_rename_v2',
      'zones_boa_vista_missing6_v3',
    ];
    for (const name of migrationNames) {
      await db.insert(seedMigrations).values({ name, applied_at: nowIso }).onConflictDoNothing();
    }
  }

  // 3. Only Central Admin user (Rafa) — clean start with no demo clients, couriers, or orders
  const adminCountRes = await db
    .select({ c: count() })
    .from(users)
    .where(eq(users.role, 'admin'));
  const adminCount = Number(adminCountRes[0]?.c || 0);
  if (adminCount === 0) {
    await db
      .insert(users)
      .values({
        registration_number: 'ADM-0001',
        email: 'rafael.superexpress@gmail.com',
        password_hash: hashPassword('7385202204'),
        role: 'admin',
        approval_status: 'approved',
        full_name: 'Central Motoboy (Rafa)',
        phone: '(41) 99999-0000',
        address: 'Av. Sete de Setembro, 3400',
        neighborhood: 'Centro',
        city: 'Curitiba',
        cpf: '',
        cnpj: '12.345.678/0001-99',
        payment_method: 'pix',
        assigned_zone_id: null,
        assigned_pix_slot: 1,
        plate: '',
        vehicle_model: '',
        is_online: 1,
        online_status_changed_at: nowIso,
        lat: -25.4372,
        lng: -49.27,
        created_at: nowIso,
      })
      .onConflictDoNothing();
  }

  // 5. Seed initial street+number neighborhood exception(s) if not yet applied
  const overrideSeedName = 'curitiba_marechal_floriano_250_centro_v1';
  const appliedOverrideSeed = await db
    .select({ name: seedMigrations.name })
    .from(seedMigrations)
    .where(eq(seedMigrations.name, overrideSeedName))
    .limit(1);
  if (appliedOverrideSeed.length === 0) {
    const existingMf250 = await db
      .select({ id: addressNeighborhoodOverrides.id })
      .from(addressNeighborhoodOverrides)
      .where(
        sql`${addressNeighborhoodOverrides.street_key} = 'marechal floriano peixoto' AND ${addressNeighborhoodOverrides.street_number} = '250'`
      )
      .limit(1);
    if (existingMf250.length === 0) {
      await db.insert(addressNeighborhoodOverrides).values({
        street_key: 'marechal floriano peixoto',
        street_display: 'Av. Marechal Floriano Peixoto',
        street_number: '250',
        neighborhood: 'Centro',
        city: 'Curitiba',
        cep: '80010-130',
        lat: -25.4329,
        lng: -49.2692,
        updated_by_user_id: null,
        updated_at: nowIso,
      });
    }
    await db
      .insert(seedMigrations)
      .values({ name: overrideSeedName, applied_at: nowIso })
      .onConflictDoNothing();
  }

  // 6. Seed Zona Cristo Rei (idempotent migration so existing databases receive it cleanly once)
  const cristoReiSeedName = 'zona_cristo_rei_v1';
  const appliedCristoReiSeed = await db
    .select({ name: seedMigrations.name })
    .from(seedMigrations)
    .where(eq(seedMigrations.name, cristoReiSeedName))
    .limit(1);
  if (appliedCristoReiSeed.length === 0) {
    const existingCristoRei = await db
      .select({ id: zones.id })
      .from(zones)
      .where(ilike(zones.name, 'Zona Cristo Rei'))
      .limit(1);
    let cristoReiZoneId = existingCristoRei[0]?.id;
    if (!cristoReiZoneId) {
      const [insertedCristoRei] = await db
        .insert(zones)
        .values({
          name: 'Zona Cristo Rei',
          description: 'Tabela completa Zona Cristo Rei (Curitiba e Região Metropolitana)',
          created_at: nowIso,
        })
        .returning({ id: zones.id });
      cristoReiZoneId = insertedCristoRei.id;
    }
    const existingRatesCountRes = await db
      .select({ c: count() })
      .from(zoneRates)
      .where(eq(zoneRates.zone_id, cristoReiZoneId));
    if (Number(existingRatesCountRes[0]?.c || 0) === 0) {
      await insertRatesInChunks(cristoReiZoneId, ZONA_CRISTO_REI_RATES);
    }
    await db
      .insert(seedMigrations)
      .values({ name: cristoReiSeedName, applied_at: nowIso })
      .onConflictDoNothing();
  }

  // 7. Seed 4 additional editable zones preloaded with ZONA_CRISTO_REI_RATES so admin can rename manually
  const extra4ZonesSeedName = 'extra_zones_cristo_rei_copy_4_v1';
  const appliedExtra4Seed = await db
    .select({ name: seedMigrations.name })
    .from(seedMigrations)
    .where(eq(seedMigrations.name, extra4ZonesSeedName))
    .limit(1);
  if (appliedExtra4Seed.length === 0) {
    const extraZoneNames = ['Zona Extra 1', 'Zona Extra 2', 'Zona Extra 3', 'Zona Extra 4'];
    for (const extraName of extraZoneNames) {
      const existingExtra = await db
        .select({ id: zones.id })
        .from(zones)
        .where(ilike(zones.name, extraName))
        .limit(1);
      let extraZoneId = existingExtra[0]?.id;
      if (!extraZoneId) {
        const [insertedExtra] = await db
          .insert(zones)
          .values({
            name: extraName,
            description: 'Tabela pré-carregada (pode renomear manualmente)',
            created_at: nowIso,
          })
          .returning({ id: zones.id });
        extraZoneId = insertedExtra.id;
      }
      const existingRatesCountRes = await db
        .select({ c: count() })
        .from(zoneRates)
        .where(eq(zoneRates.zone_id, extraZoneId));
      if (Number(existingRatesCountRes[0]?.c || 0) === 0) {
        await insertRatesInChunks(extraZoneId, ZONA_CRISTO_REI_RATES);
      }
    }
    await db
      .insert(seedMigrations)
      .values({ name: extra4ZonesSeedName, applied_at: nowIso })
      .onConflictDoNothing();
  }

  // 8. One-time reset of all client & courier registrations (keeps Central admin, zones, zone_rates, and settings intact)
  const resetUsersMigrationName = 'reset_all_non_admin_users_2026_12_04_v1';
  const appliedResetUsers = await db
    .select({ name: seedMigrations.name })
    .from(seedMigrations)
    .where(eq(seedMigrations.name, resetUsersMigrationName))
    .limit(1);
  if (appliedResetUsers.length === 0) {
    await db.transaction(async (tx) => {
      await tx.delete(users).where(ne(users.role, 'admin'));
      await tx.delete(authAttempts);
      await tx.delete(authLockouts);
      await tx.delete(revokedTokens);
      const freshSecret = crypto.randomBytes(32).toString('hex');
      await tx
        .insert(appSecrets)
        .values({ key: 'session_secret', value: freshSecret, created_at: nowIso })
        .onConflictDoUpdate({
          target: appSecrets.key,
          set: { value: freshSecret },
        });
      await tx
        .insert(seedMigrations)
        .values({ name: resetUsersMigrationName, applied_at: nowIso })
        .onConflictDoNothing();
    });
  }

  // 9. One-time cleanup: delete courier Caroline, clear all clients, renumber couriers (MOT-001+) & orders (COR-001+)
  const cleanupRenumberMigrationName = 'cleanup_caroline_clients_renumber_001_2026_12_05_v1';
  const appliedCleanupRenumber = await db
    .select({ name: seedMigrations.name })
    .from(seedMigrations)
    .where(eq(seedMigrations.name, cleanupRenumberMigrationName))
    .limit(1);
  if (appliedCleanupRenumber.length === 0) {
    await db.transaction(async (tx) => {
      // Remove courier Caroline and any previously soft-deleted couriers (keeps Mateus, Cenoura, etc.)
      await tx
        .delete(users)
        .where(
          and(
            eq(users.role, 'courier'),
            or(
              eq(users.is_deleted, 1),
              ilike(users.full_name, '%caroline%'),
              ilike(users.email, '%caroline%')
            )
          )
        );

      // Clear all clients and client payment records to start from CLI-001
      await tx.delete(clientPayments);
      await tx.delete(users).where(eq(users.role, 'client'));
      await tx
        .update(orders)
        .set({ client_reg_number: '' })
        .where(isNull(orders.client_id));

      // Renumber remaining active couriers sequentially starting from MOT-001
      const remainingCouriers = await tx
        .select({ id: users.id, registration_number: users.registration_number })
        .from(users)
        .where(eq(users.role, 'courier'))
        .orderBy(asc(users.id));

      for (const c of remainingCouriers) {
        await tx
          .update(users)
          .set({ registration_number: `TMP-MOT-${c.id}` })
          .where(eq(users.id, c.id));
      }
      for (let i = 0; i < remainingCouriers.length; i++) {
        const c = remainingCouriers[i];
        const newReg = `MOT-${String(i + 1).padStart(3, '0')}`;
        await tx
          .update(users)
          .set({ registration_number: newReg })
          .where(eq(users.id, c.id));
        if (c.registration_number !== newReg) {
          await tx
            .update(orderHistory)
            .set({ order_code: newReg })
            .where(eq(orderHistory.order_code, c.registration_number));
        }
      }

      // Remove soft-deleted orders and renumber remaining orders starting from COR-001
      await tx.delete(orders).where(eq(orders.is_deleted, 1));
      const remainingOrders = await tx
        .select({ id: orders.id, order_code: orders.order_code })
        .from(orders)
        .orderBy(asc(orders.id));

      for (const o of remainingOrders) {
        await tx
          .update(orders)
          .set({ order_code: `TMP-COR-${o.id}` })
          .where(eq(orders.id, o.id));
      }
      for (let i = 0; i < remainingOrders.length; i++) {
        const o = remainingOrders[i];
        const newCode = `COR-${String(i + 1).padStart(3, '0')}`;
        await tx
          .update(orders)
          .set({ order_code: newCode })
          .where(eq(orders.id, o.id));
        await tx
          .update(orderHistory)
          .set({ order_code: newCode })
          .where(eq(orderHistory.order_id, o.id));
      }

      await tx
        .insert(seedMigrations)
        .values({ name: cleanupRenumberMigrationName, applied_at: nowIso })
        .onConflictDoNothing();
    });
  }

  await syncPostgresSequences();
}

let initDone = false;
let initPromise: Promise<void> | null = null;

export async function ensureDatabaseInitialized(): Promise<void> {
  if (initDone) return;
  if (!initPromise) {
    initPromise = (async () => {
      try {
        await runDatabaseSeed();
        initDone = true;
      } catch (error) {
        initPromise = null;
        console.error('Database initialization failed:', error);
        throw new Error('Serviço de banco de dados indisponível. Tente novamente.', {
          cause: error,
        });
      }
    })();
  }
  return initPromise;
}

export async function recordOrderHistory(params: {
  orderId: number | null;
  orderCode: string;
  eventType: string;
  actorId?: number | null;
  actorName?: string;
  actorRole?: string;
  details: string;
  createdAt?: string;
}): Promise<void> {
  try {
    const ts = params.createdAt || new Date().toISOString();
    await db.insert(orderHistory).values({
      order_id: params.orderId ?? null,
      order_code: params.orderCode,
      event_type: params.eventType,
      actor_id: params.actorId ?? null,
      actor_name: params.actorName || '',
      actor_role: params.actorRole || '',
      details: params.details,
      created_at: ts,
    });
  } catch (error) {
    console.error('Failed to record order history:', error);
    throw new Error('Database write failed. Please try again later.', { cause: error });
  }
}

export async function generateNextRegistrationNumber(
  role: 'client' | 'courier' | 'admin'
): Promise<string> {
  try {
    const prefix = role === 'client' ? 'CLI' : role === 'courier' ? 'MOT' : 'ADM';
    const rows = await db
      .select({ registration_number: users.registration_number })
      .from(users)
      .where(ilike(users.registration_number, `${prefix}-%`));

    let maxNum = 0;
    for (const r of rows) {
      const num = parseInt(r.registration_number.split('-')[1] || '0', 10);
      if (!Number.isNaN(num) && num > maxNum) maxNum = num;
    }
    const padWidth = role === 'admin' ? 4 : 3;
    return `${prefix}-${String(maxNum + 1).padStart(padWidth, '0')}`;
  } catch (error) {
    console.error('Failed to generate registration number:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function generateNextOrderCode(): Promise<string> {
  try {
    const existingCodes = await db.select({ order_code: orders.order_code }).from(orders);
    let maxCodeNum = 0;
    for (const row of existingCodes) {
      const num = parseInt((row.order_code || '').split('-')[1] || '0', 10);
      if (!Number.isNaN(num) && num > maxCodeNum) maxCodeNum = num;
    }
    return `COR-${String(maxCodeNum + 1).padStart(3, '0')}`;
  } catch (error) {
    console.error('Failed to generate order code:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}
