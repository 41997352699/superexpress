import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiFetch } from '../../utils/api';
import { formatCurrency, formatDateTime } from '../../utils/geo';
import type { UserProfile } from '../../types';

interface CourierSummary {
  courier_id: number | null;
  courier_name: string;
  orders_count: number;
  old_amount: number;
  new_amount: number;
  diff_amount: number;
}

interface RecalcItem {
  order_id: number;
  order_code: string;
  created_at: string;
  status: string;
  is_paid: number;
  is_manual: number;
  courier_id: number | null;
  courier_name: string;
  pickup_neighborhood: string;
  pickup_city: string;
  delivery_neighborhood: string;
  delivery_city: string;
  has_return: number;
  is_full: number;
  courier_percent: number;
  admin_percent: number;
  pricing_rule: string;
  pickup_found: boolean;
  delivery_found: boolean;
  distance_km: number;
  old_zone_name: string;
  new_zone_name: string;
  old_base_amount: number;
  new_base_amount: number;
  old_return_amount: number;
  new_return_amount: number;
  old_full_amount: number;
  new_full_amount: number;
  old_total_amount: number;
  new_total_amount: number;
  diff_total: number;
  old_courier_amount: number;
  new_courier_amount: number;
  diff_courier: number;
  old_admin_amount: number;
  new_admin_amount: number;
  diff_admin: number;
  price_changed: boolean;
  changed: boolean;
}

interface RecalcSummary {
  orders_count: number;
  changed_count: number;
  price_changed_count: number;
  out_of_table_count: number;
  old_total: number;
  new_total: number;
  diff_total: number;
  old_courier_total: number;
  new_courier_total: number;
  diff_courier_total: number;
  old_admin_total: number;
  new_admin_total: number;
  diff_admin_total: number;
  courier_summaries: CourierSummary[];
}

interface PreviewResponse {
  client: {
    id: number;
    full_name: string;
    registration_number: string;
    payment_method: string;
    assigned_zone_id: number | null;
  };
  zone: { id: number; name: string };
  total_client_orders: number;
  summary: RecalcSummary;
  items: RecalcItem[];
}

interface BackupIndexEntry {
  id: string;
  client_id: number;
  client_name: string;
  zone_name: string;
  note: string;
  created_at: string;
  created_by_name: string;
  restored_at: string | null;
  restored_by_name: string | null;
  orders_count: number;
  old_total: number;
  new_total: number;
  diff_total: number;
  old_courier_total: number;
  new_courier_total: number;
  diff_courier_total: number;
}

interface FullBackup extends BackupIndexEntry {
  client_reg_number: string;
  summary: RecalcSummary;
  changes: RecalcItem[];
  raw_backup_rows: any[];
}

interface ClientPriceRecalcModalProps {
  client: UserProfile;
  onClose: () => void;
  onApplied: () => Promise<void>;
}

function formatDiff(val: number): string {
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}${formatCurrency(Math.abs(val))}`;
}

function statusLabel(s: string): string {
  if (s === 'delivered') return 'Entregue';
  if (s === 'in_transit') return 'Em rota';
  if (s === 'collected') return 'Coletado';
  if (s === 'accepted') return 'Aceita';
  if (s === 'waiting') return 'Aguardando';
  if (s === 'cancelled') return 'Cancelada';
  return s;
}

function ruleLabel(rule: string, km: number): string {
  if (rule === 'same_zone' || rule === 'golden_rule_zones') return 'Tabela do cliente';
  if (rule === 'out_of_table_km') return `Fora da tabela (${km.toFixed(1)} km)`;
  return 'Valor padrão';
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(v: string | number | null | undefined): string {
  const str = String(v ?? '').replace(/"/g, '""');
  return `"${str}"`;
}

function brNumber(n: number): string {
  return Number(n || 0).toFixed(2).replace('.', ',');
}

function exportBackupCsv(backup: FullBackup) {
  const lines: string[] = [];
  lines.push(
    [
      csvCell('COMPROVANTE DE RECÁLCULO DE CORRIDAS'),
      csvCell(backup.client_name),
      csvCell(`Tabela: ${backup.zone_name}`),
      csvCell(`Backup ID: ${backup.id}`),
      csvCell(`Data: ${formatDateTime(backup.created_at)}`),
      csvCell(`Responsável: ${backup.created_by_name}`),
    ].join(';')
  );
  if (backup.note) {
    lines.push([csvCell('Observação'), csvCell(backup.note)].join(';'));
  }
  lines.push('');
  lines.push(
    [
      'Código',
      'Data',
      'Status',
      'Pago',
      'Motoboy',
      'Coleta',
      'Entrega',
      'Retorno',
      'Full',
      'Regra',
      'Tabela Anterior',
      'Tabela Nova',
      'Total Antes (R$)',
      'Total Depois (R$)',
      'Diferença Total (R$)',
      '% Motoboy',
      'Motoboy Antes (R$)',
      'Motoboy Depois (R$)',
      'Dif. Motoboy (R$)',
      'Central Antes (R$)',
      'Central Depois (R$)',
      'Dif. Central (R$)',
    ]
      .map(csvCell)
      .join(';')
  );

  for (const c of backup.changes) {
    lines.push(
      [
        c.order_code,
        formatDateTime(c.created_at),
        statusLabel(c.status),
        c.is_paid === 1 ? 'Sim' : 'Não',
        c.courier_name,
        `${c.pickup_neighborhood} (${c.pickup_city})`,
        `${c.delivery_neighborhood} (${c.delivery_city})`,
        c.has_return === 1 ? 'Sim' : 'Não',
        c.is_full === 1 ? 'Sim' : 'Não',
        ruleLabel(c.pricing_rule, c.distance_km),
        c.old_zone_name || '-',
        c.new_zone_name,
        brNumber(c.old_total_amount),
        brNumber(c.new_total_amount),
        brNumber(c.diff_total),
        `${c.courier_percent}%`,
        brNumber(c.old_courier_amount),
        brNumber(c.new_courier_amount),
        brNumber(c.diff_courier),
        brNumber(c.old_admin_amount),
        brNumber(c.new_admin_amount),
        brNumber(c.diff_admin),
      ]
        .map(csvCell)
        .join(';')
    );
  }

  lines.push('');
  lines.push(
    [
      'TOTAL GERAL',
      `${backup.summary.orders_count} corrida(s)`,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      brNumber(backup.summary.old_total),
      brNumber(backup.summary.new_total),
      brNumber(backup.summary.diff_total),
      '',
      brNumber(backup.summary.old_courier_total),
      brNumber(backup.summary.new_courier_total),
      brNumber(backup.summary.diff_courier_total),
      brNumber(backup.summary.old_admin_total),
      brNumber(backup.summary.new_admin_total),
      brNumber(backup.summary.diff_admin_total),
    ]
      .map(csvCell)
      .join(';')
  );

  if (backup.summary.courier_summaries?.length) {
    lines.push('');
    lines.push(csvCell('RESUMO POR MOTOBOY (ACERTO QUINZENAL)'));
    lines.push(
      ['Motoboy', 'Corridas', 'Antes (R$)', 'Depois (R$)', 'Diferença (R$)']
        .map(csvCell)
        .join(';')
    );
    for (const cs of backup.summary.courier_summaries) {
      lines.push(
        [
          cs.courier_name,
          cs.orders_count,
          brNumber(cs.old_amount),
          brNumber(cs.new_amount),
          brNumber(cs.diff_amount),
        ]
          .map(csvCell)
          .join(';')
      );
    }
  }

  const safeName = backup.client_name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toLowerCase();
  triggerDownload(
    `comprovante_acerto_${safeName}_${backup.id}.csv`,
    `\uFEFF${lines.join('\n')}`,
    'text/csv;charset=utf-8;'
  );
}

function exportBackupJson(backup: FullBackup) {
  const safeName = backup.client_name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toLowerCase();
  triggerDownload(
    `backup_original_${safeName}_${backup.id}.json`,
    JSON.stringify(backup, null, 2),
    'application/json;charset=utf-8;'
  );
}

function buildTextSummary(backup: FullBackup): string {
  const header = [
    `*COMPROVANTE DE AJUSTE DE TABELA — ACERTO*`,
    `Cliente: ${backup.client_name}`,
    `Tabela aplicada: ${backup.zone_name}`,
    `Data do ajuste: ${formatDateTime(backup.created_at)}`,
    `Backup ID: ${backup.id}`,
    backup.note ? `Obs: ${backup.note}` : null,
    ``,
    `*Resumo Geral (${backup.summary.orders_count} corridas alteradas):*`,
    `• Antes: ${formatCurrency(backup.summary.old_total)}`,
    `• Depois: ${formatCurrency(backup.summary.new_total)}`,
    `• Diferença: ${formatDiff(backup.summary.diff_total)}`,
    ``,
    `*Resumo por Motoboy:*`,
    ...backup.summary.courier_summaries.map(
      (c) =>
        `• ${c.courier_name} (${c.orders_count}): ${formatCurrency(c.old_amount)} → ${formatCurrency(c.new_amount)} (${formatDiff(c.diff_amount)})`
    ),
    ``,
    `*Detalhamento das Corridas:*`,
    ...backup.changes.map(
      (c) =>
        `• ${c.order_code} (${formatDateTime(c.created_at).slice(0, 10)}) ${c.pickup_neighborhood} → ${c.delivery_neighborhood}: ${formatCurrency(c.old_total_amount)} → ${formatCurrency(c.new_total_amount)} (${formatDiff(c.diff_total)}) [${c.courier_name}]`
    ),
  ].filter((x) => x !== null);
  return header.join('\n');
}

export default function ClientPriceRecalcModal({
  client,
  onClose,
  onApplied,
}: ClientPriceRecalcModalProps) {
  const [tab, setTab] = useState<'preview' | 'backups'>('preview');
  const [includePaid, setIncludePaid] = useState(true);
  const [includeCancelled, setIncludeCancelled] = useState(false);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [onlyChangedView, setOnlyChangedView] = useState(false);
  const [note, setNote] = useState('Acerto quinzenal conforme tabela vinculada ao cliente');

  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  const [backups, setBackups] = useState<BackupIndexEntry[]>([]);
  const [activeBackup, setActiveBackup] = useState<FullBackup | null>(null);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  async function loadPreview() {
    setLoading(true);
    setErr('');
    setConfirmApply(false);
    try {
      const data = await apiFetch<PreviewResponse>(
        `/api/admin/clients/${client.id}/recalculate-orders/preview`,
        {
          method: 'POST',
          body: JSON.stringify({
            includePaid,
            includeCancelled,
            dateFrom: dateFrom || undefined,
            dateTo: dateTo || undefined,
          }),
        }
      );
      setPreview(data);
      setSelectedIds(new Set(data.items.filter((i) => i.changed).map((i) => i.order_id)));
    } catch (e: any) {
      setErr(e?.message || 'Erro ao simular recálculo das corridas.');
      setPreview(null);
    } finally {
      setLoading(false);
    }
  }

  async function loadBackups() {
    setLoadingBackups(true);
    try {
      const res = await apiFetch<{ backups: BackupIndexEntry[] }>(
        `/api/admin/clients/${client.id}/recalculate-orders/backups`
      );
      setBackups(res.backups || []);
    } catch {
      setBackups([]);
    } finally {
      setLoadingBackups(false);
    }
  }

  async function openBackupDetail(backupId: string) {
    setErr('');
    try {
      const res = await apiFetch<{ backup: FullBackup }>(
        `/api/admin/clients/${client.id}/recalculate-orders/backups/${backupId}`
      );
      setActiveBackup(res.backup);
    } catch (e: any) {
      setErr(e?.message || 'Erro ao carregar backup.');
    }
  }

  useEffect(() => {
    void loadPreview();
    void loadBackups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.id]);

  const selectedItems = useMemo(() => {
    if (!preview) return [];
    return preview.items.filter((i) => i.changed && selectedIds.has(i.order_id));
  }, [preview, selectedIds]);

  const selectedTotals = useMemo(() => {
    const oldTotal = Number(selectedItems.reduce((s, i) => s + i.old_total_amount, 0).toFixed(2));
    const newTotal = Number(selectedItems.reduce((s, i) => s + i.new_total_amount, 0).toFixed(2));
    const oldCourier = Number(selectedItems.reduce((s, i) => s + i.old_courier_amount, 0).toFixed(2));
    const newCourier = Number(selectedItems.reduce((s, i) => s + i.new_courier_amount, 0).toFixed(2));
    const courierMap = new Map<string, CourierSummary>();
    for (const item of selectedItems) {
      const key = item.courier_id ? `id:${item.courier_id}` : `name:${item.courier_name}`;
      const existing = courierMap.get(key) || {
        courier_id: item.courier_id,
        courier_name: item.courier_name,
        orders_count: 0,
        old_amount: 0,
        new_amount: 0,
        diff_amount: 0,
      };
      existing.orders_count += 1;
      existing.old_amount = Number((existing.old_amount + item.old_courier_amount).toFixed(2));
      existing.new_amount = Number((existing.new_amount + item.new_courier_amount).toFixed(2));
      existing.diff_amount = Number((existing.new_amount - existing.old_amount).toFixed(2));
      courierMap.set(key, existing);
    }
    return {
      count: selectedItems.length,
      oldTotal,
      newTotal,
      diffTotal: Number((newTotal - oldTotal).toFixed(2)),
      oldCourier,
      newCourier,
      diffCourier: Number((newCourier - oldCourier).toFixed(2)),
      couriers: Array.from(courierMap.values()).sort((a, b) =>
        a.courier_name.localeCompare(b.courier_name, 'pt-BR')
      ),
    };
  }, [selectedItems]);

  const displayedItems = useMemo(() => {
    if (!preview) return [];
    return onlyChangedView ? preview.items.filter((i) => i.changed) : preview.items;
  }, [preview, onlyChangedView]);

  function toggleRow(orderId: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  }

  function selectAllChanged() {
    if (!preview) return;
    setSelectedIds(new Set(preview.items.filter((i) => i.changed).map((i) => i.order_id)));
  }

  function selectOnlyInTableChanged() {
    if (!preview) return;
    setSelectedIds(
      new Set(
        preview.items
          .filter(
            (i) =>
              i.changed &&
              (i.pricing_rule === 'golden_rule_zones' || i.pricing_rule === 'same_zone')
          )
          .map((i) => i.order_id)
      )
    );
  }

  async function handleApply() {
    if (!preview || selectedItems.length === 0) return;
    setApplying(true);
    setErr('');
    setMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; backup: FullBackup }>(
        `/api/admin/clients/${client.id}/recalculate-orders/apply`,
        {
          method: 'POST',
          body: JSON.stringify({
            orderIds: selectedItems.map((i) => i.order_id),
            includePaid,
            includeCancelled,
            dateFrom: dateFrom || undefined,
            dateTo: dateTo || undefined,
            note,
          }),
        }
      );
      setConfirmApply(false);
      setActiveBackup(res.backup);
      setTab('backups');
      setMsg(
        `Backup salvo (${res.backup.id}) e ${res.backup.summary.orders_count} corrida(s) atualizada(s) com sucesso!`
      );
      await loadBackups();
      await onApplied();
    } catch (e: any) {
      setErr(e?.message || 'Erro ao aplicar recálculo.');
    } finally {
      setApplying(false);
    }
  }

  async function handleRestore(backupId: string) {
    setRestoringId(backupId);
    setErr('');
    setMsg('');
    try {
      const res = await apiFetch<{ ok: boolean; restoredCount: number; backup: FullBackup }>(
        `/api/admin/clients/${client.id}/recalculate-orders/backups/${backupId}/restore`,
        { method: 'POST' }
      );
      setConfirmRestoreId(null);
      setActiveBackup(res.backup);
      setMsg(`Backup restaurado! ${res.restoredCount} corrida(s) voltaram aos valores originais.`);
      await loadBackups();
      await loadPreview();
      await onApplied();
    } catch (e: any) {
      setErr(e?.message || 'Erro ao restaurar backup.');
    } finally {
      setRestoringId(null);
    }
  }

  async function handleCopySummary(backup: FullBackup) {
    try {
      await navigator.clipboard.writeText(buildTextSummary(backup));
      setCopiedId(backup.id);
      setTimeout(() => setCopiedId(null), 2500);
    } catch {
      setErr('Não foi possível copiar automaticamente. Use o botão Baixar CSV.');
    }
  }

  return (
    <div className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 bg-zinc-950 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm sm:text-base font-bold">
              <Calculator className="w-5 h-5 text-orange-400 shrink-0" />
              <span className="truncate">Recalcular Corridas pela Tabela do Cliente</span>
            </div>
            <div className="text-xs text-zinc-400 mt-0.5 truncate">
              {client.full_name} ({client.registration_number})
              {preview?.zone ? ` · Tabela vinculada: ${preview.zone.name}` : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-300"
            aria-label="Fechar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-4 sm:px-6 pt-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2 bg-zinc-50 dark:bg-zinc-950 shrink-0">
          <button
            type="button"
            onClick={() => setTab('preview')}
            className={`px-3 py-2 text-xs font-bold border-b-2 transition-colors ${
              tab === 'preview'
                ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
          >
            1. Simular e Atualizar
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('backups');
              void loadBackups();
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 transition-colors ${
              tab === 'backups'
                ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            2. Backups e Comprovantes ({backups.length})
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-4">
          {err && (
            <div className="rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 px-3.5 py-2.5 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{err}</span>
            </div>
          )}
          {msg && (
            <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 px-3.5 py-2.5 text-xs flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{msg}</span>
            </div>
          )}

          {tab === 'preview' ? (
            <>
              {/* Safety notice */}
              <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 px-3.5 py-2.5 text-xs text-blue-900 dark:text-blue-200 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                <span>
                  Altera <strong>somente</strong> as corridas selecionadas de{' '}
                  <strong>{client.full_name}</strong>. Antes de gravar qualquer valor, o sistema
                  salva um <strong>backup completo automático</strong> e registra cada alteração no
                  histórico de auditoria (com comprovante baixável e opção de restaurar).
                </span>
              </div>

              {/* Filters */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3">
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 mb-1">
                    Data inicial (opcional)
                  </label>
                  <input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 mb-1">
                    Data final (opcional)
                  </label>
                  <input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                  />
                </div>
                <div className="sm:col-span-4 flex flex-col gap-1.5 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includePaid}
                      onChange={(e) => setIncludePaid(e.target.checked)}
                      className="rounded border-zinc-400"
                    />
                    <span>Incluir corridas já marcadas como pagas</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeCancelled}
                      onChange={(e) => setIncludeCancelled(e.target.checked)}
                      className="rounded border-zinc-400"
                    />
                    <span>Incluir canceladas</span>
                  </label>
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="button"
                    onClick={() => void loadPreview()}
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-bold hover:opacity-90 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                    {loading ? 'Lendo...' : 'Simular'}
                  </button>
                </div>
              </div>

              {loading && !preview ? (
                <div className="py-12 text-center text-xs text-zinc-500">
                  Calculando valores pela tabela do cliente...
                </div>
              ) : preview ? (
                <>
                  {/* KPI Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3">
                      <div className="text-[11px] text-zinc-500">Selecionadas p/ alterar</div>
                      <div className="text-lg font-bold tabular-nums mt-0.5">
                        {selectedTotals.count}{' '}
                        <span className="text-xs font-normal text-zinc-500">
                          / {preview.items.length}
                        </span>
                      </div>
                    </div>
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3">
                      <div className="text-[11px] text-zinc-500">Total Antes (selecionadas)</div>
                      <div className="text-lg font-bold tabular-nums mt-0.5 text-zinc-700 dark:text-zinc-300">
                        {formatCurrency(selectedTotals.oldTotal)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3">
                      <div className="text-[11px] text-zinc-500">Total Depois (tabela)</div>
                      <div className="text-lg font-bold tabular-nums mt-0.5 text-purple-800 dark:text-purple-300">
                        {formatCurrency(selectedTotals.newTotal)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3">
                      <div className="text-[11px] text-zinc-500">Diferença Cliente</div>
                      <div
                        className={`text-lg font-bold tabular-nums mt-0.5 ${
                          selectedTotals.diffTotal > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : selectedTotals.diffTotal < 0
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-zinc-500'
                        }`}
                      >
                        {formatDiff(selectedTotals.diffTotal)}
                      </div>
                    </div>
                  </div>

                  {/* Per-courier summary */}
                  {selectedTotals.couriers.length > 0 && (
                    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 overflow-hidden">
                      <div className="px-3 py-2 bg-zinc-100 dark:bg-zinc-950 text-xs font-bold text-zinc-700 dark:text-zinc-200">
                        Impacto no Repasse por Motoboy (selecionadas)
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead className="bg-zinc-50 dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                            <tr>
                              <th className="text-left px-3 py-1.5">Motoboy</th>
                              <th className="text-center px-3 py-1.5">Corridas</th>
                              <th className="text-right px-3 py-1.5">Antes</th>
                              <th className="text-right px-3 py-1.5">Depois</th>
                              <th className="text-right px-3 py-1.5">Diferença</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                            {selectedTotals.couriers.map((cs) => (
                              <tr key={`${cs.courier_id ?? cs.courier_name}`}>
                                <td className="px-3 py-1.5 font-medium">{cs.courier_name}</td>
                                <td className="px-3 py-1.5 text-center tabular-nums">
                                  {cs.orders_count}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                                  {formatCurrency(cs.old_amount)}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono font-semibold tabular-nums">
                                  {formatCurrency(cs.new_amount)}
                                </td>
                                <td
                                  className={`px-3 py-1.5 text-right font-mono font-bold tabular-nums ${
                                    cs.diff_amount > 0
                                      ? 'text-emerald-600'
                                      : cs.diff_amount < 0
                                      ? 'text-red-600'
                                      : 'text-zinc-400'
                                  }`}
                                >
                                  {formatDiff(cs.diff_amount)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Quick selection toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={selectAllChanged}
                        className="px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 font-semibold"
                      >
                        Marcar todas com diferença ({preview.summary.changed_count})
                      </button>
                      {preview.summary.out_of_table_count > 0 && (
                        <button
                          type="button"
                          onClick={selectOnlyInTableChanged}
                          className="px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 font-semibold"
                        >
                          Somente bairros na tabela
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set())}
                        className="px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500"
                      >
                        Limpar seleção
                      </button>
                    </div>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-zinc-600 dark:text-zinc-300">
                      <input
                        type="checkbox"
                        checked={onlyChangedView}
                        onChange={(e) => setOnlyChangedView(e.target.checked)}
                        className="rounded border-zinc-400"
                      />
                      <span>Mostrar apenas com diferença</span>
                    </label>
                  </div>

                  {/* Orders comparison table */}
                  {displayedItems.length === 0 ? (
                    <div className="py-8 text-center text-xs text-zinc-500 border border-dashed border-zinc-300 dark:border-zinc-700 rounded-xl">
                      Nenhuma corrida encontrada com os filtros atuais.
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
                      <table className="w-full text-xs">
                        <thead className="bg-zinc-950 text-zinc-200 sticky top-0 z-10">
                          <tr>
                            <th className="px-2.5 py-2 w-8"></th>
                            <th className="text-left px-2.5 py-2">Código / Data</th>
                            <th className="text-left px-2.5 py-2">Rota / Regra</th>
                            <th className="text-left px-2.5 py-2">Motoboy</th>
                            <th className="text-right px-2.5 py-2">Antes</th>
                            <th className="text-right px-2.5 py-2">Novo</th>
                            <th className="text-right px-2.5 py-2">Dif.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                          {displayedItems.map((item) => {
                            const isChecked = item.changed && selectedIds.has(item.order_id);
                            const isOutOfTable =
                              item.pricing_rule === 'out_of_table_km' ||
                              item.pricing_rule === 'fallback';
                            return (
                              <tr
                                key={item.order_id}
                                className={
                                  !item.changed
                                    ? 'opacity-60'
                                    : isChecked
                                    ? 'bg-orange-50/40 dark:bg-orange-950/15'
                                    : ''
                                }
                              >
                                <td className="px-2.5 py-2 text-center">
                                  <input
                                    type="checkbox"
                                    disabled={!item.changed}
                                    checked={isChecked}
                                    onChange={() => toggleRow(item.order_id)}
                                    className="rounded border-zinc-400"
                                  />
                                </td>
                                <td className="px-2.5 py-2 whitespace-nowrap">
                                  <div className="font-mono font-bold text-purple-800 dark:text-purple-300">
                                    {item.order_code}
                                  </div>
                                  <div className="text-[10px] text-zinc-500">
                                    {formatDateTime(item.created_at)}
                                    {item.is_paid === 1 ? ' · Pago' : ''}
                                  </div>
                                </td>
                                <td className="px-2.5 py-2">
                                  <div className="font-medium">
                                    {item.pickup_neighborhood || '-'} →{' '}
                                    {item.delivery_neighborhood || '-'}
                                    {item.has_return === 1 ? ' (c/ retorno)' : ''}
                                    {item.is_full === 1 ? ' (FULL)' : ''}
                                  </div>
                                  <div
                                    className={`text-[10px] ${
                                      isOutOfTable
                                        ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                        : 'text-emerald-600 dark:text-emerald-400'
                                    }`}
                                  >
                                    {ruleLabel(item.pricing_rule, item.distance_km)}
                                    {item.old_zone_name && item.old_zone_name !== item.new_zone_name
                                      ? ` · era "${item.old_zone_name}"`
                                      : ''}
                                  </div>
                                </td>
                                <td className="px-2.5 py-2 whitespace-nowrap">
                                  <div>{item.courier_name}</div>
                                  <div className="text-[10px] text-zinc-500 font-mono">
                                    {formatCurrency(item.old_courier_amount)} →{' '}
                                    {formatCurrency(item.new_courier_amount)}
                                  </div>
                                </td>
                                <td className="px-2.5 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                                  {formatCurrency(item.old_total_amount)}
                                </td>
                                <td className="px-2.5 py-2 text-right font-mono font-bold tabular-nums whitespace-nowrap text-purple-800 dark:text-purple-300">
                                  {formatCurrency(item.new_total_amount)}
                                </td>
                                <td
                                  className={`px-2.5 py-2 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                                    item.diff_total > 0
                                      ? 'text-emerald-600'
                                      : item.diff_total < 0
                                      ? 'text-red-600'
                                      : 'text-zinc-400'
                                  }`}
                                >
                                  {item.changed ? formatDiff(item.diff_total) : 'OK'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Observation note */}
                  <div>
                    <label className="block text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 mb-1">
                      Observação para o comprovante e histórico de auditoria
                    </label>
                    <input
                      type="text"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={300}
                      placeholder="Ex: Acerto 1ª quinzena conforme tabela acordada"
                      className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs"
                    />
                  </div>
                </>
              ) : null}
            </>
          ) : (
            /* Backups & Reports tab */
            <div className="space-y-4">
              {loadingBackups ? (
                <div className="py-10 text-center text-xs text-zinc-500">
                  Carregando backups...
                </div>
              ) : backups.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-500 border border-dashed border-zinc-300 dark:border-zinc-700 rounded-xl">
                  Nenhum recálculo foi executado ainda para este cliente.
                </div>
              ) : (
                <div className="space-y-2">
                  {backups.map((b) => (
                    <div
                      key={b.id}
                      className={`rounded-xl border p-3 flex flex-wrap items-center justify-between gap-3 ${
                        activeBackup?.id === b.id
                          ? 'border-orange-400 bg-orange-50/40 dark:bg-orange-950/20'
                          : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold flex flex-wrap items-center gap-2">
                          <span className="font-mono text-purple-800 dark:text-purple-300">
                            {b.id}
                          </span>
                          <span className="text-zinc-500 font-normal">
                            {formatDateTime(b.created_at)}
                          </span>
                          {b.restored_at && (
                            <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-900/40 px-2 py-0.5 rounded">
                              RESTAURADO em {formatDateTime(b.restored_at)}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-zinc-600 dark:text-zinc-300 mt-0.5">
                          Tabela: <strong>{b.zone_name}</strong> · {b.orders_count} corrida(s) ·{' '}
                          <span className="font-mono">
                            {formatCurrency(b.old_total)} → {formatCurrency(b.new_total)} (
                            {formatDiff(b.diff_total)})
                          </span>
                        </div>
                        {b.note && (
                          <div className="text-[11px] text-zinc-500 mt-0.5">Obs: {b.note}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void openBackupDetail(b.id)}
                        className="px-3 py-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-bold hover:opacity-90"
                      >
                        Abrir Comprovante
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {activeBackup && (
                <div className="rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-purple-900 dark:text-purple-300">
                        Comprovante: {activeBackup.id}
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        Aplicado por {activeBackup.created_by_name} em{' '}
                        {formatDateTime(activeBackup.created_at)} · Tabela:{' '}
                        <strong>{activeBackup.zone_name}</strong>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => exportBackupCsv(activeBackup)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        Baixar Comprovante (CSV)
                      </button>
                      <button
                        type="button"
                        onClick={() => exportBackupJson(activeBackup)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-semibold"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Backup Original (JSON)
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopySummary(activeBackup)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-semibold"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        {copiedId === activeBackup.id ? 'Copiado!' : 'Copiar Resumo WhatsApp'}
                      </button>
                    </div>
                  </div>

                  {/* Changes detail table */}
                  <div className="max-h-60 overflow-auto border border-zinc-200 dark:border-zinc-800 rounded-lg">
                    <table className="w-full text-xs">
                      <thead className="bg-zinc-900 text-zinc-200 sticky top-0">
                        <tr>
                          <th className="text-left px-2.5 py-1.5">Código</th>
                          <th className="text-left px-2.5 py-1.5">Rota</th>
                          <th className="text-left px-2.5 py-1.5">Motoboy</th>
                          <th className="text-right px-2.5 py-1.5">Antes</th>
                          <th className="text-right px-2.5 py-1.5">Depois</th>
                          <th className="text-right px-2.5 py-1.5">Dif.</th>
                          <th className="text-right px-2.5 py-1.5">Motoboy Antes → Depois</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                        {activeBackup.changes.map((c) => (
                          <tr key={c.order_id}>
                            <td className="px-2.5 py-1.5 font-mono font-semibold">
                              {c.order_code}
                            </td>
                            <td className="px-2.5 py-1.5">
                              {c.pickup_neighborhood} → {c.delivery_neighborhood}
                            </td>
                            <td className="px-2.5 py-1.5">{c.courier_name}</td>
                            <td className="px-2.5 py-1.5 text-right font-mono">
                              {formatCurrency(c.old_total_amount)}
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono font-bold">
                              {formatCurrency(c.new_total_amount)}
                            </td>
                            <td
                              className={`px-2.5 py-1.5 text-right font-mono font-bold ${
                                c.diff_total > 0
                                  ? 'text-emerald-600'
                                  : c.diff_total < 0
                                  ? 'text-red-600'
                                  : 'text-zinc-400'
                              }`}
                            >
                              {formatDiff(c.diff_total)}
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono text-[11px]">
                              {formatCurrency(c.old_courier_amount)} →{' '}
                              {formatCurrency(c.new_courier_amount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Rollback */}
                  {!activeBackup.restored_at && (
                    <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-end gap-2">
                      {confirmRestoreId === activeBackup.id ? (
                        <>
                          <span className="text-xs text-red-600 dark:text-red-400 font-semibold">
                            Confirmar restauração dos valores antigos?
                          </span>
                          <button
                            type="button"
                            onClick={() => setConfirmRestoreId(null)}
                            className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            disabled={restoringId === activeBackup.id}
                            onClick={() => void handleRestore(activeBackup.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold disabled:opacity-50"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            {restoringId === activeBackup.id
                              ? 'Restaurando...'
                              : 'Sim, Restaurar'}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRestoreId(activeBackup.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-semibold"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Restaurar Backup (Desfazer)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            Fechar
          </button>

          {tab === 'preview' && preview && (
            <div className="flex flex-wrap items-center gap-2">
              {confirmApply ? (
                <>
                  <span className="text-xs font-semibold text-orange-700 dark:text-orange-300">
                    Salvar backup e atualizar {selectedTotals.count} corrida(s)?
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfirmApply(false)}
                    disabled={applying}
                    className="px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApply()}
                    disabled={applying || selectedTotals.count === 0}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    {applying ? 'Salvando backup e aplicando...' : 'Confirmar Backup + Atualizar'}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmApply(true)}
                  disabled={applying || loading || selectedTotals.count === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold disabled:opacity-50"
                >
                  <ShieldCheck className="w-4 h-4" />
                  Fazer Backup e Atualizar {selectedTotals.count} Corrida(s)
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
