// Background FCM / Web Push & Lock-Screen Notification Handler for Motoboy
const LOUD_EVENT_TYPES = new Set([
  'order_created',
  'order_assigned',
  'scheduled_opened',
  'order_scheduled',
  'scheduled_reminder',
  'emergency_alert',
  'push_test',
]);

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let raw = {};
  try {
    raw = event.data ? event.data.json() : {};
  } catch {
    raw = {
      title: '🔔 Nova Corrida — Super Express',
      body: event.data ? event.data.text() : 'Nova corrida disponível no Motoboy.',
    };
  }

  const data = {
    ...(raw.notification || {}),
    ...(raw.data || {}),
    ...raw,
  };

  const eventType = data.eventType || 'order_alert';
  const orderId = data.orderId ? Number(data.orderId) : undefined;

  if (eventType === 'order_alert_stop') {
    event.waitUntil(
      self.registration
        .getNotifications()
        .then((list) => {
          for (const n of list) {
            if (
              !orderId ||
              n.data?.orderId === orderId ||
              (typeof n.tag === 'string' && n.tag.startsWith(`order-${orderId}`))
            ) {
              n.close();
            }
          }
        })
        .catch(() => {})
    );
    return;
  }

  const title = data.title || '🔔 Nova Corrida — Super Express';
  const body = data.body || 'Nova atualização disponível no Motoboy.';
  const soundMode =
    data.soundMode === 'soft'
      ? 'soft'
      : data.soundMode === 'repeat'
      ? 'repeat'
      : data.soundMode === 'loud'
      ? 'loud'
      : eventType === 'order_alert_repeat'
      ? 'repeat'
      : LOUD_EVENT_TYPES.has(eventType)
      ? 'loud'
      : 'soft';

  const isFull = data.isFull === true || data.isFull === 'true' || data.isFull === '1';
  const isScheduled =
    data.isScheduled === true || data.isScheduled === 'true' || data.isScheduled === '1';
  const isSiren =
    data.isSiren === true ||
    data.isSiren === 'true' ||
    data.isSiren === '1' ||
    isFull ||
    isScheduled ||
    eventType === 'order_scheduled' ||
    eventType === 'scheduled_opened' ||
    eventType === 'scheduled_reminder';
  const isLoud = soundMode === 'loud' || isSiren;
  const isRepeat = soundMode === 'repeat' || eventType === 'order_alert_repeat';
  const keepVisible =
    isLoud || isRepeat || data.persistent === true || data.persistent === 'true';
  const targetRole = data.targetRole || undefined;
  const tag =
    data.tag ||
    (eventType === 'order_alert_repeat' && orderId
      ? `order-repeat-${orderId}`
      : orderId
      ? `order-${orderId}`
      : `motoboy-${eventType}`);
  const createdTs =
    data.createdAtMs && Number.isFinite(Number(data.createdAtMs))
      ? Number(data.createdAtMs)
      : Date.now();

  const options = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag,
    renotify: true,
    requireInteraction: keepVisible,
    silent: false,
    timestamp: createdTs,
    vibrate: isSiren
      ? [500, 100, 500, 100, 650, 120, 650]
      : isLoud
      ? [700, 150, 700, 150, 700, 150, 900]
      : isRepeat
      ? [700, 120, 180, 90, 180, 90, 450]
      : [180, 80, 180],
    actions: orderId ? [{ action: 'open', title: 'Ver Corrida' }] : [],
    data: {
      url: orderId ? `/?orderId=${encodeURIComponent(String(orderId))}` : (data.url || '/'),
      orderId,
      eventType,
      soundMode,
      targetRole,
      isFull,
      isScheduled,
      isSiren,
    },
  };

  const showOsNotification = async () => {
    try {
      await self.registration.showNotification(title, options);
    } catch {
      await self.registration.showNotification(title, {
        body,
        icon: '/pwa-192x192.png',
        tag,
        renotify: true,
        requireInteraction: keepVisible,
        silent: false,
        data: options.data,
      });
    }
  };

  event.waitUntil(
    Promise.all([
      showOsNotification(),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          client.postMessage({
            type: 'PUSH_ORDER_ALERT',
            orderId,
            eventType,
            urgent: true,
            soundMode,
            targetRole,
            isFull,
            isScheduled,
            isSiren,
            title,
            body,
          });
        }
      }),
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  const targetUrl = notifData.orderId
    ? `/?orderId=${encodeURIComponent(String(notifData.orderId))}`
    : (notifData.url || '/');

  event.waitUntil(
    Promise.all([
      notifData.orderId
        ? self.registration
            .getNotifications()
            .then((list) => {
              for (const n of list) {
                if (
                  n.data?.orderId === notifData.orderId ||
                  (typeof n.tag === 'string' && n.tag.startsWith(`order-${notifData.orderId}`))
                ) {
                  n.close();
                }
              }
            })
            .catch(() => {})
        : Promise.resolve(),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            client.postMessage({
              type: 'NOTIFICATION_CLICK',
              orderId: notifData.orderId,
              eventType: notifData.eventType,
            });
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
      }),
    ])
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  const appServerKey = event.oldSubscription?.options?.applicationServerKey;
  if (!appServerKey) return;
  event.waitUntil(
    self.registration.pushManager
      .subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey,
      })
      .then((newSub) =>
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
          const jsonSub = newSub.toJSON();
          for (const client of clientList) {
            client.postMessage({
              type: 'PUSH_SUBSCRIPTION_ROTATED',
              subscription: jsonSub,
            });
          }
        })
      )
      .catch(() => {})
  );
});
