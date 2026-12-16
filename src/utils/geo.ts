import type { Order, RouteStop } from '../types';

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatCurrency(value: number | null | undefined): string {
  const num = Number(value || 0);
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} — ${hh}h${min}`;
}

export function formatShortTimeOrDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}h${min}`;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm} ${hh}h${min}`;
}

export function formatPaymentMethodLabel(method: string): string {
  switch (method) {
    case 'a_vista':
      return 'À Vista';
    case 'dinheiro':
      return 'Dinheiro';
    case 'pix':
      return 'PIX';
    case 'bloco_semanal':
      return 'Semanal';
    case 'bloco_quinzenal':
      return 'Quinzenal';
    case 'bloco_mensal':
      return 'Mensal';
    default:
      return method;
  }
}

export function isPeriodicPaymentMethod(method: string | null | undefined): boolean {
  return method === 'bloco_semanal' || method === 'bloco_quinzenal' || method === 'bloco_mensal';
}

export function formatDateBR(dateStr: string | null | undefined): string {
  if (!dateStr) return '—';
  const match = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function formatClientPaymentSummary(
  method: string,
  dueDate?: string | null
): string {
  const label = formatPaymentMethodLabel(method);
  if (isPeriodicPaymentMethod(method) && dueDate) {
    return `Pagamento: ${label} / Vencimento: ${formatDateBR(dueDate)}`;
  }
  return `Pagamento: ${label}`;
}

const CURITIBA_CENTER_LAT = -25.4284;
const CURITIBA_CENTER_LNG = -49.2733;

/**
 * Returns true if coordinates are missing, invalid, outside Curitiba/RMC (> 75 km),
 * or match legacy hardcoded placeholder defaults (-25.4372/-49.27, -25.4284/-49.2733, -25.4422/-49.2845).
 */
export function isFakeOrPlaceholderCoord(
  lat: number | null | undefined,
  lng: number | null | undefined,
  neighborhood?: string | null,
  hasStreetAddress = true
): boolean {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return true;
  if (Math.abs(lat) < 0.001 && Math.abs(lng) < 0.001) return true;
  if (haversineKm(lat, lng, CURITIBA_CENTER_LAT, CURITIBA_CENTER_LNG) > 75) return true;

  const normNb = (neighborhood || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

  const isGenericCentro =
    (Math.abs(lat - -25.4372) < 0.0005 && Math.abs(lng - -49.27) < 0.0005) ||
    (Math.abs(lat - CURITIBA_CENTER_LAT) < 0.0005 && Math.abs(lng - CURITIBA_CENTER_LNG) < 0.0005);
  if (isGenericCentro && (hasStreetAddress || normNb !== 'centro')) return true;

  const isGenericBatel =
    Math.abs(lat - -25.4422) < 0.0005 && Math.abs(lng - -49.2845) < 0.0005;
  if (isGenericBatel && (hasStreetAddress || normNb !== 'batel')) return true;

  return false;
}

export function formatStopAddressForGps(
  address?: string | null,
  neighborhood?: string | null,
  city?: string | null
): string {
  const parts = [
    String(address || '').trim(),
    String(neighborhood || '').trim(),
    String(city || 'Curitiba').trim() || 'Curitiba',
  ].filter(Boolean);
  const joined = parts.join(', ');
  if (!joined) return 'Curitiba, PR, Brasil';
  if (/\bbrasil\b/i.test(joined)) return joined;
  if (/\b(pr|parana|paraná)\b/i.test(joined)) return `${joined}, Brasil`;
  return `${joined}, PR, Brasil`;
}

/**
 * Precedence-constrained shortest path optimizer for multi-ride courier routes.
 * Guarantees that each order's pickup precedes its delivery.
 * If an order is already `in_transit`, its pickup is considered completed and only its delivery remains.
 */
export function computeCombinedRoute(
  activeOrders: Order[],
  startLat: number,
  startLng: number
): { stops: RouteStop[]; totalKm: number } {
  const pickupsNeeded: Map<number, RouteStop> = new Map();
  const deliveries: Map<number, RouteStop> = new Map();

  for (const o of activeOrders) {
    const pickupVerified = !isFakeOrPlaceholderCoord(
      o.pickup_lat,
      o.pickup_lng,
      o.pickup_neighborhood,
      Boolean(o.pickup_address?.trim())
    );
    const deliveryVerified = !isFakeOrPlaceholderCoord(
      o.delivery_lat,
      o.delivery_lng,
      o.delivery_neighborhood,
      Boolean(o.delivery_address?.trim())
    );
    const pLat = pickupVerified && o.pickup_lat != null ? o.pickup_lat : startLat;
    const pLng = pickupVerified && o.pickup_lng != null ? o.pickup_lng : startLng;
    const dLat = deliveryVerified && o.delivery_lat != null ? o.delivery_lat : startLat;
    const dLng = deliveryVerified && o.delivery_lng != null ? o.delivery_lng : startLng;

    if (o.status === 'accepted') {
      pickupsNeeded.set(o.id, {
        orderId: o.id,
        orderCode: o.order_code,
        type: 'pickup',
        address: o.pickup_address,
        neighborhood: o.pickup_neighborhood,
        city: o.pickup_city,
        lat: pLat,
        lng: pLng,
        coordsVerified: pickupVerified,
        isFull: o.is_full === 1,
        clientName: o.client_name,
      });
    }

    deliveries.set(o.id, {
      orderId: o.id,
      orderCode: o.order_code,
      type: 'delivery',
      address: o.delivery_address,
      neighborhood: o.delivery_neighborhood,
      city: o.delivery_city,
      lat: dLat,
      lng: dLng,
      coordsVerified: deliveryVerified,
      isFull: o.is_full === 1,
      clientName: o.client_name,
    });
  }

  const totalStops = pickupsNeeded.size + deliveries.size;
  if (totalStops === 0) return { stops: [], totalKm: 0 };

  // Exact DFS branch-and-bound when <= 8 stops (up to 4 simultaneous rides), nearest-neighbor fallback above
  if (totalStops <= 8) {
    let bestCost = Infinity;
    let bestSeq: RouteStop[] = [];

    const pickedUp = new Set<number>();
    for (const o of activeOrders) {
      if (o.status === 'collected' || o.status === 'in_transit') pickedUp.add(o.id);
    }

    const usedPickups = new Set<number>();
    const usedDeliveries = new Set<number>();
    const currentSeq: RouteStop[] = [];

    function dfs(curLat: number, curLng: number, accDist: number) {
      if (accDist >= bestCost) return;
      if (currentSeq.length === totalStops) {
        bestCost = accDist;
        bestSeq = [...currentSeq];
        return;
      }

      const candidates: RouteStop[] = [];
      for (const [oid, stop] of pickupsNeeded) {
        if (!usedPickups.has(oid)) candidates.push(stop);
      }
      for (const [oid, stop] of deliveries) {
        if (!usedDeliveries.has(oid) && (pickedUp.has(oid) || usedPickups.has(oid))) {
          candidates.push(stop);
        }
      }

      // Order candidates by nearest first for strong pruning
      candidates.sort(
        (a, b) =>
          haversineKm(curLat, curLng, a.lat, a.lng) -
          haversineKm(curLat, curLng, b.lat, b.lng)
      );

      for (const next of candidates) {
        const d = haversineKm(curLat, curLng, next.lat, next.lng);
        if (next.type === 'pickup') usedPickups.add(next.orderId);
        else usedDeliveries.add(next.orderId);
        currentSeq.push(next);

        dfs(next.lat, next.lng, accDist + d);

        currentSeq.pop();
        if (next.type === 'pickup') usedPickups.delete(next.orderId);
        else usedDeliveries.delete(next.orderId);
      }
    }

    dfs(startLat, startLng, 0);
    return { stops: bestSeq, totalKm: Number(bestCost.toFixed(2)) };
  }

  // Greedy precedence-aware nearest neighbor for larger batches
  const seq: RouteStop[] = [];
  const donePickups = new Set<number>();
  const doneDeliveries = new Set<number>();
  const alreadyPicked = new Set<number>(
    activeOrders
      .filter((o) => o.status === 'collected' || o.status === 'in_transit')
      .map((o) => o.id)
  );
  let curLat = startLat;
  let curLng = startLng;
  let totalKm = 0;

  while (seq.length < totalStops) {
    const candidates: RouteStop[] = [];
    for (const [oid, stop] of pickupsNeeded) {
      if (!donePickups.has(oid)) candidates.push(stop);
    }
    for (const [oid, stop] of deliveries) {
      if (!doneDeliveries.has(oid) && (alreadyPicked.has(oid) || donePickups.has(oid))) {
        candidates.push(stop);
      }
    }
    candidates.sort(
      (a, b) =>
        haversineKm(curLat, curLng, a.lat, a.lng) -
        haversineKm(curLat, curLng, b.lat, b.lng)
    );
    const chosen = candidates[0];
    if (!chosen) break;
    totalKm += haversineKm(curLat, curLng, chosen.lat, chosen.lng);
    curLat = chosen.lat;
    curLng = chosen.lng;
    if (chosen.type === 'pickup') donePickups.add(chosen.orderId);
    else doneDeliveries.add(chosen.orderId);
    seq.push(chosen);
  }

  return { stops: seq, totalKm: Number(totalKm.toFixed(2)) };
}

export function formatDurationMinutes(seconds: number | null | undefined): string {
  const sec = Number(seconds || 0);
  if (!Number.isFinite(sec) || sec <= 0) return '1 min';
  const totalMin = Math.max(1, Math.round(sec / 60));
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}min` : `${h}h`;
}

function hasVerifiedStopCoords(stop: RouteStop): boolean {
  if (stop.coordsVerified === false) return false;
  return !isFakeOrPlaceholderCoord(
    stop.lat,
    stop.lng,
    stop.neighborhood,
    Boolean(stop.address?.trim())
  );
}

function getStopGoogleMapsTarget(stop: RouteStop): string {
  if (hasVerifiedStopCoords(stop)) {
    return `${stop.lat},${stop.lng}`;
  }
  return formatStopAddressForGps(stop.address, stop.neighborhood, stop.city);
}

/**
 * Builds an official Google Maps multi-stop Directions URL containing ALL optimized stops
 * (up to 10 unique stops per URL: 9 intermediate waypoints + 1 final destination).
 * Uses exact verified lat,lng when available and falls back to full formatted address
 * if coordinates are unverified — NEVER passes fake placeholder coordinates!
 */
export function buildMultiStopGoogleMapsUrl(stops: RouteStop[]): {
  url: string;
  loadedStopsCount: number;
  overflowStops: RouteStop[];
} {
  const uniquePoints: RouteStop[] = [];
  for (const s of stops) {
    const prev = uniquePoints[uniquePoints.length - 1];
    if (prev) {
      const bothVerified = hasVerifiedStopCoords(prev) && hasVerifiedStopCoords(s);
      if (bothVerified && haversineKm(prev.lat, prev.lng, s.lat, s.lng) < 0.025) {
        continue;
      }
      if (!bothVerified && getStopGoogleMapsTarget(prev).toLowerCase() === getStopGoogleMapsTarget(s).toLowerCase()) {
        continue;
      }
    }
    uniquePoints.push(s);
  }

  if (uniquePoints.length === 0) {
    return { url: '', loadedStopsCount: 0, overflowStops: [] };
  }

  // Google Maps supports up to 9 intermediate waypoints + 1 destination = 10 stops per route
  const MAX_GMAPS_STOPS = 10;
  const batch = uniquePoints.slice(0, MAX_GMAPS_STOPS);
  const overflowStops = uniquePoints.slice(MAX_GMAPS_STOPS);

  const destination = batch[batch.length - 1];
  const waypoints = batch.slice(0, -1);

  const params = new URLSearchParams();
  params.set('api', '1');
  params.set('destination', getStopGoogleMapsTarget(destination));
  if (waypoints.length > 0) {
    params.set('waypoints', waypoints.map((w) => getStopGoogleMapsTarget(w)).join('|'));
  }
  params.set('travelmode', 'driving');
  if (waypoints.length === 0) {
    params.set('dir_action', 'navigate');
  }

  return {
    url: `https://www.google.com/maps/dir/?${params.toString()}`,
    loadedStopsCount: batch.length,
    overflowStops,
  };
}

export function buildSingleStopGoogleMapsUrl(stop: RouteStop): string {
  if (hasVerifiedStopCoords(stop)) {
    return `https://www.google.com/maps/dir/?api=1&destination=${stop.lat},${stop.lng}&travelmode=driving&dir_action=navigate`;
  }
  const q = encodeURIComponent(formatStopAddressForGps(stop.address, stop.neighborhood, stop.city));
  return `https://www.google.com/maps/dir/?api=1&destination=${q}&travelmode=driving&dir_action=navigate`;
}

export function buildSingleStopWazeUrl(stop: RouteStop): string {
  if (hasVerifiedStopCoords(stop)) {
    return `https://waze.com/ul?ll=${stop.lat},${stop.lng}&navigate=yes`;
  }
  const q = encodeURIComponent(formatStopAddressForGps(stop.address, stop.neighborhood, stop.city));
  return `https://waze.com/ul?q=${q}&navigate=yes`;
}

