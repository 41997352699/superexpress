import { useEffect, useState } from 'react';
import { Calendar, Copy, Download, Printer, RefreshCw, Check } from 'lucide-react';
import { apiFetch } from '../../utils/api';
import { formatCurrency, formatDateBR, formatDateTime } from '../../utils/geo';
import { exportRowsToCsv, printReportTable } from '../../utils/tableImportExport';
import type { DailyReportSummary } from '../../types';

interface DailyReportPanelProps {
  companyName: string;
  onNotify: (msg: string) => void;
  onNotifyErr: (msg: string) => void;
}

function getTodayBrtDate(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

export default function DailyReportPanel({
  companyName,
  onNotify,
  onNotifyErr,
}: DailyReportPanelProps) {
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayBrtDate());
  const [report, setReport] = useState<DailyReportSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  async function loadReport(dateStr: string) {
    setLoading(true);
    try {
      const data = await apiFetch<{ report: DailyReportSummary }>(
        `/api/admin/daily-report?date=${encodeURIComponent(dateStr)}`
      );
      setReport(data.report);
    } catch (err: any) {
      onNotifyErr(err?.message || 'Erro ao gerar relatório diário.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadReport(selectedDate);
  }, [selectedDate]);

  function buildWhatsAppText(r: DailyReportSummary): string {
    const lines = [
      `📊 *RELATÓRIO DIÁRIO — ${companyName.toUpperCase()}*`,
      `📅 Data: *${formatDateBR(r.date)}*`,
      ``,
      `📦 *MOVIMENTO DO DIA*`,
      `• Criadas hoje: ${r.counts.created}`,
      `• Entregues: ${r.counts.delivered}`,
      `• Em andamento: ${r.counts.in_progress}`,
      `• Aguardando: ${r.counts.waiting}`,
      `• Canceladas: ${r.counts.cancelled}`,
      ...(r.counts.overdue > 0 ? [`• ⏰ Atrasadas (>15min): ${r.counts.overdue}`] : []),
      ``,
      `💰 *FINANCEIRO DO DIA*`,
      `• Faturamento Bruto: *${formatCurrency(r.financials.gross_revenue)}*`,
      `• Comissão Central: ${formatCurrency(r.financials.central_commission)}`,
      `• Repasse Motoboys: ${formatCurrency(r.financials.courier_payouts)}`,
      `• Gorjetas (100% motoboys): ${formatCurrency(r.financials.tips_total)}`,
      `• Dinheiro em mãos (motoboys): ${formatCurrency(r.financials.cash_collected_by_couriers)}`,
      `• PIX: ${formatCurrency(r.financials.pix_total)} | À Vista: ${formatCurrency(r.financials.a_vista_total)} | Faturado/Bloco: ${formatCurrency(r.financials.bloco_total)}`,
      ...(r.financials.cancel_fees > 0
        ? [`• Taxas cancelamento: ${formatCurrency(r.financials.cancel_fees)}`]
        : []),
    ];

    if (r.couriers.length > 0) {
      lines.push('', `🏍 *RESUMO POR MOTOBOY*`);
      for (const c of r.couriers) {
        lines.push(
          `• ${c.courier_name}: ${c.deliveries} ent. | Comissão ${formatCurrency(
            c.commission_amount + c.tips_amount
          )}${c.cash_collected > 0 ? ` | Dinheiro ${formatCurrency(c.cash_collected)}` : ''}`
        );
      }
    }

    return lines.join('\n');
  }

  async function handleCopyWhatsApp() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(buildWhatsAppText(report));
      setCopied(true);
      onNotify('Resumo completo do dia copiado para colar no WhatsApp!');
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      onNotifyErr('Não foi possível copiar o resumo.');
    }
  }

  function handleExportCsv() {
    if (!report) return;
    const rows: Array<Array<string | number>> = [
      ['Resumo Geral', 'Data', report.date],
      ['Corridas', 'Criadas', report.counts.created],
      ['Corridas', 'Entregues', report.counts.delivered],
      ['Corridas', 'Em andamento', report.counts.in_progress],
      ['Corridas', 'Aguardando', report.counts.waiting],
      ['Corridas', 'Canceladas', report.counts.cancelled],
      ['Financeiro', 'Faturamento Bruto', report.financials.gross_revenue.toFixed(2).replace('.', ',')],
      ['Financeiro', 'Comissão Central', report.financials.central_commission.toFixed(2).replace('.', ',')],
      ['Financeiro', 'Repasse Motoboys', report.financials.courier_payouts.toFixed(2).replace('.', ',')],
      ['Financeiro', 'Gorjetas', report.financials.tips_total.toFixed(2).replace('.', ',')],
      [
        'Financeiro',
        'Dinheiro com Motoboys',
        report.financials.cash_collected_by_couriers.toFixed(2).replace('.', ','),
      ],
      ...report.couriers.map((c) => [
        'Motoboy',
        c.courier_name,
        `${c.deliveries} entregas | Comissão ${c.commission_amount.toFixed(2).replace('.', ',')} | Dinheiro ${c.cash_collected.toFixed(2).replace('.', ',')}`,
      ]),
    ];
    exportRowsToCsv(`relatorio-diario-${report.date}.csv`, ['Categoria', 'Indicador', 'Valor'], rows);
  }

  function handlePrint() {
    if (!report) return;
    printReportTable(
      `Relatório Diário Automático — ${formatDateBR(report.date)}`,
      `${companyName} · Atualizado em ${formatDateTime(report.generated_at)}`,
      ['Motoboy', 'Entregas', 'Bruto', 'Comissão', 'Gorjetas', 'Dinheiro em Mãos', 'Saldo Acerto'],
      report.couriers.map((c) => [
        c.courier_name,
        String(c.deliveries),
        formatCurrency(c.gross_amount),
        formatCurrency(c.commission_amount),
        formatCurrency(c.tips_amount),
        formatCurrency(c.cash_collected),
        formatCurrency(c.net_settlement),
      ]),
      [
        `Criadas: ${report.counts.created} | Entregues: ${report.counts.delivered} | Canceladas: ${report.counts.cancelled}`,
        `Faturamento Bruto: ${formatCurrency(report.financials.gross_revenue)} | Comissão Central: ${formatCurrency(report.financials.central_commission)} | Dinheiro em Mãos: ${formatCurrency(report.financials.cash_collected_by_couriers)}`,
      ]
    );
  }

  return (
    <div className="space-y-5">
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-bold text-purple-900 dark:text-purple-300 flex items-center gap-2">
              <Calendar className="w-5 h-5 text-orange-600" />
              Relatório Diário Automático
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Resumo consolidado automático com corridas do dia, faturamento, repasses, dinheiro em mãos e desempenho por motoboy e cliente.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value || getTodayBrtDate())}
              className="px-3 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 font-semibold"
            />
            <button
              type="button"
              onClick={() => loadReport(selectedDate)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Atualizar
            </button>
            <button
              type="button"
              onClick={handleCopyWhatsApp}
              disabled={!report}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copiado!' : 'Copiar p/ WhatsApp'}
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!report}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
            <button
              type="button"
              onClick={handlePrint}
              disabled={!report}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-800 text-white text-xs font-semibold hover:bg-zinc-800 disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5" />
              Imprimir
            </button>
          </div>
        </div>

        {loading && !report ? (
          <div className="py-10 text-center text-sm text-zinc-500">Gerando resumo automático do dia...</div>
        ) : report ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 p-3">
                <div className="text-[11px] text-zinc-500">Criadas no Dia</div>
                <div className="font-display text-2xl font-extrabold text-zinc-900 dark:text-white tabular-nums mt-0.5">
                  {report.counts.created}
                </div>
              </div>
              <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 p-3">
                <div className="text-[11px] text-emerald-700 dark:text-emerald-300">Entregues</div>
                <div className="font-display text-2xl font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums mt-0.5">
                  {report.counts.delivered}
                </div>
              </div>
              <div className="rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 p-3">
                <div className="text-[11px] text-blue-700 dark:text-blue-300">Em Andamento</div>
                <div className="font-display text-2xl font-extrabold text-blue-700 dark:text-blue-300 tabular-nums mt-0.5">
                  {report.counts.in_progress}
                </div>
              </div>
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 p-3">
                <div className="text-[11px] text-amber-700 dark:text-amber-300">Aguardando</div>
                <div className="font-display text-2xl font-extrabold text-amber-700 dark:text-amber-300 tabular-nums mt-0.5">
                  {report.counts.waiting}
                </div>
              </div>
              <div className="rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 p-3">
                <div className="text-[11px] text-red-700 dark:text-red-300">Canceladas</div>
                <div className="font-display text-2xl font-extrabold text-red-600 dark:text-red-400 tabular-nums mt-0.5">
                  {report.counts.cancelled}
                </div>
              </div>
              <div className="rounded-xl bg-orange-50 dark:bg-orange-950/30 border border-orange-200 dark:border-orange-900 p-3">
                <div className="text-[11px] text-orange-700 dark:text-orange-300">Atrasadas (&gt;15m)</div>
                <div className="font-display text-2xl font-extrabold text-orange-600 dark:text-orange-400 tabular-nums mt-0.5">
                  {report.counts.overdue}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="rounded-xl bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 p-3.5">
                <div className="text-[11px] font-semibold text-purple-800 dark:text-purple-300">Faturamento Bruto</div>
                <div className="font-display text-xl font-black text-purple-900 dark:text-purple-200 tabular-nums mt-1">
                  {formatCurrency(report.financials.gross_revenue)}
                </div>
              </div>
              <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 p-3.5">
                <div className="text-[11px] font-semibold text-zinc-500">Comissão da Central</div>
                <div className="font-display text-xl font-black text-zinc-900 dark:text-white tabular-nums mt-1">
                  {formatCurrency(report.financials.central_commission)}
                </div>
              </div>
              <div className="rounded-xl bg-orange-50 dark:bg-orange-950/30 border border-orange-200 dark:border-orange-800 p-3.5">
                <div className="text-[11px] font-semibold text-orange-800 dark:text-orange-300">Repasse Motoboys</div>
                <div className="font-display text-xl font-black text-orange-600 dark:text-orange-400 tabular-nums mt-1">
                  {formatCurrency(report.financials.courier_payouts)}
                </div>
              </div>
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-3.5">
                <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">Dinheiro em Mãos</div>
                <div className="font-display text-xl font-black text-amber-700 dark:text-amber-300 tabular-nums mt-1">
                  {formatCurrency(report.financials.cash_collected_by_couriers)}
                </div>
              </div>
              <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 p-3.5">
                <div className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">Gorjetas (100% Motoboy)</div>
                <div className="font-display text-xl font-black text-emerald-700 dark:text-emerald-300 tabular-nums mt-1">
                  {formatCurrency(report.financials.tips_total)}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-600 dark:text-zinc-300 bg-zinc-50 dark:bg-zinc-950 px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800">
              <span><strong>PIX:</strong> {formatCurrency(report.financials.pix_total)}</span>
              <span><strong>Dinheiro:</strong> {formatCurrency(report.financials.cash_total)}</span>
              <span><strong>À Vista:</strong> {formatCurrency(report.financials.a_vista_total)}</span>
              <span><strong>Faturado / Bloco:</strong> {formatCurrency(report.financials.bloco_total)}</span>
              {report.financials.cancel_fees > 0 && (
                <span><strong>Taxas cancelamento:</strong> {formatCurrency(report.financials.cancel_fees)}</span>
              )}
              <span className="ml-auto text-[11px] text-zinc-400">
                Gerado automaticamente em {formatDateTime(report.generated_at)}
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {report && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Couriers of the day */}
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 font-display font-bold text-sm text-purple-900 dark:text-purple-300">
              Motoboys no Dia ({report.couriers.length})
            </div>
            {report.couriers.length === 0 ? (
              <div className="p-6 text-center text-xs text-zinc-500">Nenhuma entrega concluída nesta data.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-zinc-950 text-zinc-200">
                    <tr>
                      <th className="text-left px-3 py-2.5">Motoboy</th>
                      <th className="text-center px-2 py-2.5">Ent.</th>
                      <th className="text-right px-2 py-2.5">Comissão+Gorj.</th>
                      <th className="text-right px-2 py-2.5">Dinheiro</th>
                      <th className="text-right px-3 py-2.5">Acerto</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {report.couriers.map((c, idx) => (
                      <tr key={`${c.courier_id ?? c.courier_name}-${idx}`}>
                        <td className="px-3 py-2 font-semibold">{c.courier_name}</td>
                        <td className="px-2 py-2 text-center font-bold tabular-nums">{c.deliveries}</td>
                        <td className="px-2 py-2 text-right font-mono tabular-nums">
                          {formatCurrency(c.commission_amount + c.tips_amount)}
                        </td>
                        <td className="px-2 py-2 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">
                          {formatCurrency(c.cash_collected)}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold tabular-nums ${
                            c.net_settlement >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          {formatCurrency(c.net_settlement)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Clients of the day */}
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 font-display font-bold text-sm text-purple-900 dark:text-purple-300">
              Clientes no Dia ({report.clients.length})
            </div>
            {report.clients.length === 0 ? (
              <div className="p-6 text-center text-xs text-zinc-500">Nenhum cliente com entrega nesta data.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-zinc-950 text-zinc-200">
                    <tr>
                      <th className="text-left px-3 py-2.5">Cliente</th>
                      <th className="text-center px-2 py-2.5">Corridas</th>
                      <th className="text-right px-3 py-2.5">Total Faturado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {report.clients.map((cl, idx) => (
                      <tr key={`${cl.client_id ?? cl.client_name}-${idx}`}>
                        <td className="px-3 py-2 font-semibold">{cl.client_name}</td>
                        <td className="px-2 py-2 text-center font-bold tabular-nums">{cl.rides_count}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-purple-900 dark:text-purple-300 tabular-nums">
                          {formatCurrency(cl.total_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
