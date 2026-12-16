import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Check, Download, FileSpreadsheet, Pencil, Plus, RotateCcw, Save, Trash2, Upload, X } from 'lucide-react';
import { apiFetch } from '../../utils/api';
import {
  exportZoneToCsv,
  parseLocalSpreadsheetFile,
  printZoneTablePdf,
} from '../../utils/tableImportExport';
import type { AppSettings, Zone } from '../../types';

interface ZonesPanelProps {
  zones: Zone[];
  settings: AppSettings;
  companyName: string;
  onRefresh: () => Promise<void>;
}

interface EditableRate {
  id?: number;
  neighborhood: string;
  city: string;
  outbound_price: string;
  return_price: string;
}

function zoneRatesToDraft(zone: Zone): EditableRate[] {
  return zone.rates.map((r) => ({
    id: r.id,
    neighborhood: r.neighborhood,
    city: r.city,
    outbound_price: String(r.outbound_price ?? 0),
    return_price: String(r.return_price ?? 0),
  }));
}

function parsePriceInput(raw: string): number | null {
  const cleaned = String(raw ?? '')
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
    .trim();
  if (!cleaned) return 0;
  const normalized = cleaned.includes(',')
    ? cleaned.replace(/\./g, '').replace(',', '.')
    : cleaned;
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0) return null;
  return Number(num.toFixed(2));
}

export default function ZonesPanel({ zones, settings, companyName, onRefresh }: ZonesPanelProps) {
  const [selectedZoneId, setSelectedZoneId] = useState<number | null>(zones[0]?.id ?? null);
  const [newZoneName, setNewZoneName] = useState('');
  const [newZoneDesc, setNewZoneDesc] = useState('');
  const [ratesDraft, setRatesDraft] = useState<EditableRate[]>([]);
  const [unsavedDraftsByZone, setUnsavedDraftsByZone] = useState<Record<number, EditableRate[]>>({});
  const lastLoadedZoneIdRef = useRef<number | null>(null);
  const [fixedReturnInput, setFixedReturnInput] = useState(
    String(settings.fixed_return_fee ?? 7.0)
  );
  const [kmRateInput, setKmRateInput] = useState(
    String(settings.out_of_table_km_rate ?? 2.25)
  );
  const [globalPricingDirty, setGlobalPricingDirty] = useState(false);
  const [savingGlobalRates, setSavingGlobalRates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDeleteZone, setConfirmDeleteZone] = useState<Zone | null>(null);
  const [confirmDeleteRate, setConfirmDeleteRate] = useState<{
    idx: number;
    row: EditableRate;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [editingZoneName, setEditingZoneName] = useState(false);
  const [renameZoneName, setRenameZoneName] = useState('');
  const [renameZoneDesc, setRenameZoneDesc] = useState('');
  const [renamingZone, setRenamingZone] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!globalPricingDirty) {
      setFixedReturnInput(String(settings.fixed_return_fee ?? 7.0));
      setKmRateInput(String(settings.out_of_table_km_rate ?? 2.25));
    }
  }, [settings.fixed_return_fee, settings.out_of_table_km_rate, globalPricingDirty]);

  const selectedZone = zones.find((z) => z.id === selectedZoneId) || zones[0] || null;
  const hasUnsavedRates = selectedZone ? Boolean(unsavedDraftsByZone[selectedZone.id]) : false;

  const updateCurrentDraft = (updater: EditableRate[] | ((prev: EditableRate[]) => EditableRate[])) => {
    if (!selectedZone) return;
    const zoneId = selectedZone.id;
    const next = typeof updater === 'function' ? updater(ratesDraft) : updater;
    setRatesDraft(next);
    setUnsavedDraftsByZone((map) => ({ ...map, [zoneId]: next }));
  };

  useEffect(() => {
    if (!selectedZone) {
      lastLoadedZoneIdRef.current = null;
      setRatesDraft([]);
      setEditingZoneName(false);
      return;
    }

    const switchedZone = lastLoadedZoneIdRef.current !== selectedZone.id;
    if (switchedZone) {
      lastLoadedZoneIdRef.current = selectedZone.id;
      setSelectedZoneId(selectedZone.id);
      setEditingZoneName(false);
      setRenameZoneName(selectedZone.name);
      setRenameZoneDesc(selectedZone.description || '');
      const savedLocalDraft = unsavedDraftsByZone[selectedZone.id];
      setRatesDraft(savedLocalDraft ? savedLocalDraft : zoneRatesToDraft(selectedZone));
      return;
    }

    // Background refresh for the same zone: NEVER overwrite unsaved local edits or active rename
    if (!editingZoneName) {
      setRenameZoneName(selectedZone.name);
      setRenameZoneDesc(selectedZone.description || '');
    }
    if (!unsavedDraftsByZone[selectedZone.id]) {
      setRatesDraft(zoneRatesToDraft(selectedZone));
    }
  }, [selectedZone?.id, zones]);

  async function handleRenameZone() {
    if (!selectedZone) return;
    const trimmed = renameZoneName.trim();
    if (!trimmed) {
      setErr('Informe o nome da zona.');
      return;
    }
    setRenamingZone(true);
    setErr('');
    setMsg('');
    try {
      await apiFetch(`/api/zones/${selectedZone.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name: trimmed, description: renameZoneDesc.trim() }),
      });
      await onRefresh();
      setEditingZoneName(false);
      setMsg(`Nome da zona atualizado para "${trimmed}".`);
    } catch (error: any) {
      setErr(error.message || 'Erro ao renomear zona.');
    } finally {
      setRenamingZone(false);
    }
  }

  async function handleCreateZone() {
    if (!newZoneName.trim()) return;
    setErr('');
    setMsg('');
    try {
      const data = await apiFetch<{ zone: Zone }>('/api/zones', {
        method: 'POST',
        body: JSON.stringify({ name: newZoneName.trim(), description: newZoneDesc.trim() }),
      });
      setNewZoneName('');
      setNewZoneDesc('');
      await onRefresh();
      setSelectedZoneId(data.zone.id);
      setMsg(`Zona "${data.zone.name}" criada.`);
    } catch (error: any) {
      setErr(error.message || 'Erro ao criar zona.');
    }
  }

  async function handleConfirmDeleteZone() {
    if (!confirmDeleteZone) return;
    setDeleting(true);
    setErr('');
    setMsg('');
    try {
      await apiFetch(`/api/zones/${confirmDeleteZone.id}`, { method: 'DELETE' });
      const deletedName = confirmDeleteZone.name;
      setConfirmDeleteZone(null);
      await onRefresh();
      setSelectedZoneId(null);
      setMsg(`Zona "${deletedName}" excluída da tabela e registrada no Histórico Geral.`);
    } catch (error: any) {
      setErr(error.message || 'Erro ao remover zona.');
    } finally {
      setDeleting(false);
    }
  }

  function handleConfirmDeleteRate() {
    if (!confirmDeleteRate || !selectedZone) return;
    const { idx, row } = confirmDeleteRate;
    setErr('');
    updateCurrentDraft((prev) => prev.filter((_, i) => i !== idx));
    setConfirmDeleteRate(null);
    setMsg(
      `Linha "${row.neighborhood || 'Sem nome'}" removida do rascunho. Clique em "SALVAR" para confirmar definitivamente no banco.`
    );
  }

  function handleDiscardRates() {
    if (!selectedZone) return;
    const zoneId = selectedZone.id;
    setUnsavedDraftsByZone((map) => {
      const next = { ...map };
      delete next[zoneId];
      return next;
    });
    setRatesDraft(zoneRatesToDraft(selectedZone));
    setErr('');
    setMsg('Alterações não salvas descartadas. Valores originais restaurados.');
  }

  async function handleSaveRates() {
    if (!selectedZone) return;
    setErr('');
    setMsg('');

    const payloadRates: Array<{
      id?: number;
      neighborhood: string;
      city: string;
      outbound_price: number;
      return_price: number;
    }> = [];

    for (let i = 0; i < ratesDraft.length; i++) {
      const row = ratesDraft[i];
      const outbound = parsePriceInput(row.outbound_price);
      const ret = parsePriceInput(row.return_price);
      if (outbound === null || ret === null) {
        setErr(
          `Valor inválido na linha ${i + 1} (${row.neighborhood || 'Sem nome'}). Use apenas números positivos.`
        );
        return;
      }
      payloadRates.push({
        id: row.id,
        neighborhood: row.neighborhood,
        city: row.city,
        outbound_price: outbound,
        return_price: ret,
      });
    }

    setSaving(true);
    try {
      const zoneId = selectedZone.id;
      await apiFetch(`/api/zones/${zoneId}/rates`, {
        method: 'PUT',
        body: JSON.stringify({ rates: payloadRates }),
      });
      setUnsavedDraftsByZone((map) => {
        const next = { ...map };
        delete next[zoneId];
        return next;
      });
      await onRefresh();
      setMsg('Tabela salva com sucesso no banco.');
    } catch (error: any) {
      setErr(error.message || 'Erro ao salvar tabela.');
    } finally {
      setSaving(false);
    }
  }

  async function handleImportFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr('');
    setMsg('');
    try {
      const imported = await parseLocalSpreadsheetFile(file);
      if (imported.length === 0) {
        setErr('Nenhuma linha válida encontrada. Use colunas: Bairro, Cidade, Valor de Ida, Valor de Retorno.');
        return;
      }
      updateCurrentDraft(
        imported.map((r) => ({
          neighborhood: r.neighborhood,
          city: r.city,
          outbound_price: String(r.outbound_price ?? 0),
          return_price: String(r.return_price ?? 0),
        }))
      );
      setMsg(
        `${imported.length} linhas importadas localmente do seu aparelho (custo zero). Confira abaixo e clique em "SALVAR".`
      );
    } catch (error: any) {
      setErr(error.message || 'Erro ao ler planilha local.');
    }
  }

  async function handleSaveGlobalPricing() {
    const fixedReturn = parsePriceInput(fixedReturnInput);
    const kmRate = parsePriceInput(kmRateInput);
    if (fixedReturn === null || kmRate === null) {
      setErr('Informe valores válidos para Retorno Fixo e Valor por Quilômetro.');
      return;
    }
    setSavingGlobalRates(true);
    setErr('');
    setMsg('');
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          fixed_return_fee: fixedReturn,
          out_of_table_km_rate: kmRate,
        }),
      });
      setGlobalPricingDirty(false);
      await onRefresh();
      setMsg('Valores globais salvos com sucesso em todo o sistema!');
    } catch (error: any) {
      setErr(error.message || 'Erro ao atualizar valores.');
    } finally {
      setSavingGlobalRates(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Editable Fixed Return & Out-of-table KM Rate */}
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
        <div>
          <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
            Valores de Retorno e Fora da Tabela
          </h3>
          <p className="text-xs text-blue-700 dark:text-blue-300">
            Alterando aqui, os novos valores entram em vigor automaticamente em todo o aplicativo.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-4">
            <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
              Valor de Retorno Fixo (R$)
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={fixedReturnInput}
              onChange={(e) => {
                setFixedReturnInput(e.target.value);
                setGlobalPricingDirty(true);
              }}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
          </div>

          <div className="sm:col-span-5">
            <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
              Valor por Quilômetro (endereço fora da tabela) (R$)
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={kmRateInput}
              onChange={(e) => {
                setKmRateInput(e.target.value);
                setGlobalPricingDirty(true);
              }}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
          </div>

          <div className="sm:col-span-3">
            <button
              type="button"
              onClick={handleSaveGlobalPricing}
              disabled={savingGlobalRates}
              className={`w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-white text-sm font-bold transition-colors ${
                globalPricingDirty
                  ? 'bg-emerald-600 hover:bg-emerald-700 ring-2 ring-emerald-400/60'
                  : 'bg-orange-600 hover:bg-orange-700'
              }`}
            >
              <Save className="w-4 h-4" />
              {savingGlobalRates ? 'Salvando...' : 'SALVAR'}
            </button>
          </div>
        </div>
      </div>

      {/* Create Unlimited Zones */}
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
        <div>
          <h3 className="font-display text-lg font-bold text-purple-900 dark:text-purple-300">
            Gerenciamento de Zonas (Ilimitadas)
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Crie quantas zonas/tabelas de preço quiser. A importação de CSV ou Excel ocorre 100% no seu aparelho, sem consumir créditos.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <input
            type="text"
            value={newZoneName}
            onChange={(e) => setNewZoneName(e.target.value)}
            placeholder="Nome da nova zona (ex: Zona Norte Especial)"
            className="sm:col-span-5 px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
          />
          <input
            type="text"
            value={newZoneDesc}
            onChange={(e) => setNewZoneDesc(e.target.value)}
            placeholder="Descrição opcional"
            className="sm:col-span-4 px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
          />
          <button
            type="button"
            onClick={handleCreateZone}
            className="sm:col-span-3 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold"
          >
            <Plus className="w-4 h-4" />
            Criar Zona
          </button>
        </div>

        {/* Zone Tabs */}
        <div className="flex flex-wrap gap-2 pt-2">
          {zones.map((z) => {
            const isDirty = Boolean(unsavedDraftsByZone[z.id]);
            const rowCount = isDirty ? unsavedDraftsByZone[z.id].length : z.rates.length;
            return (
              <button
                key={z.id}
                type="button"
                onClick={() => setSelectedZoneId(z.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                  selectedZone?.id === z.id
                    ? 'bg-orange-600 text-white border-orange-600 shadow-sm'
                    : 'bg-zinc-100 dark:bg-zinc-950 text-purple-900 dark:text-purple-200 border-purple-200 dark:border-zinc-800 hover:bg-purple-50 dark:hover:bg-zinc-800'
                }`}
              >
                <span>
                  {z.name} ({rowCount})
                </span>
                {isDirty && (
                  <span
                    title="Possui alterações não salvas"
                    className={`w-2 h-2 rounded-full ${
                      selectedZone?.id === z.id ? 'bg-amber-200' : 'bg-orange-500'
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {msg && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 px-4 py-3 text-sm text-blue-800 dark:text-blue-200">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-sm text-red-700 dark:text-red-300">
          {err}
        </div>
      )}

      {/* Selected Zone Table */}
      {selectedZone && (
        <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              {editingZoneName ? (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={renameZoneName}
                    onChange={(e) => setRenameZoneName(e.target.value)}
                    placeholder="Novo nome da zona"
                    className="px-3 py-1.5 text-sm font-semibold rounded-lg border border-orange-400 dark:border-orange-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                  <input
                    type="text"
                    value={renameZoneDesc}
                    onChange={(e) => setRenameZoneDesc(e.target.value)}
                    placeholder="Descrição opcional"
                    className="px-3 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                  <button
                    type="button"
                    disabled={renamingZone}
                    onClick={handleRenameZone}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-60"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {renamingZone ? 'Salvando...' : 'Salvar Nome'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingZoneName(false);
                      setRenameZoneName(selectedZone.name);
                      setRenameZoneDesc(selectedZone.description || '');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  >
                    <X className="w-3.5 h-3.5" />
                    Cancelar
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <div>
                    <h4 className="font-display text-base font-bold text-purple-900 dark:text-purple-300">
                      {selectedZone.name}
                    </h4>
                    {selectedZone.description && (
                      <p className="text-xs text-zinc-500">{selectedZone.description}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRenameZoneName(selectedZone.name);
                      setRenameZoneDesc(selectedZone.description || '');
                      setEditingZoneName(true);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                    title="Editar nome desta zona"
                  >
                    <Pencil className="w-3 h-3" />
                    Renomear Zona
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 text-xs font-semibold cursor-pointer hover:bg-blue-100 dark:hover:bg-blue-900/40">
                <Upload className="w-3.5 h-3.5" />
                Importar Tabela (.CSV/.XLSX)
                <input
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  onChange={handleImportFile}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                onClick={() => exportZoneToCsv(selectedZone.name, selectedZone.rates)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
              >
                <Download className="w-3.5 h-3.5" />
                Exportar .CSV
              </button>

              <button
                type="button"
                onClick={() =>
                  printZoneTablePdf(selectedZone.name, selectedZone.rates, companyName)
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-purple-200 dark:border-purple-800 text-purple-700 dark:text-purple-300 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Exportar .PDF
              </button>

              {hasUnsavedRates && (
                <button
                  type="button"
                  onClick={handleDiscardRates}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Descartar
                </button>
              )}

              <button
                type="button"
                onClick={handleSaveRates}
                disabled={saving}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-white text-xs font-extrabold transition-colors disabled:opacity-50 ${
                  hasUnsavedRates
                    ? 'bg-emerald-600 hover:bg-emerald-700 ring-2 ring-emerald-400/60 shadow-sm'
                    : 'bg-orange-600 hover:bg-orange-700'
                }`}
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Salvando...' : 'SALVAR'}
              </button>

              {zones.length > 1 && (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteZone(selectedZone)}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                  title="Excluir zona"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Excluir Zona
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
            <table className="w-full text-sm">
              <thead className="bg-zinc-950 text-xs text-zinc-200">
                <tr>
                  <th className="text-left px-3 py-2.5">Bairro</th>
                  <th className="text-left px-3 py-2.5">Cidade</th>
                  <th className="text-right px-3 py-2.5">Valor de Ida (R$)</th>
                  <th className="text-right px-3 py-2.5">Valor de Retorno (R$)</th>
                  <th className="w-12"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {ratesDraft.map((row, idx) => (
                  <tr key={row.id ? `rate-${row.id}` : `new-${idx}`}>
                    <td className="px-2 py-1.5">
                      <input
                        type="text"
                        value={row.neighborhood}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateCurrentDraft((prev) => {
                            const next = [...prev];
                            next[idx] = { ...next[idx], neighborhood: val };
                            return next;
                          });
                        }}
                        placeholder="Bairro"
                        className="w-full px-2.5 py-1.5 text-sm rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="text"
                        value={row.city}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateCurrentDraft((prev) => {
                            const next = [...prev];
                            next[idx] = { ...next[idx], city: val };
                            return next;
                          });
                        }}
                        placeholder="Cidade"
                        className="w-full px-2.5 py-1.5 text-sm rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={row.outbound_price}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateCurrentDraft((prev) => {
                            const next = [...prev];
                            next[idx] = { ...next[idx], outbound_price: val };
                            return next;
                          });
                        }}
                        className="w-28 ml-auto block text-right px-2.5 py-1.5 text-sm font-mono rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={row.return_price}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateCurrentDraft((prev) => {
                            const next = [...prev];
                            next[idx] = { ...next[idx], return_price: val };
                            return next;
                          });
                        }}
                        className="w-28 ml-auto block text-right px-2.5 py-1.5 text-sm font-mono rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-center">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteRate({ idx, row })}
                        title="Remover bairro da tabela (salva ao clicar em SALVAR)"
                        className="p-1.5 rounded text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/40"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <button
            type="button"
            onClick={() =>
              updateCurrentDraft((prev) => [
                ...prev,
                { neighborhood: '', city: 'Curitiba', outbound_price: '18', return_price: '11' },
              ])
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40"
          >
            <Plus className="w-3.5 h-3.5" />
            Adicionar Bairro
          </button>

          <div
            className={`sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 bg-white/95 dark:bg-zinc-900/95 backdrop-blur px-4 py-3 shadow-lg ${
              hasUnsavedRates
                ? 'border-emerald-500 dark:border-emerald-600'
                : 'border-orange-300 dark:border-orange-800'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-zinc-600 dark:text-zinc-300">
              <span>
                {selectedZone.name} · {ratesDraft.length} bairro(s)
              </span>
              {hasUnsavedRates && (
                <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-900 dark:text-amber-200 font-bold">
                  Alterações pendentes — clique em SALVAR
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {hasUnsavedRates && (
                <button
                  type="button"
                  onClick={handleDiscardRates}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 text-xs font-semibold hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Descartar
                </button>
              )}
              <button
                type="button"
                onClick={handleSaveRates}
                disabled={saving}
                className={`inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg text-white text-xs font-extrabold transition-colors disabled:opacity-50 ${
                  hasUnsavedRates
                    ? 'bg-emerald-600 hover:bg-emerald-700 shadow-sm'
                    : 'bg-orange-600 hover:bg-orange-700'
                }`}
              >
                <Save className="w-4 h-4" />
                {saving ? 'Salvando...' : 'SALVAR'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirmar exclusão de Zona */}
      {confirmDeleteZone && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400">
              Excluir zona — {confirmDeleteZone.name}
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-300 overflow-y-auto">
              Tem certeza? Esta ação não pode ser desfeita.
            </p>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDeleteZone(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDeleteZone}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
              >
                {deleting ? 'Excluindo...' : 'Confirmar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirmar exclusão de Bairro / Valor da tabela */}
      {confirmDeleteRate && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-md w-full max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden p-5 sm:p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-red-700 dark:text-red-400">
              Excluir bairro ({confirmDeleteRate.row.neighborhood || 'linha'})
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-300 overflow-y-auto">
              Esta linha será removida da tabela. A exclusão só será gravada no banco quando você clicar em <strong>SALVAR</strong>.
            </p>
            <div className="flex justify-end gap-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmDeleteRate(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-zinc-300 dark:border-zinc-700"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDeleteRate}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
              >
                {deleting ? 'Excluindo...' : 'Confirmar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
