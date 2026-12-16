import { useEffect, useMemo, useState } from 'react';
import { Check, Download, Printer, Search, Trash2, Wallet, X } from 'lucide-react';
import { apiFetch } from '../../utils/api';
import { formatCurrency, formatDateTime } from '../../utils/geo';
import { exportRowsToCsv, printReportTable } from '../../utils/tableImportExport';
import SearchableSelect from '../SearchableSelect';
import type { CourierPayout, Order, UserProfile } from '../../types';

interface CourierPayoutsPanelProps {
  couriers: UserProfile[];
  orders: Order[];
  companyName: string;
  onNotify: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export default function CourierPayoutsPanel({
  couriers,
  orders,
  companyName,
  onNotify,
  onNotifyErr,
}: CourierPayoutsPanelProps) {
  const [payouts, setPayouts] = useState<CourierPayout[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState<number | null>(null);

  // Default period: last 7 days
  const [periodStart, setPeriodStart] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 6);
    return toIsoDate(d);
  });
  const [periodEnd, setPeriodEnd] = useState<string>(() => toIsoDate(new Date()));

  const [deductionsByCourier, setDeductionsByCourier] = useState<Record<number, string>>({});
  const [notesByCourier, setNotesByCourier] = useState<Record<number, string>>({});
  const [methodByCourier, setMethodByCourier] = useState<Record<number, string>>({});
  const [courierSearch, setCourierSearch] = useState('');
  const [expandedCashCourierId, setExpandedCashCourierId] = useState<number | null>(null);

  async function loadPayouts() {
    setLoading(true);
    try {
      const data = await apiFetch<{ payouts: CourierPayout[] }>('/api/courier-payouts');
      setPayouts(Array.isArray(data.payouts) ? data.payouts : []);
    } catch (err: any) {
      onNotifyErr(err.message || 'Erro ao carregar histórico de repasses.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPayouts();
  }, []);

  function applyPreset(days: number | 'month') {
    const end = new Date();
    const start = new Date();
    if (days === 'month') {
      start.setDate(1);
    } else {
      start.setDate(end.getDate() - (days - 1));
    }
    setPeriodStart(toIsoDate(start));
    setPeriodEnd(toIsoDate(end));
  }

  const summaries = useMemo(() => {
    const startKey = periodStart || '0000-00-00';
    const endKey = periodEnd || '9999-99-99';

    return couriers.map((c) => {
      const delivered = orders.filter((o) => {
        if (o.status !== 'delivered' || o.courier_id !== c.id) return false;
        const refIso = o.delivered_at || o.updated_at || o.created_at;
        if (!refIso) return false;
        const d = new Date(refIso);
        if (Number.isNaN(d.getTime())) return false;
        const k = toIsoDate(d);
        return k >= startKey && k <= endKey;
      });

      const gross = delivered.reduce((s, o) => s + Number(o.total_amount || 0), 0);
      const commission = delivered.reduce((s, o) => s + Number(o.courier_amount || 0), 0);
      const tips = delivered.reduce((s, o) => s + Number(o.tip_amount || 0), 0);
      const cashRides = delivered.filter((o) => o.payment_method === 'dinheiro');
      const cashCollected = cashRides.reduce((s, o) => s + Number(o.total_amount || 0), 0);
      const rawDed = String(deductionsByCourier[c.id] || '').replace(',', '.').trim();
      const deductions = Math.max(0, Number.isFinite(Number(rawDed)) ? Number(rawDed) : 0);
      const settlementRaw = Number((commission + tips - cashCollected - deductions).toFixed(2));
      const net = Math.max(0, settlementRaw);

      return {
        courier: c,
        ridesCount: delivered.length,
        gross,
        commission,
        tips,
        cashCollected,
        cashRides,
        deductions,
        settlementRaw,
        net,
      };
    });
  }, [couriers, orders, periodStart, periodEnd, deductionsByCourier]);

  const filteredSummaries = useMemo(() => {
    const q = courierSearch
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
    if (!q) return summaries;
    return summaries.filter((r) => {
      const hay = `${r.courier.full_name} ${r.courier.registration_number} ${r.courier.pix_key || ''} ${r.courier.phone || ''}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [summaries, courierSearch]);

  async function handleRecordPayout(row: (typeof summaries)[number]) {
    setSavingId(row.courier.id);
    try {
      const cashNotePart =
        row.cashCollected > 0
          ? `Dinheiro em mãos: ${formatCurrency(row.cashCollected)} (${row.cashRides.length} corrida${
              row.cashRides.length > 1 ? 's' : ''
            })`
          : '';
      const userNote = (notesByCourier[row.courier.id] || '').trim();
      const combinedNote = [cashNotePart, userNote].filter(Boolean).join(' · ');
      const data = await apiFetch<{ payout: CourierPayout; payouts: CourierPayout[] }>(
        '/api/courier-payouts',
        {
          method: 'POST',
          body: JSON.stringify({
            courier_id: row.courier.id,
            period_start: periodStart,
            period_end: periodEnd,
            rides_count: row.ridesCount,
            gross_amount: row.gross,
            commission_amount: row.commission,
            tips_amount: row.tips,
            deductions_amount: Number((row.deductions + row.cashCollected).toFixed(2)),
            method: methodByCourier[row.courier.id] || 'pix',
            note: combinedNote,
          }),
        }
      );
      setPayouts(data.payouts || []);
      setDeductionsByCourier((m) => ({ ...m, [row.courier.id]: '' }));
      setNotesByCourier((m) => ({ ...m, [row.courier.id]: '' }));
      onNotify(
        `Repasse de ${formatCurrency(data.payout.net_amount)} registrado como PAGO para ${row.courier.full_name}!`
      );
    } catch (err: any) {
      onNotifyErr(err.message || 'Erro ao registrar repasse.');
    } finally {
      setSavingId(null);
    }
  }

  async function handleDeletePayout(id: string) {
    try {
      const data = await apiFetch<{ payouts: CourierPayout[] }>(`/api/courier-payouts/${id}`, {
        method: 'DELETE',
      });
      setPayouts(data.payouts || []);
      onNotify('Registro de repasse removido.');
    } catch (err: any) {
      onNotifyErr(err.message || 'Erro ao remover repasse.');
    }
  }

  function handlePrintReceipt(p: CourierPayout) {
    printReportTable(
      `Recibo de Repasse — ${p.courier_name} (${p.courier_reg_number})`,
      `${companyName} · Período: ${p.period_start} a ${p.period_end}`,
      ['Descrição', 'Valor / Info'],
      [
        ['Motoboy', `${p.courier_name} (${p.courier_reg_number})`],
        ['Período', `${p.period_start} até ${p.period_end}`],
        ['Corridas entregues', String(p.rides_count)],
        ['Total bruto das corridas', formatCurrency(p.gross_amount)],
        ['Comissão do motoboy', formatCurrency(p.commission_amount)],
        ['Gorjetas (100% motoboy)', formatCurrency(p.tips_amount)],
        ['Descontos / Vales', `- ${formatCurrency(p.deductions_amount)}`],
        ['VALOR LÍQUIDO PAGO', formatCurrency(p.net_amount)],
        ['Forma de pagamento', p.method.toUpperCase()],
        ['Pago em', formatDateTime(p.paid_at)],
        ['Observação', p.note || '—'],
      ],
      [`Total líquido pago: ${formatCurrency(p.net_amount)}`]
    );
  }

  function handleExportSummaryCsv() {
    exportRowsToCsv(
      `fechamento-motoboys-${periodStart}-a-${periodEnd}.csv`,
      [
        'Código',
        'Motoboy',
        'PIX',
        'Corridas',
        'Bruto',
        'Comissão',
        'Gorjetas',
        'Recebido em Dinheiro',
        'Vales/Descontos',
        'Saldo Acerto',
      ],
      summaries.map((r) => [
        r.courier.registration_number,
        r.courier.full_name,
        r.courier.pix_key || '',
        r.ridesCount,
        r.gross.toFixed(2).replace('.', ','),
        r.commission.toFixed(2).replace('.', ','),
        r.tips.toFixed(2).replace('.', ','),
        r.cashCollected.toFixed(2).replace('.', ','),
        r.deductions.toFixed(2).replace('.', ','),
        r.settlementRaw.toFixed(2).replace('.', ','),
      ])
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300 flex items-center gap-2">
              <Wallet className="w-5 h-5 text-orange-600" />
              Fechamento e Repasse dos Motoboys
            </h3>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Calcule o acerto por período com comissão, gorjetas e vales/descontos, registre o pagamento e gere o recibo em PDF.
            </p>
          </div>
          <button
            type="button"
            onClick={handleExportSummaryCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
          >
            <Download className="w-3.5 h-3.5" />
            Exportar .CSV
          </button>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <button
            type="button"
            onClick={() => applyPreset(1)}
            className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            Hoje
          </button>
          <button
            type="button"
            onClick={() => applyPreset(7)}
            className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            7 dias
          </button>
          <button
            type="button"
            onClick={() => applyPreset(15)}
            className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            15 dias
          </button>
          <button
            type="button"
            onClick={() => applyPreset('month')}
            className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            Este mês
          </button>
          <div className="flex items-center gap-2 ml-auto flex-wrap">
            <input
              type="date"
              value={periodStart}
              onChange={(e) => setPeriodStart(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
            />
            <span className="text-xs text-zinc-500">até</span>
            <input
              type="date"
              value={periodEnd}
              onChange={(e) => setPeriodEnd(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
            />
          </div>
        </div>

        <div className="relative max-w-sm">
          <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={courierSearch}
            onChange={(e) => setCourierSearch(e.target.value)}
            placeholder="Busca rápida de motoboy (nome, código ou PIX)..."
            className="w-full pl-8 pr-8 py-2 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
          />
          {courierSearch && (
            <button
              type="button"
              onClick={() => setCourierSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"
              aria-label="Limpar busca de motoboy"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
          <table className="w-full text-xs sm:text-sm">
            <thead className="bg-zinc-950 text-zinc-200 text-xs">
              <tr>
                <th className="text-left px-3 py-2.5">Motoboy</th>
                <th className="text-center px-2 py-2.5">Entregas</th>
                <th className="text-right px-2 py-2.5">Comissão</th>
                <th className="text-right px-2 py-2.5">Gorjetas</th>
                <th className="text-right px-2 py-2.5">Dinheiro em Mãos</th>
                <th className="text-right px-2 py-2.5">Desconto/Vale (R$)</th>
                <th className="text-right px-2 py-2.5">Saldo Acerto</th>
                <th className="text-left px-2 py-2.5">Obs / Forma</th>
                <th className="text-right px-3 py-2.5">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {filteredSummaries.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-6 text-center text-zinc-500">
                    {courierSearch
                      ? `Nenhum motoboy encontrado para "${courierSearch}".`
                      : 'Nenhum motoboy aprovado cadastrado.'}
                  </td>
                </tr>
              ) : (
                filteredSummaries.flatMap((r) => {
                  const isCashExpanded = expandedCashCourierId === r.courier.id;
                  const rows = [
                  <tr key={r.courier.id}>
                    <td className="px-3 py-2.5">
                      <div className="font-bold text-zinc-900 dark:text-zinc-100">
                        {r.courier.full_name}
                      </div>
                      <div className="text-[11px] text-zinc-500 font-mono">
                        {r.courier.registration_number}
                        {r.courier.pix_key ? ` · PIX: ${r.courier.pix_key}` : ''}
                      </div>
                    </td>
                    <td className="px-2 py-2.5 text-center font-bold tabular-nums">
                      {r.ridesCount}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums">
                      {formatCurrency(r.commission)}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                      {formatCurrency(r.tips)}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums">
                      {r.cashCollected > 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCashCourierId(isCashExpanded ? null : r.courier.id)
                          }
                          className="inline-flex flex-col items-end text-amber-700 dark:text-amber-300 font-bold hover:underline"
                          title="Ver corridas recebidas em dinheiro"
                        >
                          <span>{formatCurrency(r.cashCollected)}</span>
                          <span className="text-[10px] font-normal">
                            {r.cashRides.length} corrida(s) {isCashExpanded ? '▲' : '▼'}
                          </span>
                        </button>
                      ) : (
                        <span className="text-zinc-400">R$ 0,00</span>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-right">
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="0,00"
                        value={deductionsByCourier[r.courier.id] || ''}
                        onChange={(e) =>
                          setDeductionsByCourier((m) => ({ ...m, [r.courier.id]: e.target.value }))
                        }
                        className="w-24 ml-auto block text-right px-2 py-1 text-xs font-mono rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      />
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono tabular-nums">
                      <div
                        className={`font-extrabold ${
                          r.settlementRaw >= 0
                            ? 'text-orange-600 dark:text-orange-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {formatCurrency(Math.abs(r.settlementRaw))}
                      </div>
                      <div className="text-[10px] font-sans text-zinc-500">
                        {r.settlementRaw > 0
                          ? 'Pagar motoboy'
                          : r.settlementRaw < 0
                          ? 'Motoboy devolve'
                          : 'Zerado'}
                      </div>
                    </td>
                    <td className="px-2 py-2.5 space-y-1 min-w-[140px]">
                      <SearchableSelect
                        value={methodByCourier[r.courier.id] || 'pix'}
                        onChange={(val) =>
                          setMethodByCourier((m) => ({ ...m, [r.courier.id]: val }))
                        }
                        compact
                        allowClear={false}
                        placeholder="Forma..."
                        options={[
                          { value: 'pix', label: 'PIX' },
                          { value: 'dinheiro', label: 'Dinheiro' },
                          { value: 'transferencia', label: 'Transferência', keywords: 'ted doc transferencia' },
                        ]}
                      />
                      <input
                        type="text"
                        placeholder="Obs (opcional)"
                        value={notesByCourier[r.courier.id] || ''}
                        onChange={(e) =>
                          setNotesByCourier((m) => ({ ...m, [r.courier.id]: e.target.value }))
                        }
                        className="w-full px-2 py-1 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      />
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        disabled={savingId === r.courier.id}
                        onClick={() => handleRecordPayout(r)}
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {savingId === r.courier.id ? 'Salvando...' : 'Marcar Pago'}
                      </button>
                    </td>
                  </tr>
                  ];
                  if (isCashExpanded && r.cashRides.length > 0) {
                    rows.push(
                      <tr key={`${r.courier.id}-cash`} className="bg-amber-50/60 dark:bg-amber-950/20">
                        <td colSpan={9} className="px-4 py-2.5 text-xs">
                          <div className="font-bold text-amber-900 dark:text-amber-300 mb-1">
                            Corridas recebidas em Dinheiro por {r.courier.full_name} ({r.cashRides.length}):
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {r.cashRides.map((co) => (
                              <span
                                key={co.id}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-zinc-900 border border-amber-300 dark:border-amber-800 text-zinc-800 dark:text-zinc-200"
                              >
                                <span className="font-mono font-bold text-purple-800 dark:text-purple-300">
                                  {co.order_code}
                                </span>
                                <span>· {co.client_name} ·</span>
                                <strong className="text-amber-700 dark:text-amber-300">
                                  {formatCurrency(co.total_amount)}
                                </strong>
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  }
                  return rows;
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Payout history */}
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-3">
        <h4 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
          Histórico de Repasses Pagos ({payouts.length})
        </h4>
        {loading && payouts.length === 0 ? (
          <p className="text-xs text-zinc-500">Carregando...</p>
        ) : payouts.length === 0 ? (
          <p className="text-xs text-zinc-500">Nenhum repasse registrado ainda.</p>
        ) : (
          <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
            <table className="w-full text-xs">
              <thead className="bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200">
                <tr>
                  <th className="text-left px-3 py-2">Data</th>
                  <th className="text-left px-3 py-2">Motoboy</th>
                  <th className="text-left px-2 py-2">Período</th>
                  <th className="text-center px-2 py-2">Entregas</th>
                  <th className="text-right px-2 py-2">Desconto</th>
                  <th className="text-right px-2 py-2">Líquido Pago</th>
                  <th className="text-left px-2 py-2">Forma / Obs</th>
                  <th className="text-right px-3 py-2">Recibo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {payouts.map((p) => (
                  <tr key={p.id}>
                    <td className="px-3 py-2 whitespace-nowrap">{formatDateTime(p.paid_at)}</td>
                    <td className="px-3 py-2 font-semibold">
                      {p.courier_name} ({p.courier_reg_number})
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      {p.period_start} a {p.period_end}
                    </td>
                    <td className="px-2 py-2 text-center font-bold">{p.rides_count}</td>
                    <td className="px-2 py-2 text-right font-mono">
                      {formatCurrency(p.deductions_amount)}
                    </td>
                    <td className="px-2 py-2 text-right font-mono font-extrabold text-emerald-700 dark:text-emerald-400">
                      {formatCurrency(p.net_amount)}
                    </td>
                    <td className="px-2 py-2">
                      <span className="uppercase font-semibold">{p.method}</span>
                      {p.note ? ` · ${p.note}` : ''}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                      <button
                        type="button"
                        onClick={() => handlePrintReceipt(p)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-purple-300 dark:border-purple-700 text-purple-700 dark:text-purple-300 font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                        title="Imprimir / Salvar Recibo PDF"
                      >
                        <Printer className="w-3 h-3" />
                        PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePayout(p.id)}
                        className="inline-flex items-center p-1 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40"
                        title="Remover registro"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
