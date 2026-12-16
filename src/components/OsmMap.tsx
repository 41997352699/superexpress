import { useEffect, useRef } from 'react';
import L from 'leaflet';
import type { Order, RouteStop, UserProfile } from '../types';

export interface OsmPinPickerProps {
  mode: 'picker';
  lat: number;
  lng: number;
  onMovePin: (lat: number, lng: number) => void;
  heightClass?: string;
}

export interface OsmLiveMapProps {
  mode: 'live';
  couriers: UserProfile[];
  orders: Order[];
  heightClass?: string;
  focusCourierId?: number | null;
  focusNonce?: number;
  fitAllNonce?: number;
}

export interface OsmRouteMapProps {
  mode: 'route';
  courierLat: number;
  courierLng: number;
  hasCourierPos?: boolean;
  activeLeg?: 'pickup' | 'delivery';
  stops: RouteStop[];
  routePolyline?: [number, number][];
  heightClass?: string;
}

export interface OsmPreviewMapProps {
  mode: 'preview';
  pickupLat?: number | null;
  pickupLng?: number | null;
  pickupLabel?: string;
  deliveryLat?: number | null;
  deliveryLng?: number | null;
  deliveryLabel?: string;
  activePin?: 'pickup' | 'delivery';
  fitKey?: string;
  onMovePickup?: (lat: number, lng: number) => void;
  onMoveDelivery?: (lat: number, lng: number) => void;
  heightClass?: string;
}

type OsmMapProps = OsmPinPickerProps | OsmLiveMapProps | OsmRouteMapProps | OsmPreviewMapProps;

interface AnimatedMarkerEntry {
  marker: L.Marker;
  isOnline: boolean;
  popupHtml: string;
  targetLat: number;
  targetLng: number;
  rafId: number | null;
}

function quickDistMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * 111_320;
  const dLng = (lng2 - lng1) * 111_320 * Math.cos(((lat1 + lat2) / 2) * rad);
  return Math.hypot(dLat, dLng);
}

function cancelEntryAnimation(entry: AnimatedMarkerEntry) {
  if (entry.rafId != null) {
    window.cancelAnimationFrame(entry.rafId);
    entry.rafId = null;
  }
}

function animateMarkerTo(
  entry: AnimatedMarkerEntry,
  targetLat: number,
  targetLng: number,
  durationMs = 850,
  onStep?: (lat: number, lng: number) => void
) {
  if (
    Math.abs(entry.targetLat - targetLat) < 1e-7 &&
    Math.abs(entry.targetLng - targetLng) < 1e-7
  ) {
    return;
  }
  entry.targetLat = targetLat;
  entry.targetLng = targetLng;
  cancelEntryAnimation(entry);

  const cur = entry.marker.getLatLng();
  const startLat = cur.lat;
  const startLng = cur.lng;
  const distM = quickDistMeters(startLat, startLng, targetLat, targetLng);

  // Snap instantaneously for sub-half-meter jitter or very large teleports (> 5km)
  if (distM < 0.4 || distM > 5000 || typeof window === 'undefined' || !window.requestAnimationFrame) {
    entry.marker.setLatLng([targetLat, targetLng]);
    onStep?.(targetLat, targetLng);
    return;
  }

  const startTime = performance.now();
  const step = (now: number) => {
    const rawT = Math.min(1, (now - startTime) / durationMs);
    // Smooth ease-out cubic so movement glides naturally without abrupt jumps
    const eased = 1 - Math.pow(1 - rawT, 3);
    const lat = startLat + (targetLat - startLat) * eased;
    const lng = startLng + (targetLng - startLng) * eased;
    entry.marker.setLatLng([lat, lng]);
    onStep?.(lat, lng);
    if (rawT < 1) {
      entry.rafId = window.requestAnimationFrame(step);
    } else {
      entry.rafId = null;
      entry.marker.setLatLng([targetLat, targetLng]);
      onStep?.(targetLat, targetLng);
    }
  };
  entry.rafId = window.requestAnimationFrame(step);
}

function makePinIcon(color: string, label?: string) {
  const html = label
    ? `<div style="display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:9999px;background:${color};color:#fff;font-weight:700;font-size:12px;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.35);">${label}</div>`
    : `<div style="width:20px;height:20px;border-radius:9999px;background:${color};border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.4);"></div>`;
  return L.divIcon({
    html,
    className: '',
    iconSize: label ? [28, 28] : [20, 20],
    iconAnchor: label ? [14, 14] : [10, 10],
  });
}

function makeMotoIcon(isOnline: boolean) {
  if (isOnline) {
    const html = `<div style="display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9999px;background:#2563eb;border:2.5px solid #ffffff;box-shadow:0 0 0 3px rgba(37,99,235,0.28), 0 3px 10px rgba(0,0,0,0.45);font-size:20px;line-height:1;">🛵</div>`;
    return L.divIcon({
      html,
      className: '',
      iconSize: [36, 36],
      iconAnchor: [18, 18],
      popupAnchor: [0, -18],
      tooltipAnchor: [0, -18],
    });
  }
  // Offline: completely white circle
  const html = `<div style="width:24px;height:24px;border-radius:9999px;background:#ffffff;border:1.5px solid #e4e4e7;box-shadow:0 2px 8px rgba(0,0,0,0.42);"></div>`;
  return L.divIcon({
    html,
    className: '',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -12],
    tooltipAnchor: [0, -12],
  });
}

function formatCourierLocTime(iso?: string | null): { clock: string; ageLabel: string; isStale: boolean } {
  if (!iso) return { clock: 'Aguardando sinal GPS', ageLabel: '', isStale: true };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { clock: 'Aguardando sinal GPS', ageLabel: '', isStale: true };
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const clock = sameDay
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
  const diffSec = Math.max(0, Math.round((now.getTime() - d.getTime()) / 1000));
  const ageLabel =
    diffSec < 6
      ? 'Agora mesmo'
      : diffSec < 60
      ? `há ${diffSec}s`
      : diffSec < 3600
      ? `há ${Math.round(diffSec / 60)}min`
      : `há ${Math.round(diffSec / 3600)}h`;
  return { clock, ageLabel, isStale: diffSec > 300 };
}

function makeBadgePinIcon(color: string, text: string) {
  const html = `<div style="width:120px;height:36px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;pointer-events:none;">
    <div style="pointer-events:auto;display:inline-flex;align-items:center;gap:4px;padding:4px 9px;border-radius:9999px;background:${color};color:#ffffff;font-weight:800;font-size:11px;letter-spacing:0.03em;line-height:1.1;white-space:nowrap;border:2px solid #ffffff;box-shadow:0 3px 10px rgba(0,0,0,0.4);">${text}</div>
    <div style="width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:7px solid #ffffff;margin-top:-1px;filter:drop-shadow(0 2px 2px rgba(0,0,0,0.25));"></div>
  </div>`;
  return L.divIcon({
    html,
    className: '',
    iconSize: [120, 36],
    iconAnchor: [60, 36],
    popupAnchor: [0, -34],
    tooltipAnchor: [0, -36],
  });
}

export default function OsmMap(props: OsmMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const courierLayerRef = useRef<L.LayerGroup | null>(null);
  const courierMarkersRef = useRef<Map<number, AnimatedMarkerEntry>>(new Map());
  const routeCourierEntryRef = useRef<AnimatedMarkerEntry | null>(null);
  const routeFallbackLineRef = useRef<L.Polyline | null>(null);
  const lastFitKeyRef = useRef<string | null>(null);
  const lastFocusNonceRef = useRef<number>(0);
  const lastFitAllNonceRef = useRef<number>(0);
  const lastRenderSigRef = useRef<string | null>(null);
  const lastLiveOrdersSigRef = useRef<string | null>(null);
  const lastRouteStaticSigRef = useRef<string | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const initialCenter: [number, number] =
      props.mode === 'picker'
        ? [props.lat, props.lng]
        : props.mode === 'route'
        ? props.hasCourierPos === false && props.stops.length > 0
          ? [props.stops[0].lat, props.stops[0].lng]
          : [props.courierLat, props.courierLng]
        : props.mode === 'preview' && props.pickupLat != null && props.pickupLng != null
        ? [props.pickupLat, props.pickupLng]
        : props.mode === 'preview' && props.deliveryLat != null && props.deliveryLng != null
        ? [props.deliveryLat, props.deliveryLng]
        : [-25.4372, -49.27];

    const map = L.map(containerRef.current, {
      center: initialCenter,
      zoom: props.mode === 'picker' || props.mode === 'preview' ? 16 : 13,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    const courierGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;
    courierLayerRef.current = courierGroup;

    // Ensure tiles size properly inside tabs/modals and when rotating device
    const refreshSize = () => {
      map.invalidateSize({ animate: false });
    };
    const initTimer = window.setTimeout(refreshSize, 150);
    let orientTimer: number | null = null;
    const handleOrientation = () => {
      if (orientTimer != null) window.clearTimeout(orientTimer);
      orientTimer = window.setTimeout(refreshSize, 220);
    };
    window.addEventListener('resize', refreshSize);
    window.addEventListener('orientationchange', handleOrientation);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      ro = new ResizeObserver(refreshSize);
      ro.observe(containerRef.current);
    }

    return () => {
      window.clearTimeout(initTimer);
      if (orientTimer != null) window.clearTimeout(orientTimer);
      window.removeEventListener('resize', refreshSize);
      window.removeEventListener('orientationchange', handleOrientation);
      ro?.disconnect();
      for (const entry of courierMarkersRef.current.values()) {
        cancelEntryAnimation(entry);
      }
      courierMarkersRef.current.clear();
      if (routeCourierEntryRef.current) {
        cancelEntryAnimation(routeCourierEntryRef.current);
        routeCourierEntryRef.current = null;
      }
      routeFallbackLineRef.current = null;
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
      courierLayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    const courierGroup = courierLayerRef.current;
    if (!map || !group || !courierGroup) return;

    // Helper to clean persistent animated layers if switching away from live/route
    const clearLiveCouriers = () => {
      if (courierMarkersRef.current.size > 0) {
        for (const entry of courierMarkersRef.current.values()) {
          cancelEntryAnimation(entry);
          courierGroup.removeLayer(entry.marker);
        }
        courierMarkersRef.current.clear();
      }
      lastLiveOrdersSigRef.current = null;
    };

    const clearRouteCourier = () => {
      if (routeCourierEntryRef.current) {
        cancelEntryAnimation(routeCourierEntryRef.current);
        courierGroup.removeLayer(routeCourierEntryRef.current.marker);
        routeCourierEntryRef.current = null;
      }
      if (routeFallbackLineRef.current) {
        courierGroup.removeLayer(routeFallbackLineRef.current);
        routeFallbackLineRef.current = null;
      }
      lastRouteStaticSigRef.current = null;
    };

    if (props.mode === 'live') {
      clearRouteCourier();
      map.off('click');

      // 1. Rebuild static orders layer ONLY when active orders change (never wiped by GPS ticks)
      const activeOrders = props.orders.filter(
        (o) => o.status !== 'delivered' && o.status !== 'cancelled'
      );
      const ordersSig = activeOrders
        .map(
          (o) =>
            `${o.id}:${o.status}:${o.is_full}:${o.pickup_lat ?? ''},${o.pickup_lng ?? ''}:${o.delivery_lat ?? ''},${o.delivery_lng ?? ''}`
        )
        .join(';');

      if (lastLiveOrdersSigRef.current !== ordersSig) {
        lastLiveOrdersSigRef.current = ordersSig;
        group.clearLayers();

        for (const o of activeOrders) {
          if (o.pickup_lat != null && o.pickup_lng != null) {
            L.marker([o.pickup_lat, o.pickup_lng], {
              icon: makeBadgePinIcon('#ea580c', '👤 CLIENTE'),
              zIndexOffset: 300,
            })
              .addTo(group)
              .bindPopup(
                `<strong>👤 CLIENTE · ${o.client_name || o.order_code}</strong><br/>${o.order_code} · ${o.pickup_address}`
              );
          }
          if (o.delivery_lat != null && o.delivery_lng != null) {
            L.marker([o.delivery_lat, o.delivery_lng], {
              icon: makeBadgePinIcon('#7c3aed', 'ENTREGA'),
              zIndexOffset: 350,
            })
              .addTo(group)
              .bindPopup(`<strong>ENTREGA · ${o.order_code}</strong><br/>${o.delivery_address}`);
          }
          if (
            o.pickup_lat != null &&
            o.pickup_lng != null &&
            o.delivery_lat != null &&
            o.delivery_lng != null
          ) {
            L.polyline(
              [
                [o.pickup_lat, o.pickup_lng],
                [o.delivery_lat, o.delivery_lng],
              ],
              { color: o.is_full === 1 ? '#7c3aed' : '#ea580c', weight: 3, dashArray: '6 4' }
            ).addTo(group);
          }
        }
      }

      // 2. Smoothly upsert & glide courier markers without clearing layers or closing popups
      const seenIds = new Set<number>();
      const boundsPoints: [number, number][] = [];

      for (const c of props.couriers) {
        const latNum = c.lat == null ? NaN : Number(c.lat);
        const lngNum = c.lng == null ? NaN : Number(c.lng);
        if (
          !c.location_updated_at ||
          !Number.isFinite(latNum) ||
          !Number.isFinite(lngNum) ||
          (latNum === 0 && lngNum === 0)
        ) {
          continue;
        }
        seenIds.add(c.id);
        boundsPoints.push([latNum, lngNum]);

        const isOnline = Number(c.is_online) === 1;
        const locInfo = formatCourierLocTime(c.location_updated_at);
        const ageColor = locInfo.isStale ? '#dc2626' : '#059669';
        const popupHtml = `<strong>${isOnline ? '🔵' : '⚪'} ${c.full_name}</strong><br/>${
          isOnline ? 'Online' : 'Off-line (De folga)'
        } · ${c.plate || 'Moto'}<br/><span style="font-size:11px;color:#52525b;">Última pos. recebida: <strong>${locInfo.clock}</strong>${
          locInfo.ageLabel
            ? ` <span style="color:${ageColor};font-weight:700;">(${locInfo.ageLabel})</span>`
            : ''
        }</span>`;

        const existing = courierMarkersRef.current.get(c.id);
        if (!existing) {
          const marker = L.marker([latNum, lngNum], {
            icon: makeMotoIcon(isOnline),
            zIndexOffset: isOnline ? 650 : 450,
          }).addTo(courierGroup);
          marker.bindPopup(popupHtml);
          marker.bindTooltip(`${c.full_name} · ${locInfo.clock}`, {
            direction: 'top',
            opacity: 0.92,
          });
          courierMarkersRef.current.set(c.id, {
            marker,
            isOnline,
            popupHtml,
            targetLat: latNum,
            targetLng: lngNum,
            rafId: null,
          });
        } else {
          if (existing.isOnline !== isOnline) {
            existing.isOnline = isOnline;
            existing.marker.setIcon(makeMotoIcon(isOnline));
            existing.marker.setZIndexOffset(isOnline ? 650 : 450);
          }
          if (existing.popupHtml !== popupHtml) {
            existing.popupHtml = popupHtml;
            existing.marker.setPopupContent(popupHtml);
            existing.marker.setTooltipContent(`${c.full_name} · ${locInfo.clock}`);
          }
          animateMarkerTo(existing, latNum, lngNum, 950);
        }
      }

      for (const [cid, entry] of courierMarkersRef.current.entries()) {
        if (!seenIds.has(cid)) {
          cancelEntryAnimation(entry);
          courierGroup.removeLayer(entry.marker);
          courierMarkersRef.current.delete(cid);
        }
      }

      for (const o of activeOrders) {
        if (o.pickup_lat != null && o.pickup_lng != null) {
          boundsPoints.push([o.pickup_lat, o.pickup_lng]);
        }
        if (o.delivery_lat != null && o.delivery_lng != null) {
          boundsPoints.push([o.delivery_lat, o.delivery_lng]);
        }
      }

      const fitAllNonce = props.fitAllNonce ?? 0;
      const shouldInitialFit = lastFitKeyRef.current !== 'live-initialized' && boundsPoints.length > 0;
      const shouldExplicitFit = fitAllNonce > lastFitAllNonceRef.current && boundsPoints.length > 0;

      if (shouldInitialFit || shouldExplicitFit) {
        lastFitKeyRef.current = 'live-initialized';
        lastFitAllNonceRef.current = fitAllNonce;
        map.fitBounds(L.latLngBounds(boundsPoints), { padding: [36, 36], maxZoom: 15 });
      }

      const focusNonce = props.focusNonce ?? 0;
      if (props.focusCourierId != null && focusNonce > lastFocusNonceRef.current) {
        lastFocusNonceRef.current = focusNonce;
        const entry = courierMarkersRef.current.get(props.focusCourierId);
        if (entry) {
          const pos = entry.marker.getLatLng();
          map.flyTo([pos.lat, pos.lng], Math.max(map.getZoom(), 15), { duration: 0.55 });
          entry.marker.openPopup();
        }
      }
      return;
    }

    if (props.mode === 'route') {
      clearLiveCouriers();
      map.off('click');

      const routeCourierLat = Number(props.courierLat);
      const routeCourierLng = Number(props.courierLng);
      const showCourier =
        props.hasCourierPos !== false &&
        Number.isFinite(routeCourierLat) &&
        Number.isFinite(routeCourierLng) &&
        !(routeCourierLat === 0 && routeCourierLng === 0);
      const hasRoadPolyline = Boolean(props.routePolyline && props.routePolyline.length >= 2);

      // 1. Rebuild static stop pins & road polyline ONLY when stops or road polyline change
      const staticSig = `route-static|${props.activeLeg ?? ''}|${
        hasRoadPolyline ? `${props.routePolyline!.length}:${props.routePolyline![0]?.[0]}` : 'no-road'
      }|${props.stops
        .map((s) => `${s.orderId}-${s.type}-${s.isReturn ? 'ret' : ''}-${s.lat}-${s.lng}-${s.address}`)
        .join(';')}`;

      if (lastRouteStaticSigRef.current !== staticSig) {
        lastRouteStaticSigRef.current = staticSig;
        group.clearLayers();

        const showStepNum = props.stops.length > 2;
        props.stops.forEach((s, idx) => {
          const isPickup = s.type === 'pickup';
          const isReturn = Boolean(s.isReturn);
          const pinLabel = isReturn
            ? `${idx + 1} · RETORNO`
            : isPickup
            ? showStepNum
              ? `${idx + 1} · CLIENTE`
              : '👤 CLIENTE'
            : showStepNum
            ? `${idx + 1} · ENTREGA`
            : 'ENTREGA';
          const pinColor = isReturn ? '#0284c7' : isPickup ? '#ea580c' : '#7c3aed';
          L.marker([s.lat, s.lng], {
            icon: makeBadgePinIcon(pinColor, pinLabel),
            zIndexOffset: isPickup ? 300 : 350,
          })
            .addTo(group)
            .bindPopup(
              `<strong>${idx + 1}. ${
                isReturn
                  ? '↩️ RETORNO À COLETA'
                  : isPickup
                  ? '👤 CLIENTE (Coleta)'
                  : 'ENTREGA'
              } (${s.orderCode})</strong><br/>${s.address}${s.neighborhood ? `, ${s.neighborhood}` : ''}`
            );
        });

        if (hasRoadPolyline) {
          L.polyline(props.routePolyline!, {
            color: '#2563eb',
            weight: 5,
            opacity: 0.9,
          }).addTo(group);
        }
      }

      // 2. Smoothly glide courier marker & fallback line without wiping stops
      const computeFallbackLine = (cLat: number, cLng: number): [number, number][] => {
        if (hasRoadPolyline) return [];
        if (props.activeLeg === 'delivery' && showCourier) {
          const deliveryStops = props.stops.filter((s) => s.type !== 'pickup');
          if (deliveryStops.length > 0) {
            return [[cLat, cLng], ...deliveryStops.map((s): [number, number] => [s.lat, s.lng])];
          }
        }
        const pts: [number, number][] = showCourier ? [[cLat, cLng]] : [];
        props.stops.forEach((s) => pts.push([s.lat, s.lng]));
        return pts;
      };

      const syncFallbackLine = (cLat: number, cLng: number) => {
        const linePts = computeFallbackLine(cLat, cLng);
        if (linePts.length > 1) {
          if (!routeFallbackLineRef.current) {
            routeFallbackLineRef.current = L.polyline(linePts, {
              color: '#18181b',
              weight: 4,
            }).addTo(courierGroup);
          } else {
            routeFallbackLineRef.current.setLatLngs(linePts);
          }
        } else if (routeFallbackLineRef.current) {
          courierGroup.removeLayer(routeFallbackLineRef.current);
          routeFallbackLineRef.current = null;
        }
      };

      if (showCourier) {
        if (!routeCourierEntryRef.current) {
          const marker = L.marker([routeCourierLat, routeCourierLng], {
            icon: makeMotoIcon(true),
            zIndexOffset: 650,
          })
            .addTo(courierGroup)
            .bindPopup('<strong>🛵 Motoboy em tempo real</strong>');
          routeCourierEntryRef.current = {
            marker,
            isOnline: true,
            popupHtml: '<strong>🛵 Motoboy em tempo real</strong>',
            targetLat: routeCourierLat,
            targetLng: routeCourierLng,
            rafId: null,
          };
          syncFallbackLine(routeCourierLat, routeCourierLng);
        } else {
          animateMarkerTo(
            routeCourierEntryRef.current,
            routeCourierLat,
            routeCourierLng,
            850,
            (lat, lng) => syncFallbackLine(lat, lng)
          );
          // Ensure fallback line updates immediately if stops/activeLeg changed even when courier stood still
          const cur = routeCourierEntryRef.current.marker.getLatLng();
          syncFallbackLine(cur.lat, cur.lng);
        }
      } else {
        if (routeCourierEntryRef.current) {
          cancelEntryAnimation(routeCourierEntryRef.current);
          courierGroup.removeLayer(routeCourierEntryRef.current.marker);
          routeCourierEntryRef.current = null;
        }
        syncFallbackLine(0, 0);
      }

      const fitPoints: [number, number][] = [
        ...(showCourier ? ([[routeCourierLat, routeCourierLng]] as [number, number][]) : []),
        ...props.stops.map((s): [number, number] => [s.lat, s.lng]),
      ];
      const routeFitKey = `${showCourier ? '1' : '0'}|${props.stops
        .map((s) => `${s.orderId}-${s.type}-${s.lat.toFixed(5)},${s.lng.toFixed(5)}`)
        .join(';')}`;
      if (fitPoints.length > 0 && lastFitKeyRef.current !== routeFitKey) {
        lastFitKeyRef.current = routeFitKey;
        if (fitPoints.length > 1) {
          map.fitBounds(L.latLngBounds(fitPoints), { padding: [36, 36], maxZoom: 15 });
        } else {
          map.setView(fitPoints[0], 15);
        }
      }
      return;
    }

    // Modes: picker | preview
    clearLiveCouriers();
    clearRouteCourier();

    const renderSig =
      props.mode === 'picker'
        ? `picker|${props.lat}|${props.lng}`
        : `preview|${props.pickupLat ?? ''}|${props.pickupLng ?? ''}|${props.pickupLabel ?? ''}|${props.deliveryLat ?? ''}|${props.deliveryLng ?? ''}|${props.deliveryLabel ?? ''}|${props.activePin ?? ''}|${props.fitKey ?? ''}`;

    if (lastRenderSigRef.current === renderSig) {
      return;
    }
    lastRenderSigRef.current = renderSig;

    group.clearLayers();
    map.off('click');

    if (props.mode === 'picker') {
      const marker = L.marker([props.lat, props.lng], {
        draggable: true,
        icon: makePinIcon('#ea580c'),
      }).addTo(group);

      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        props.onMovePin(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
      });

      map.on('click', (e: L.LeafletMouseEvent) => {
        props.onMovePin(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
      });

      map.setView([props.lat, props.lng], Math.max(map.getZoom(), 15));
      return;
    }

    if (props.mode === 'preview') {
      const pts: [number, number][] = [];
      const hasPickup =
        props.pickupLat != null &&
        props.pickupLng != null &&
        Number.isFinite(props.pickupLat) &&
        Number.isFinite(props.pickupLng);
      const hasDelivery =
        props.deliveryLat != null &&
        props.deliveryLng != null &&
        Number.isFinite(props.deliveryLat) &&
        Number.isFinite(props.deliveryLng);

      if (hasPickup) {
        const p: [number, number] = [props.pickupLat!, props.pickupLng!];
        pts.push(p);
        const pMarker = L.marker(p, {
          draggable: Boolean(props.onMovePickup),
          icon: makeBadgePinIcon('#059669', '👤 CLIENTE'),
          zIndexOffset: props.activePin === 'pickup' ? 500 : 100,
        }).addTo(group);
        pMarker.bindTooltip(props.pickupLabel || 'Cliente / Coleta (arraste para ajustar)', {
          direction: 'top',
          offset: [0, -34],
        });
        if (props.onMovePickup) {
          pMarker.on('dragend', () => {
            const pos = pMarker.getLatLng();
            props.onMovePickup?.(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
          });
        }
      }

      if (hasDelivery) {
        const d: [number, number] = [props.deliveryLat!, props.deliveryLng!];
        pts.push(d);
        const dMarker = L.marker(d, {
          draggable: Boolean(props.onMoveDelivery),
          icon: makeBadgePinIcon('#ea580c', 'ENTREGA'),
          zIndexOffset: props.activePin === 'delivery' ? 500 : 100,
        }).addTo(group);
        dMarker.bindTooltip(props.deliveryLabel || 'Ponto de Entrega (arraste para ajustar)', {
          direction: 'top',
          offset: [0, -34],
        });
        if (props.onMoveDelivery) {
          dMarker.on('dragend', () => {
            const pos = dMarker.getLatLng();
            props.onMoveDelivery?.(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
          });
        }
      }

      if (hasPickup && hasDelivery) {
        L.polyline(
          [
            [props.pickupLat!, props.pickupLng!],
            [props.deliveryLat!, props.deliveryLng!],
          ],
          { color: '#7c3aed', weight: 3, dashArray: '6 5' }
        ).addTo(group);
      }

      map.on('click', (e: L.LeafletMouseEvent) => {
        const lat = Number(e.latlng.lat.toFixed(6));
        const lng = Number(e.latlng.lng.toFixed(6));
        if (props.activePin === 'delivery' && props.onMoveDelivery) {
          props.onMoveDelivery(lat, lng);
        } else if (props.onMovePickup) {
          props.onMovePickup(lat, lng);
        } else if (props.onMoveDelivery) {
          props.onMoveDelivery(lat, lng);
        }
      });

      const currentFitKey = props.fitKey ?? `${hasPickup ? '1' : '0'}-${hasDelivery ? '1' : '0'}`;
      if (lastFitKeyRef.current !== currentFitKey && pts.length > 0) {
        lastFitKeyRef.current = currentFitKey;
        if (pts.length === 2) {
          map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 16 });
        } else {
          map.setView(pts[0], 16);
        }
      }
    }
  }, [props]);

  return (
    <div
      ref={containerRef}
      className={`w-full rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-hidden bg-zinc-100 dark:bg-zinc-900 ${
        props.heightClass || 'h-64'
      }`}
    />
  );
}
