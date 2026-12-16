import { apiFetch } from './api';

const REG_QUEUE_KEY = 'se_offline_registrations_v1';
const ORDER_QUEUE_KEY = 'se_offline_orders_v1';

export interface QueuedRegistration {
  id: string;
  createdAt: string;
  payload: Record<string, any>;
}

export interface QueuedOrder {
  id: string;
  createdAt: string;
  payload: Record<string, any>;
  summary: string;
}

function readQueue<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue<T>(key: string, items: T[]): void {
  try {
    if (items.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(items));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function isNetworkOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true;
  const msg = String((err as any)?.message || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed')
  );
}

export function getOfflineRegistrations(): QueuedRegistration[] {
  return readQueue<QueuedRegistration>(REG_QUEUE_KEY);
}

export function queueOfflineRegistration(payload: Record<string, any>): QueuedRegistration {
  const item: QueuedRegistration = {
    id: `reg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
    payload,
  };
  const next = [...getOfflineRegistrations(), item];
  writeQueue(REG_QUEUE_KEY, next);
  return item;
}

export async function flushOfflineRegistrations(): Promise<{
  syncedCount: number;
  messages: string[];
}> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { syncedCount: 0, messages: [] };
  }
  const list = getOfflineRegistrations();
  if (list.length === 0) return { syncedCount: 0, messages: [] };

  const remaining: QueuedRegistration[] = [];
  const messages: string[] = [];
  let syncedCount = 0;

  for (const item of list) {
    try {
      const data = await apiFetch<{ message: string; registration_number: string }>(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify(item.payload),
        }
      );
      syncedCount++;
      messages.push(`${data.message} (${data.registration_number})`);
    } catch (err) {
      if (isNetworkOfflineError(err)) {
        remaining.push(item);
      }
      // If server returned 4xx (e.g. duplicate email already sent), drop from queue cleanly
    }
  }

  writeQueue(REG_QUEUE_KEY, remaining);
  return { syncedCount, messages };
}

export function getOfflineOrders(): QueuedOrder[] {
  return readQueue<QueuedOrder>(ORDER_QUEUE_KEY);
}

export function queueOfflineOrder(payload: Record<string, any>, summary: string): QueuedOrder {
  const item: QueuedOrder = {
    id: `ord_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
    payload,
    summary,
  };
  const next = [...getOfflineOrders(), item];
  writeQueue(ORDER_QUEUE_KEY, next);
  return item;
}

export async function flushOfflineOrders(): Promise<{
  syncedCount: number;
  orderCodes: string[];
}> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { syncedCount: 0, orderCodes: [] };
  }
  const list = getOfflineOrders();
  if (list.length === 0) return { syncedCount: 0, orderCodes: [] };

  const remaining: QueuedOrder[] = [];
  const orderCodes: string[] = [];
  let syncedCount = 0;

  for (const item of list) {
    try {
      const res = await apiFetch<{ order: { order_code: string } }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ ...item.payload, confirm_duplicate: true }),
      });
      syncedCount++;
      if (res?.order?.order_code) orderCodes.push(res.order.order_code);
    } catch (err) {
      if (isNetworkOfflineError(err)) {
        remaining.push(item);
      }
    }
  }

  writeQueue(ORDER_QUEUE_KEY, remaining);
  return { syncedCount, orderCodes };
}

const ACTION_QUEUE_KEY = 'se_offline_actions_v1';

export interface QueuedAction {
  id: string;
  createdAt: string;
  url: string;
  method: 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  label: string;
}

export function getOfflineActions(): QueuedAction[] {
  return readQueue<QueuedAction>(ACTION_QUEUE_KEY);
}

export function queueOfflineAction(
  url: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body: unknown,
  label: string
): QueuedAction {
  const item: QueuedAction = {
    id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
    url,
    method,
    body,
    label,
  };
  const next = [...getOfflineActions(), item];
  writeQueue(ACTION_QUEUE_KEY, next);
  return item;
}

export async function flushOfflineActions(): Promise<{
  syncedCount: number;
  labels: string[];
}> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { syncedCount: 0, labels: [] };
  }
  const list = getOfflineActions();
  if (list.length === 0) return { syncedCount: 0, labels: [] };

  const remaining: QueuedAction[] = [];
  const labels: string[] = [];
  let syncedCount = 0;

  for (const item of list) {
    try {
      await apiFetch(item.url, {
        method: item.method,
        body: item.body !== undefined ? JSON.stringify(item.body) : undefined,
      });
      syncedCount++;
      labels.push(item.label);
    } catch (err) {
      if (isNetworkOfflineError(err)) {
        remaining.push(item);
      }
      // Drop deterministic 4xx conflicts cleanly so queue doesn't block
    }
  }

  writeQueue(ACTION_QUEUE_KEY, remaining);
  return { syncedCount, labels };
}

export function getTotalOfflinePendingCount(): number {
  return (
    getOfflineRegistrations().length +
    getOfflineOrders().length +
    getOfflineActions().length
  );
}

const WEEKLY_CACHE_CLEANUP_KEY = 'se_last_weekly_cache_cleanup_v1';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const RETENTION_30D_MS = 30 * 24 * 60 * 60 * 1000;

export function cleanupLocalCachesWeekly(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const now = Date.now();
    const lastRun = Number(localStorage.getItem(WEEKLY_CACHE_CLEANUP_KEY) || 0);
    if (lastRun > 0 && now - lastRun < WEEK_MS) return;

    const cutoffMs = now - RETENTION_30D_MS;
    const filterRecent = <T extends { createdAt?: string }>(items: T[]): T[] =>
      items.filter((item) => {
        if (!item?.createdAt) return true;
        const ts = new Date(item.createdAt).getTime();
        return Number.isNaN(ts) || ts >= cutoffMs;
      });

    writeQueue(REG_QUEUE_KEY, filterRecent(getOfflineRegistrations()));
    writeQueue(ORDER_QUEUE_KEY, filterRecent(getOfflineOrders()));
    writeQueue(ACTION_QUEUE_KEY, filterRecent(getOfflineActions()));

    // Cap seen-token keys if excessively large
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith('motoboy_menu_seen_') || k.startsWith('motoboy_chat_seen_')) {
        const raw = localStorage.getItem(k);
        if (raw && raw.length > 32768) {
          localStorage.removeItem(k);
        }
      }
    }

    localStorage.setItem(WEEKLY_CACHE_CLEANUP_KEY, String(now));
  } catch {
    // ignore storage errors
  }
}

export function cleanupTransientCachesOnClose(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.clear();
    }
    if (typeof caches !== 'undefined') {
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((k) => k.includes('temp') || k.includes('runtime'))
              .map((k) => caches.delete(k))
          )
        )
        .catch(() => {});
    }
  } catch {
    // ignore
  }
}
