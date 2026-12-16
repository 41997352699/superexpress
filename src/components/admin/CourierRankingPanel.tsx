import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  MessageSquare,
  Printer,
  Search,
  Star,
  Trophy,
  User,
  X,
} from 'lucide-react';
import { formatCurrency, formatDateTime } from '../../utils/geo';
import { exportRowsToCsv, printReportTable } from '../../utils/tableImportExport';
import SearchableSelect from '../SearchableSelect';
import type { Order, UserProfile } from '../../types';

interface CourierRankingPanelProps {
  couriers: UserProfile[];
  allUsers: UserProfile[];
  orders: Order[];
  companyName: string;
  onOpenPerson?: (person: UserProfile) => void;
}

interface RatingEntry {
  orderId: number;
  orderCode: string;
  stars: number;
  clientId: number | null;
  clientName: string;
  clientRegNumber: string;
  comment: string;
  tipAmount: number;
  ratedAt: string;
  deliveryNeighborhood: string;
}

interface CourierRankRow {
  courierId: number;
  courier: UserProfile | null;
  name: string;
  regNumber: string;
  plate: string;
  vehicleModel: string;
  photoData?: string;
  isOnline: boolean;
  totalStars: number;
  ratingCount: number;
  avgRating: number;
  starBreakdown: Record<1 | 2 | 3 | 4 | 5, number>;
  deliveredCount: number;
  acceptedCount: number;
  rejectedCount: number;
  acceptanceRate: number | null;
  refusalReasons: Array<{ orderCode: string; reason: string; createdAt: string }>;
  totalTips: number;
  ratings: RatingEntry[];
}

function normalizeText(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function StarRow({ rating, size = 'sm' }: { rating: number; size?: 'sm' | 'md' }) {
  const cls = size === 'md' ? 'w-4 h-4' : 'w-3.5 h-3.5';
  const rounded = Math.round(rating);
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${rating} estrelas`}>
      {[1, 2, 3, 4, 5].map((s) => (
        <Star
          key={s}
          className={`${cls} ${
            s <= rounded
              ? 'fill-amber-400 text-amber-400'
              : 'text-zinc-300 dark:text-zinc-700'
          }`}
        />
      ))}
    </span>
  );
}

export default function CourierRankingPanel({
  couriers,
  allUsers,
  orders,
  companyName,
  onOpenPerson,
}: CourierRankingPanelProps) {
  const [search, setSearch] = useState('');
  const [periodFilter, setPeriodFilter] = useState<'all' | 'today' | '7d' | '30d' | 'month'>('all');
  const [starFilter, setStarFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'avg' | 'total_stars' | 'count' | 'lowest'>('avg');
  const [expandedCouriers, setExpandedCouriers] = useState<Record<number, boolean>>({});

  const userById = useMemo(() => {
    const map = new Map<number, UserProfile>();
    for (const u of allUsers) {
      map.set(u.id, u);
    }
    return map;
  }, [allUsers]);

  const matchesPeriod = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const sevenDaysAgo = now.getTime() - 7 * 24 * 60 * 60 * 1000;
    const thirtyDaysAgo = now.getTime() - 30 * 24 * 60 * 60 * 1000;

    return (iso?: string | null): boolean => {
      if (periodFilter === 'all') return true;
      if (!iso) return false;
      const ts = new Date(iso).getTime();
      if (Number.isNaN(ts)) return false;
      if (periodFilter === 'today') return ts >= todayStart;
      if (periodFilter === '7d') return ts >= sevenDaysAgo;
      if (periodFilter === '30d') return ts >= thirtyDaysAgo;
      if (periodFilter === 'month') return ts >= monthStart;
      return true;
    };
  }, [periodFilter]);

  const rankingRows = useMemo<CourierRankRow[]>(() => {
    const map = new Map<number, CourierRankRow>();

    // Seed with all approved couriers so everyone is tracked even before their first rating
    for (const c of couriers) {
      map.set(c.id, {
        courierId: c.id,
        courier: c,
        name: c.full_name,
        regNumber: c.registration_number,
        plate: c.plate || '',
        vehicleModel: c.vehicle_model || '',
        photoData: c.photo_data,
        isOnline: c.is_online === 1,
        totalStars: 0,
        ratingCount: 0,
        avgRating: 0,
        starBreakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
        deliveredCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        acceptanceRate: null,
        refusalReasons: [],
        totalTips: 0,
        ratings: [],
      });
    }

    const ensureCourierRow = (cid: number, fallbackName?: string | null, fallbackPlate?: string | null): CourierRankRow | null => {
      if (map.has(cid)) return map.get(cid)!;
      const known = userById.get(cid) || null;
      if (!known && !fallbackName) return null;
      const created: CourierRankRow = {
        courierId: cid,
        courier: known,
        name: known?.full_name || fallbackName || `Motoboy #${cid}`,
        regNumber: known?.registration_number || '',
        plate: known?.plate || fallbackPlate || '',
        vehicleModel: known?.vehicle_model || '',
        photoData: known?.photo_data,
        isOnline: known?.is_online === 1,
        totalStars: 0,
        ratingCount: 0,
        avgRating: 0,
        starBreakdown: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
        deliveredCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        acceptanceRate: null,
        refusalReasons: [],
        totalTips: 0,
        ratings: [],
      };
      map.set(cid, created);
      return created;
    };

    for (const o of orders) {
      // Count refusals even when o.courier_id is null (open/wave orders)
      const reasonsArr = Array.isArray(o.rejection_reasons) ? o.rejection_reasons : [];
      const rejectedIdSet = new Set<number>();
      for (const r of reasonsArr) {
        const rcId = Number(r.courier_id);
        if (!Number.isInteger(rcId) || rcId <= 0) continue;
        if (!matchesPeriod(r.created_at || o.updated_at || o.created_at)) continue;
        rejectedIdSet.add(rcId);
        const rRow = ensureCourierRow(rcId, r.courier_name, null);
        if (rRow) {
          rRow.rejectedCount += 1;
          if (r.reason) {
            rRow.refusalReasons.push({
              orderCode: o.order_code,
              reason: r.reason,
              createdAt: r.created_at || o.updated_at || o.created_at,
            });
          }
        }
      }
      if (Array.isArray(o.rejected_by_couriers)) {
        for (const rawId of o.rejected_by_couriers) {
          const rcId = Number(rawId);
          if (!Number.isInteger(rcId) || rcId <= 0 || rejectedIdSet.has(rcId)) continue;
          if (!matchesPeriod(o.updated_at || o.created_at)) continue;
          const rRow = ensureCourierRow(rcId, null, null);
          if (rRow) {
            rRow.rejectedCount += 1;
          }
        }
      }

      if (!o.courier_id) continue;
      const cid = Number(o.courier_id);
      const refIso = o.rated_at || o.delivered_at || o.updated_at || o.created_at;

      const row = ensureCourierRow(
        cid,
        o.courier_name || (o.courier_rating != null && Number(o.courier_rating) > 0 ? `Motoboy #${cid}` : null),
        o.courier_plate
      );
      if (!row) continue;

      const wasAccepted =
        Boolean(o.accepted_at) ||
        ['accepted', 'collected', 'in_transit', 'delivered'].includes(o.status);
      if (wasAccepted && matchesPeriod(o.accepted_at || o.delivered_at || o.created_at)) {
        row.acceptedCount += 1;
      }

      if (o.status === 'delivered' && matchesPeriod(o.delivered_at || o.updated_at || o.created_at)) {
        row.deliveredCount += 1;
      }

      const ratingNum = o.courier_rating != null ? Number(o.courier_rating) : 0;
      if (ratingNum >= 1 && ratingNum <= 5 && matchesPeriod(refIso)) {
        const roundedStar = Math.min(5, Math.max(1, Math.round(ratingNum))) as 1 | 2 | 3 | 4 | 5;
        const clientProfile = o.client_id ? userById.get(o.client_id) : undefined;
        const clientName =
          o.client_name?.trim() || clientProfile?.full_name || 'Cliente não identificado';
        const clientRegNumber =
          o.client_reg_number?.trim() || clientProfile?.registration_number || '';

        row.totalStars += ratingNum;
        row.ratingCount += 1;
        row.starBreakdown[roundedStar] += 1;
        row.totalTips += Number(o.tip_amount || 0);
        row.ratings.push({
          orderId: o.id,
          orderCode: o.order_code,
          stars: ratingNum,
          clientId: o.client_id,
          clientName,
          clientRegNumber,
          comment: (o.courier_rating_comment || '').trim(),
          tipAmount: Number(o.tip_amount || 0),
          ratedAt: o.rated_at || o.delivered_at || o.updated_at || o.created_at,
          deliveryNeighborhood: o.delivery_neighborhood || '',
        });
      }
    }

    const list = Array.from(map.values()).map((row) => {
      row.avgRating = row.ratingCount > 0 ? Number((row.totalStars / row.ratingCount).toFixed(2)) : 0;
      const totalOffers = row.acceptedCount + row.rejectedCount;
      row.acceptanceRate = totalOffers > 0 ? Math.round((row.acceptedCount / totalOffers) * 100) : null;
      row.ratings.sort((a, b) => new Date(b.ratedAt).getTime() - new Date(a.ratedAt).getTime());
      return row;
    });

    list.sort((a, b) => {
      // Rated couriers always appear before unrated couriers
      if (a.ratingCount === 0 && b.ratingCount > 0) return 1;
      if (a.ratingCount > 0 && b.ratingCount === 0) return -1;

      if (sortBy === 'total_stars') {
        if (b.totalStars !== a.totalStars) return b.totalStars - a.totalStars;
        if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
        return b.ratingCount - a.ratingCount;
      }
      if (sortBy === 'count') {
        if (b.ratingCount !== a.ratingCount) return b.ratingCount - a.ratingCount;
        if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
        return b.totalStars - a.totalStars;
      }
      if (sortBy === 'lowest') {
        if (a.avgRating !== b.avgRating) return a.avgRating - b.avgRating;
        return b.ratingCount - a.ratingCount;
      }
      // Default: 'avg' (best average, tie-break by total stars & rating count)
      if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
      if (b.totalStars !== a.totalStars) return b.totalStars - a.totalStars;
      if (b.ratingCount !== a.ratingCount) return b.ratingCount - a.ratingCount;
      return a.name.localeCompare(b.name, 'pt-BR');
    });

    return list;
  }, [couriers, orders, userById, matchesPeriod, sortBy]);

  const filteredRows = useMemo(() => {
    const q = normalizeText(search);
    const starNum = starFilter === 'all' ? null : Number(starFilter);

    return rankingRows
      .map((row) => {
        const filteredRatings = row.ratings.filter((r) => {
          if (starNum !== null && Math.round(r.stars) !== starNum) return false;
          if (!q) return true;
          const courierMatch = normalizeText(
            `${row.name} ${row.regNumber} ${row.plate} ${row.vehicleModel}`
          ).includes(q);
          if (courierMatch) return true;
          const ratingMatch = normalizeText(
            `${r.clientName} ${r.clientRegNumber} ${r.orderCode} ${r.comment} ${r.deliveryNeighborhood}`
          ).includes(q);
          return ratingMatch;
        });

        const courierMatchesQuery =
          !q ||
          normalizeText(`${row.name} ${row.regNumber} ${row.plate} ${row.vehicleModel}`).includes(q);

        if (starNum !== null && filteredRatings.length === 0) {
          return null;
        }
        if (q && !courierMatchesQuery && filteredRatings.length === 0) {
          return null;
        }

        return {
          ...row,
          visibleRatings: filteredRatings,
        };
      })
      .filter((x): x is CourierRankRow & { visibleRatings: RatingEntry[] } => x !== null);
  }, [rankingRows, search, starFilter]);

  const totals = useMemo(() => {
    let totalRatings = 0;
    let totalStars = 0;
    let totalAccepted = 0;
    let totalRejected = 0;
    for (const r of rankingRows) {
      totalRatings += r.ratingCount;
      totalStars += r.totalStars;
      totalAccepted += r.acceptedCount;
      totalRejected += r.rejectedCount;
    }
    const overallAvg = totalRatings > 0 ? totalStars / totalRatings : 0;
    const leader = rankingRows.find((r) => r.ratingCount > 0) || null;
    return {
      totalRatings,
      totalStars,
      totalAccepted,
      totalRejected,
      overallAvg,
      leader,
    };
  }, [rankingRows]);

  function handleExportCsv() {
    const rows: Array<Array<string | number>> = [];
    rankingRows.forEach((r, idx) => {
      const rateStr = r.acceptanceRate != null ? `${r.acceptanceRate}%` : '—';
      if (r.ratings.length === 0) {
        rows.push([
          `#${idx + 1}`,
          r.name,
          r.regNumber,
          r.acceptedCount,
          r.rejectedCount,
          rateStr,
          r.totalStars,
          r.ratingCount,
          r.ratingCount > 0 ? r.avgRating.toFixed(1) : '—',
          'Sem avaliações',
          '—',
          '—',
          '—',
        ]);
      } else {
        for (const ev of r.ratings) {
          rows.push([
            `#${idx + 1}`,
            r.name,
            r.regNumber,
            r.acceptedCount,
            r.rejectedCount,
            rateStr,
            r.totalStars,
            r.ratingCount,
            r.avgRating.toFixed(1),
            ev.clientName,
            `${ev.stars} estrela(s)`,
            ev.orderCode,
            ev.comment || '—',
          ]);
        }
      }
    });

    exportRowsToCsv(
      `ranking-motoboys.csv`,
      [
        'Posição',
        'Motoboy',
        'Código',
        'Aceitas',
        'Recusadas',
        'Taxa Aceite',
        'Total Estrelas',
        'Qtd Avaliações',
        'Média',
        'Cliente Avaliador',
        'Nota',
        'Corrida',
        'Comentário',
      ],
      rows
    );
  }

  function handlePrint() {
    printReportTable(
      'Ranking de Motoboys — Avaliações e Estrelas',
      `${companyName} · ${totals.totalRatings} avaliação(ões) · ${totals.totalStars} estrela(s) · ${totals.totalAccepted} aceitas / ${totals.totalRejected} recusadas`,
      ['Posição', 'Motoboy', 'Aceitas', 'Recusadas', 'Estrelas', 'Média', 'Avaliações', 'Clientes que avaliaram'],
      rankingRows.map((r, idx) => [
        `#${idx + 1}`,
        `${r.name}${r.regNumber ? ` (${r.regNumber})` : ''}`,
        String(r.acceptedCount),
        String(r.rejectedCount),
        `${r.totalStars} ★`,
        r.ratingCount > 0 ? `${r.avgRating.toFixed(1)} / 5` : '—',
        String(r.ratingCount),
        r.ratings.length > 0
          ? r.ratings
              .slice(0, 6)
              .map((ev) => `${ev.clientName} (${ev.stars}★)`)
              .join(' | ')
          : 'Sem avaliações',
      ]),
      [
        `Média geral da equipe: ${
          totals.totalRatings > 0 ? `${totals.overallAvg.toFixed(2)} ★` : 'Sem avaliações'
        } · Aceitas: ${totals.totalAccepted} · Recusadas: ${totals.totalRejected}`,
      ]
    );
  }

  return (
    <div className="space-y-5">
      {/* Header & Controls */}
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300 flex items-center gap-2">
              <Trophy className="w-5 h-5 text-amber-500" />
              Ranking Motoboy
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              Acompanhe o desempenho de cada motoboy, a quantidade de estrelas recebidas e qual cliente deixou cada avaliação.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
            >
              <Download className="w-3.5 h-3.5" />
              Exportar .CSV
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-900 dark:bg-zinc-800 text-white text-xs font-semibold hover:bg-zinc-800 dark:hover:bg-zinc-700"
            >
              <Printer className="w-3.5 h-3.5" />
              Imprimir
            </button>
          </div>
        </div>

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 p-3.5">
            <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 uppercase tracking-wide">
              Total de Estrelas
            </div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-2xl font-extrabold text-amber-600 dark:text-amber-400 tabular-nums">
                {totals.totalStars}
              </span>
              <Star className="w-4 h-4 fill-amber-400 text-amber-400" />
            </div>
          </div>

          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 p-3.5">
            <div className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 uppercase tracking-wide">
              Avaliações Recebidas
            </div>
            <div className="mt-1 text-2xl font-extrabold text-zinc-900 dark:text-white tabular-nums">
              {totals.totalRatings}
            </div>
          </div>

          <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/20 p-3.5">
            <div className="text-[11px] font-semibold text-blue-800 dark:text-blue-300 uppercase tracking-wide">
              Aceitas / Recusadas
            </div>
            <div className="mt-1 flex items-baseline gap-2 tabular-nums">
              <span className="text-xl font-extrabold text-emerald-700 dark:text-emerald-400">
                {totals.totalAccepted} ✓
              </span>
              <span className="text-sm font-bold text-red-600 dark:text-red-400">
                / {totals.totalRejected} ✕
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-purple-200 dark:border-purple-900/60 bg-purple-50/70 dark:bg-purple-950/20 p-3.5">
            <div className="text-[11px] font-semibold text-purple-800 dark:text-purple-300 uppercase tracking-wide">
              Média Geral da Equipe
            </div>
            <div className="mt-1 flex items-center gap-2">
              <span className="text-2xl font-extrabold text-purple-900 dark:text-purple-200 tabular-nums">
                {totals.totalRatings > 0 ? totals.overallAvg.toFixed(1) : '—'}
              </span>
              {totals.totalRatings > 0 && <StarRow rating={totals.overallAvg} />}
            </div>
          </div>

          <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/20 p-3.5 col-span-2 lg:col-span-1">
            <div className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 uppercase tracking-wide">
              1º Lugar no Ranking
            </div>
            <div className="mt-1 text-sm font-extrabold text-emerald-900 dark:text-emerald-200 truncate">
              {totals.leader ? totals.leader.name : 'Aguardando avaliações'}
            </div>
            {totals.leader && (
              <div className="text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold">
                {totals.leader.avgRating.toFixed(1)} ★ · {totals.leader.totalStars} estrelas ({totals.leader.ratingCount} aval.)
              </div>
            )}
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-1">
          <div className="relative md:col-span-2">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Busca rápida: nome do motoboy, cliente, código ou comentário..."
              className="w-full pl-9 pr-8 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"
                aria-label="Limpar busca"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <SearchableSelect
            value={periodFilter}
            onChange={(val) =>
              setPeriodFilter(val as 'all' | 'today' | '7d' | '30d' | 'month')
            }
            allowClear={false}
            placeholder="Período..."
            options={[
              { value: 'all', label: 'Todos os períodos' },
              { value: 'today', label: 'Hoje' },
              { value: '7d', label: 'Últimos 7 dias' },
              { value: '30d', label: 'Últimos 30 dias' },
              { value: 'month', label: 'Este mês' },
            ]}
          />

          <div className="grid grid-cols-2 gap-2">
            <SearchableSelect
              value={starFilter}
              onChange={(val) => setStarFilter(val)}
              allowClear={false}
              placeholder="Estrelas..."
              options={[
                { value: 'all', label: 'Todas ★' },
                { value: '5', label: '5 estrelas' },
                { value: '4', label: '4 estrelas' },
                { value: '3', label: '3 estrelas' },
                { value: '2', label: '2 estrelas' },
                { value: '1', label: '1 estrela' },
              ]}
            />
            <SearchableSelect
              value={sortBy}
              onChange={(val) => setSortBy(val as 'avg' | 'total_stars' | 'count' | 'lowest')}
              allowClear={false}
              placeholder="Ordenar..."
              options={[
                { value: 'avg', label: 'Melhor média' },
                { value: 'total_stars', label: 'Mais estrelas' },
                { value: 'count', label: 'Mais avaliações' },
                { value: 'lowest', label: 'Menor média' },
              ]}
            />
          </div>
        </div>
      </div>

      {/* Ranked Couriers List */}
      {filteredRows.length === 0 ? (
        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-10 text-center">
          <Trophy className="w-10 h-10 text-zinc-300 dark:text-zinc-700 mx-auto mb-2" />
          <p className="text-sm font-semibold text-zinc-600 dark:text-zinc-300">
            Nenhum motoboy ou avaliação encontrado com os filtros selecionados.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredRows.map((row, idx) => {
            const rankPos = idx + 1;
            const isExpanded = Boolean(expandedCouriers[row.courierId]);
            const shownRatings = isExpanded
              ? row.visibleRatings
              : row.visibleRatings.slice(0, 5);

            const medalStyle =
              row.ratingCount === 0
                ? 'bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 border-zinc-200 dark:border-zinc-700'
                : rankPos === 1
                ? 'bg-amber-400 text-zinc-950 border-amber-500 shadow-sm'
                : rankPos === 2
                ? 'bg-zinc-300 text-zinc-900 border-zinc-400'
                : rankPos === 3
                ? 'bg-orange-400 text-zinc-950 border-orange-500'
                : 'bg-purple-100 dark:bg-purple-950/60 text-purple-900 dark:text-purple-200 border-purple-200 dark:border-purple-800';

            return (
              <div
                key={row.courierId}
                className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden shadow-xs"
              >
                {/* Courier Header */}
                <div className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-zinc-100 dark:border-zinc-800">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-xl border font-display font-black text-sm flex items-center justify-center shrink-0 ${medalStyle}`}
                    >
                      #{rankPos}
                    </div>

                    {row.photoData ? (
                      <img
                        src={row.photoData}
                        alt={row.name}
                        className="w-11 h-11 rounded-full object-cover border border-zinc-200 dark:border-zinc-700 shrink-0"
                      />
                    ) : (
                      <div className="w-11 h-11 rounded-full bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-200 font-bold text-sm flex items-center justify-center shrink-0">
                        {row.name.slice(0, 2).toUpperCase()}
                      </div>
                    )}

                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-display text-base font-bold text-zinc-900 dark:text-white truncate">
                          {row.name}
                        </h3>
                        {row.regNumber && (
                          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
                            {row.regNumber}
                          </span>
                        )}
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded ${
                            row.isOnline
                              ? 'bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                              : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              row.isOnline ? 'bg-blue-500' : 'bg-zinc-400'
                            }`}
                          />
                          {row.isOnline ? 'Online' : 'Offline'}
                        </span>
                      </div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        {row.plate && <span>Placa: {row.plate}</span>}
                        {row.vehicleModel && <span>{row.vehicleModel}</span>}
                        <span>{row.deliveredCount} entrega(s)</span>
                        <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold tabular-nums">
                          Aceitas: {row.acceptedCount}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 font-bold tabular-nums">
                          Recusadas: {row.rejectedCount}
                        </span>
                        {row.acceptanceRate != null && (
                          <span className="font-semibold text-blue-700 dark:text-blue-300 tabular-nums">
                            Taxa aceite: {row.acceptanceRate}%
                          </span>
                        )}
                        {row.totalTips > 0 && (
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                            Gorjetas: {formatCurrency(row.totalTips)}
                          </span>
                        )}
                        {row.courier && onOpenPerson && (
                          <button
                            type="button"
                            onClick={() => onOpenPerson(row.courier!)}
                            className="text-orange-600 hover:text-orange-700 font-semibold underline"
                          >
                            Ver ficha
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Star Metrics */}
                  <div className="flex flex-wrap items-center gap-4 shrink-0">
                    <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 px-4 py-2 text-center min-w-[130px]">
                      <div className="flex items-center justify-center gap-1.5">
                        <span className="text-xl font-black text-amber-600 dark:text-amber-400 tabular-nums">
                          {row.totalStars}
                        </span>
                        <Star className="w-4 h-4 fill-amber-400 text-amber-400" />
                      </div>
                      <div className="text-[11px] font-semibold text-amber-900 dark:text-amber-300">
                        {row.totalStars === 1 ? 'estrela recebida' : 'estrelas recebidas'}
                      </div>
                    </div>

                    <div className="text-right min-w-[120px]">
                      <div className="flex items-center justify-end gap-1.5">
                        <span className="text-lg font-extrabold text-zinc-900 dark:text-white tabular-nums">
                          {row.ratingCount > 0 ? row.avgRating.toFixed(1) : '—'}
                        </span>
                        <StarRow rating={row.avgRating} size="md" />
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400 font-medium">
                        {row.ratingCount}{' '}
                        {row.ratingCount === 1 ? 'avaliação' : 'avaliações'}
                      </div>
                      {row.ratingCount > 0 && (
                        <div className="flex items-center justify-end gap-1.5 mt-1 text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                          {([5, 4, 3, 2, 1] as const).map((s) =>
                            row.starBreakdown[s] > 0 ? (
                              <span key={s} className="font-semibold">
                                {s}★:{row.starBreakdown[s]}
                              </span>
                            ) : null
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Client Ratings List */}
                <div className="p-4 sm:p-5 bg-zinc-50/60 dark:bg-zinc-950/40">
                  {row.visibleRatings.length === 0 ? (
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 italic">
                      Nenhuma avaliação registrada para este motoboy neste filtro.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="text-xs font-bold text-purple-900 dark:text-purple-300 uppercase tracking-wide">
                        Avaliações dos Clientes ({row.visibleRatings.length})
                      </div>

                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                        {shownRatings.map((ev) => (
                          <div
                            key={`${ev.orderId}-${ev.ratedAt}`}
                            className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 flex flex-col gap-1.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <div className="w-7 h-7 rounded-lg bg-orange-100 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300 flex items-center justify-center shrink-0">
                                  <User className="w-3.5 h-3.5" />
                                </div>
                                <div className="min-w-0">
                                  <div className="text-xs font-bold text-zinc-900 dark:text-zinc-100 truncate">
                                    {ev.clientName}
                                  </div>
                                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-1.5 flex-wrap">
                                    {ev.clientRegNumber && (
                                      <span className="font-mono">{ev.clientRegNumber}</span>
                                    )}
                                    <span>·</span>
                                    <span className="font-mono font-semibold text-purple-700 dark:text-purple-300">
                                      {ev.orderCode}
                                    </span>
                                    <span>·</span>
                                    <span>{formatDateTime(ev.ratedAt)}</span>
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 px-2 py-1 rounded-lg">
                                <StarRow rating={ev.stars} />
                                <span className="text-xs font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
                                  {ev.stars}/5
                                </span>
                              </div>
                            </div>

                            {ev.comment && (
                              <div className="flex items-start gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 bg-zinc-50 dark:bg-zinc-950/70 rounded-lg px-2.5 py-2 border border-zinc-100 dark:border-zinc-800">
                                <MessageSquare className="w-3.5 h-3.5 text-zinc-400 shrink-0 mt-0.5" />
                                <span className="italic">&ldquo;{ev.comment}&rdquo;</span>
                              </div>
                            )}

                            {(ev.deliveryNeighborhood || ev.tipAmount > 0) && (
                              <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 pt-0.5">
                                <span>
                                  {ev.deliveryNeighborhood
                                    ? `Entrega: ${ev.deliveryNeighborhood}`
                                    : ''}
                                </span>
                                {ev.tipAmount > 0 && (
                                  <span className="font-bold text-emerald-700 dark:text-emerald-400">
                                    + Gorjeta {formatCurrency(ev.tipAmount)}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      {row.visibleRatings.length > 5 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCouriers((prev) => ({
                              ...prev,
                              [row.courierId]: !prev[row.courierId],
                            }))
                          }
                          className="inline-flex items-center gap-1 text-xs font-bold text-purple-800 dark:text-purple-300 hover:underline pt-1"
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="w-3.5 h-3.5" />
                              Mostrar menos avaliações
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-3.5 h-3.5" />
                              Ver todas as {row.visibleRatings.length} avaliações deste motoboy
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
