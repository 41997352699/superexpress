import { useEffect, useState } from 'react';
import { Check, Clock, MapPin, Navigation, Phone, RefreshCw, Truck } from 'lucide-react';
import OsmMap from './OsmMap';
import { formatDateTime } from '../utils/geo';
import { resolveApiUrl } from '../utils/nativeBridge';
import brandLogo from '../assets/images/brand_express_logo_1795625096035.jpg';

interface PublicTrackData {
  company_name: string;
  company_phone: string;
  order_code: string;
  status: 'waiting' | 'accepted' | 'collected' | 'in_transit' | 'delivered' | 'cancelled';
  has_return: boolean;
  is_full: boolean;
  pickup_neighborhood: string;
  pickup_city: string;
  pickup_lat: number | null;
  pickup_lng: number | null;
  delivery_neighborhood: string;
  delivery_city: string;
  delivery_lat: number | null;
  delivery_lng: number | null;
  extra_stops: Array<{
    id: string;
    type: 'pickup' | 'delivery';
    neighborhood: string;
    city: string;
    completed_at: string | null;
  }>;
  courier: {
    first_name: string;
    plate: string;
    vehicle_model: string;
    lat: number | null;
    lng: number | null;
  } | null;
  receiver_name: string | null;
  created_at: string;
  accepted_at: string | null;
  arrived_at: string | null;
  collected_at: string | null;
  started_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
}

const STATUS_LABELS: Record<PublicTrackData['status'], { label: string; color: string }> = {
  waiting: { label: 'Aguardando motoboy', color: 'bg-amber-500 text-zinc-950' },
  accepted: { label: 'Motoboy a caminho da coleta', color: 'bg-blue-600 text-white' },
  collected: { label: 'Pedido coletado', color: 'bg-indigo-600 text-white' },
  in_transit: { label: 'Em rota de entrega', color: 'bg-purple-700 text-white' },
  delivered: { label: 'Entregue com sucesso', color: 'bg-emerald-600 text-white' },
  cancelled: { label: 'Corrida cancelada', color: 'bg-red-600 text-white' },
};

const STEPS: Array<{ key: PublicTrackData['status']; label: string }> = [
  { key: 'waiting', label: 'Criada' },
  { key: 'accepted', label: 'Aceita' },
  { key: 'collected', label: 'Coletada' },
  { key: 'in_transit', label: 'Em rota' },
  { key: 'delivered', label: 'Entregue' },
];

export default function PublicTrackView({ token }: { token: string }) {
  const [data, setData] = useState<PublicTrackData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState<string>('');

  async function fetchTrack(silent = false) {
    if (!silent) setLoading(true);
    try {
      const res = await fetch(resolveApiUrl(`/api/public/track/${encodeURIComponent(token)}`), {
        cache: 'no-store',
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error || 'Link de rastreamento não encontrado.');
        setData(null);
      } else {
        setData(json);
        setError('');
        setLastUpdated(new Date().toLocaleTimeString('pt-BR'));
      }
    } catch {
      if (!silent) setError('Sem conexão para consultar o rastreamento. Tente novamente.');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    fetchTrack(false);
    const id = window.setInterval(() => fetchTrack(true), 4000);

    let es: EventSource | null = null;
    try {
      es = new EventSource(resolveApiUrl(`/api/public/track/${encodeURIComponent(token)}/events`));
      es.addEventListener('courier_location', (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data);
          if (typeof payload?.lat === 'number' && typeof payload?.lng === 'number') {
            setData((prev) => {
              if (!prev) return prev;
              const isAct = ['accepted', 'collected', 'in_transit'].includes(prev.status);
              if (!isAct) return prev;
              return {
                ...prev,
                courier: prev.courier
                  ? { ...prev.courier, lat: payload.lat, lng: payload.lng }
                  : { first_name: 'Motoboy', plate: '', vehicle_model: '', lat: payload.lat, lng: payload.lng },
              };
            });
            setLastUpdated(new Date().toLocaleTimeString('pt-BR'));
          }
        } catch {
          // ignore
        }
      });
      es.addEventListener('order_updated', () => {
        fetchTrack(true);
      });
    } catch {
      // fallback polling remains active
    }

    return () => {
      window.clearInterval(id);
      es?.close();
    };
  }, [token]);

  const currentStepIdx = data
    ? STEPS.findIndex((s) => s.key === data.status)
    : -1;
  const phoneDigits = (data?.company_phone || '').replace(/\D/g, '');
  const isActive = data && ['accepted', 'collected', 'in_transit'].includes(data.status);

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      <header className="bg-zinc-950 text-white border-b border-zinc-800 px-4 py-3.5">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={brandLogo}
              alt="Logo"
              className="w-8 h-8 rounded-lg object-cover border border-orange-500/60 shrink-0"
            />
            <div className="min-w-0">
              <div className="font-display font-extrabold text-base leading-tight truncate">
                {data?.company_name || 'Rastreamento ao Vivo'}
              </div>
              <div className="text-[11px] text-orange-300 font-medium">
                Acompanhamento em tempo real
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => fetchTrack(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-700 hover:bg-zinc-800 text-xs font-semibold shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-6 space-y-4">
        {loading && !data ? (
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-10 text-center space-y-3">
            <div className="w-8 h-8 mx-auto rounded-full border-4 border-orange-500 border-t-transparent animate-spin" />
            <div className="text-sm text-zinc-500">Carregando rastreamento da entrega...</div>
          </div>
        ) : error || !data ? (
          <div className="bg-white dark:bg-zinc-900 border border-red-300 dark:border-red-800 rounded-2xl p-8 text-center space-y-3">
            <div className="font-display text-lg font-bold text-red-600 dark:text-red-400">
              Rastreamento indisponível
            </div>
            <p className="text-sm text-zinc-600 dark:text-zinc-300">{error}</p>
            <a
              href="/"
              className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold"
            >
              Ir para o início
            </a>
          </div>
        ) : (
          <>
            {/* Status card */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs text-zinc-500">Código da corrida</div>
                  <div className="font-mono text-2xl font-black text-purple-900 dark:text-purple-300">
                    {data.order_code}
                  </div>
                </div>
                <span
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold ${
                    STATUS_LABELS[data.status].color
                  }`}
                >
                  {STATUS_LABELS[data.status].label}
                </span>
              </div>

              {data.status !== 'cancelled' && (
                <div className="grid grid-cols-5 gap-1.5 pt-1">
                  {STEPS.map((st, idx) => {
                    const done = currentStepIdx >= idx;
                    return (
                      <div key={st.key} className="text-center space-y-1">
                        <div
                          className={`h-2 rounded-full transition-colors ${
                            done ? 'bg-emerald-500' : 'bg-zinc-200 dark:bg-zinc-800'
                          }`}
                        />
                        <div
                          className={`text-[10px] font-bold ${
                            done
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-zinc-400'
                          }`}
                        >
                          {st.label}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {lastUpdated && (
                <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
                  <Clock className="w-3 h-3" />
                  Atualizado ao vivo às {lastUpdated}
                </div>
              )}
            </div>

            {/* Live map when coordinates exist */}
            {data.pickup_lat != null && data.delivery_lat != null && (
              <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-3 shadow-sm">
                <OsmMap
                  mode="route"
                  hasCourierPos={Boolean(isActive && data.courier?.lat != null && data.courier?.lng != null)}
                  activeLeg={data.status === 'accepted' ? 'pickup' : 'delivery'}
                  courierLat={
                    isActive && data.courier?.lat != null ? data.courier.lat : data.pickup_lat
                  }
                  courierLng={
                    isActive && data.courier?.lng != null
                      ? data.courier.lng
                      : data.pickup_lng ?? -49.27
                  }
                  stops={[
                    {
                      orderId: 0,
                      orderCode: data.order_code,
                      type: 'pickup',
                      address: data.pickup_neighborhood || 'Coleta',
                      neighborhood: data.pickup_neighborhood,
                      city: data.pickup_city,
                      lat: data.pickup_lat,
                      lng: data.pickup_lng ?? -49.27,
                      isFull: data.is_full,
                      clientName: 'Retirada',
                    },
                    {
                      orderId: 0,
                      orderCode: data.order_code,
                      type: 'delivery',
                      address: data.delivery_neighborhood || 'Entrega',
                      neighborhood: data.delivery_neighborhood,
                      city: data.delivery_city,
                      lat: data.delivery_lat,
                      lng: data.delivery_lng ?? -49.28,
                      isFull: data.is_full,
                      clientName: 'Entrega',
                    },
                  ]}
                  heightClass="h-60"
                />
              </div>
            )}

            {/* Route summary (neighborhoods only for privacy) */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-3 shadow-sm">
              <div className="flex items-start gap-2.5">
                <MapPin className="w-4 h-4 text-orange-600 mt-0.5 shrink-0" />
                <div>
                  <div className="text-[11px] font-bold uppercase text-orange-700 dark:text-orange-400">
                    Retirada (Coleta)
                  </div>
                  <div className="font-bold text-sm">
                    {data.pickup_neighborhood || 'Região de coleta'} — {data.pickup_city}
                  </div>
                </div>
              </div>

              {data.extra_stops.length > 0 && (
                <div className="pl-6 space-y-1.5 border-l-2 border-dashed border-zinc-300 dark:border-zinc-700 ml-2">
                  {data.extra_stops.map((s, idx) => (
                    <div key={s.id} className="flex items-center justify-between gap-2 text-xs">
                      <span>
                        <strong className="text-purple-700 dark:text-purple-300">
                          Parada {idx + 1} ({s.type === 'pickup' ? 'Coleta' : 'Entrega'}):
                        </strong>{' '}
                        {s.neighborhood || s.city}
                      </span>
                      {s.completed_at && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-bold text-[10px]">
                          <Check className="w-2.5 h-2.5" /> Concluída
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-start gap-2.5">
                <Navigation className="w-4 h-4 text-purple-600 mt-0.5 shrink-0" />
                <div>
                  <div className="text-[11px] font-bold uppercase text-purple-700 dark:text-purple-300">
                    Entrega
                  </div>
                  <div className="font-bold text-sm">
                    {data.delivery_neighborhood || 'Região de entrega'} — {data.delivery_city}
                  </div>
                </div>
              </div>

              {data.courier && (
                <div className="pt-3 border-t border-zinc-100 dark:border-zinc-800 flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-orange-100 dark:bg-orange-950 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0">
                    <Truck className="w-4 h-4" />
                  </div>
                  <div className="text-xs">
                    <div className="font-bold text-sm text-zinc-900 dark:text-white">
                      Motoboy: {data.courier.first_name}
                    </div>
                    <div className="text-zinc-500">
                      {[data.courier.vehicle_model, data.courier.plate].filter(Boolean).join(' · ') ||
                        'Em deslocamento'}
                    </div>
                  </div>
                </div>
              )}

              {data.status === 'delivered' && (
                <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-3.5 text-xs text-emerald-900 dark:text-emerald-200 space-y-1">
                  <div className="font-extrabold text-sm flex items-center gap-1.5">
                    <Check className="w-4 h-4" />
                    Entrega concluída!
                  </div>
                  {data.receiver_name && (
                    <div>
                      Recebido por: <strong>{data.receiver_name}</strong>
                    </div>
                  )}
                  {data.delivered_at && <div>Em: {formatDateTime(data.delivered_at)}</div>}
                </div>
              )}
            </div>

            {phoneDigits && (
              <div className="flex flex-wrap gap-2 justify-center">
                <a
                  href={`https://wa.me/55${phoneDigits.replace(/^55/, '')}?text=${encodeURIComponent(
                    `Olá! Gostaria de falar sobre a corrida ${data.order_code}.`
                  )}`}
                  target="superexpress_whatsapp"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                >
                  <Phone className="w-4 h-4" />
                  Falar com a Central no WhatsApp
                </a>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
