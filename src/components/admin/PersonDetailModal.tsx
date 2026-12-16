import { useEffect, useState, type FormEvent } from 'react';
import { Ban, Calculator, Download, Pencil, Phone, Save, Search, Trash2, Unlock, X } from 'lucide-react';
import { apiFetch } from '../../utils/api';
import { exportRowsToCsv } from '../../utils/tableImportExport';
import ClientPriceRecalcModal from './ClientPriceRecalcModal';
import SearchableSelect from '../SearchableSelect';
import { maskCnpj, maskCpf, maskPhone, maskRg } from '../../utils/masks';
import {
  formatClientPaymentSummary,
  formatCurrency,
  formatDateTime,
  formatPaymentMethodLabel,
  formatShortTimeOrDate,
  isPeriodicPaymentMethod,
} from '../../utils/geo';
import type {
  ClientPayment,
  Order,
  PaymentMethod,
  UserProfile,
  Zone,
} from '../../types';

interface PersonDetailModalProps {
  person: UserProfile;
  zones: Zone[];
  couriers?: UserProfile[];
  orders: Order[];
  payments: ClientPayment[];
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onRequestBlock?: (person: UserProfile) => void;
  onRequestDelete?: (person: UserProfile) => void;
}

export default function PersonDetailModal({
  person,
  zones,
  couriers = [],
  orders,
  payments,
  onClose,
  onUpdated,
  onRequestBlock,
  onRequestDelete,
}: PersonDetailModalProps) {
  const [fullName, setFullName] = useState(person.full_name);
  const [phone, setPhone] = useState(person.phone);
  const [email, setEmail] = useState(person.email);
  const [address, setAddress] = useState(person.address);
  const [neighborhood, setNeighborhood] = useState(person.neighborhood);
  const [city, setCity] = useState(person.city);
  const [cpf, setCpf] = useState(person.cpf);
  const [cnpj, setCnpj] = useState(person.cnpj);
  const [rg, setRg] = useState(person.rg || '');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(person.payment_method);
  const [paymentDueDate, setPaymentDueDate] = useState<string>(
    person.payment_due_date ? person.payment_due_date.slice(0, 10) : ''
  );
  const [zoneId, setZoneId] = useState<string>(
    person.assigned_zone_id ? String(person.assigned_zone_id) : ''
  );
  const [pixSlot, setPixSlot] = useState<1 | 2 | 3>(person.assigned_pix_slot || 1);
  const [plate, setPlate] = useState(person.plate);
  const [vehicleModel, setVehicleModel] = useState(person.vehicle_model);
  const [courierPercentStr, setCourierPercentStr] = useState(() =>
    String(person.courier_percent ?? 75)
  );
  const [adminPercentStr, setAdminPercentStr] = useState(() =>
    String(person.admin_percent ?? 25)
  );
  const [internalNotes, setInternalNotes] = useState(person.internal_notes || '');
  const [preferredCourierId, setPreferredCourierId] = useState<string>(
    person.preferred_courier_id ? String(person.preferred_courier_id) : ''
  );
  const [blockedCourierIds, setBlockedCourierIds] = useState<number[]>(
    Array.isArray(person.blocked_courier_ids) ? person.blocked_courier_ids : []
  );
  const [blockedCourierSearch, setBlockedCourierSearch] = useState('');
  const [role, setRole] = useState<'client' | 'courier'>(
    person.role === 'courier' ? 'courier' : 'client'
  );

  useEffect(() => {
    setZoneId(person.assigned_zone_id ? String(person.assigned_zone_id) : '');
    setPaymentMethod(person.payment_method);
    setPaymentDueDate(person.payment_due_date ? person.payment_due_date.slice(0, 10) : '');
    setPixSlot(person.assigned_pix_slot || 1);
  }, [person.id, person.assigned_zone_id, person.payment_method, person.payment_due_date, person.assigned_pix_slot]);

  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [showRecalcModal, setShowRecalcModal] = useState(false);

  // Quick manual price edit right inside client/courier history table
  const [quickEditOrder, setQuickEditOrder] = useState<Order | null>(null);
  const [quickEditTotal, setQuickEditTotal] = useState('');
  const [quickEditCourier, setQuickEditCourier] = useState('');
  const [quickEditCourierManual, setQuickEditCourierManual] = useState(false);
  const [quickEditReason, setQuickEditReason] = useState('');
  const [savingQuickEdit, setSavingQuickEdit] = useState(false);

  function openQuickPriceEdit(o: Order) {
    setQuickEditOrder(o);
    setQuickEditTotal(Number(o.total_amount || 0).toFixed(2));
    setQuickEditCourier(Number(o.courier_amount || 0).toFixed(2));
    setQuickEditCourierManual(false);
    setQuickEditReason('');
    setErr('');
  }

  async function handleSaveQuickPriceEdit(e: FormEvent) {
    e.preventDefault();
    if (!quickEditOrder) return;
    const parsedTot = parseFloat(quickEditTotal.replace(',', '.'));
    if (Number.isNaN(parsedTot) || parsedTot < 0) {
      setErr('Informe um valor total válido.');
      return;
    }
    const parsedCour = parseFloat(quickEditCourier.replace(',', '.'));
    if (quickEditCourierManual && (Number.isNaN(parsedCour) || parsedCour < 0 || parsedCour > parsedTot)) {
      setErr('O valor do motoboy deve estar entre R$ 0,00 e o valor total.');
      return;
    }
    setSavingQuickEdit(true);
    setErr('');
    setMsg('');
    try {
      await apiFetch(`/api/orders/${quickEditOrder.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          total_amount: Number(parsedTot.toFixed(2)),
          ...(quickEditCourierManual ? { courier_amount: Number(parsedCour.toFixed(2)) } : {}),
          ...(quickEditReason.trim() ? { price_edit_reason: quickEditReason.trim() } : {}),
        }),
      });
      const code = quickEditOrder.order_code;
      setQuickEditOrder(null);
      setMsg(`Valor da corrida ${code} atualizado para cliente, motoboy e Central!`);
      await onUpdated();
    } catch (e: any) {
      setErr(e?.message || 'Erro ao atualizar valor da corrida.');
    } finally {
      setSavingQuickEdit(false);
    }
  }

  function handleCourierPercentInput(raw: string) {
    setCourierPercentStr(raw);
    const parsed = parseFloat(raw.replace(',', '.'));
    if (!Number.isNaN(parsed)) {
      const clamped = Math.min(100, Math.max(0, Number(parsed.toFixed(2))));
      setAdminPercentStr(String(Number((100 - clamped).toFixed(2))));
    }
  }

  function handleAdminPercentInput(raw: string) {
    setAdminPercentStr(raw);
    const parsed = parseFloat(raw.replace(',', '.'));
    if (!Number.isNaN(parsed)) {
      const clamped = Math.min(100, Math.max(0, Number(parsed.toFixed(2))));
      setCourierPercentStr(String(Number((100 - clamped).toFixed(2))));
    }
  }

  function resolveValidatedSplit(): { courierPercent: number; adminPercent: number } | null {
    const rawCourier = parseFloat(courierPercentStr.replace(',', '.'));
    const rawAdmin = parseFloat(adminPercentStr.replace(',', '.'));
    if (Number.isNaN(rawCourier) || rawCourier < 0 || rawCourier > 100) return null;
    if (Number.isNaN(rawAdmin) || rawAdmin < 0 || rawAdmin > 100) return null;
    const courierPercent = Number(rawCourier.toFixed(2));
    const adminPercent = Number((100 - courierPercent).toFixed(2));
    return { courierPercent, adminPercent };
  }

  // Quick payment entry (for client)
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('pix');
  const [payNote, setPayNote] = useState('');
  const [recordingPay, setRecordingPay] = useState(false);

  const personOrders = orders.filter((o) =>
    person.role === 'courier' ? o.courier_id === person.id : o.client_id === person.id
  );
  const personPayments = payments.filter((p) => p.client_id === person.id);

  // Client rides & financial summary
  const clientDeliveredCount = personOrders.filter((o) => o.status === 'delivered').length;
  const clientCancelledCount = personOrders.filter((o) => o.status === 'cancelled').length;
  const clientActiveCount = personOrders.filter((o) =>
    ['waiting', 'accepted', 'collected', 'in_transit'].includes(o.status)
  ).length;
  const totalBilled = personOrders
    .filter((o) => o.status !== 'cancelled' || Number(o.cancel_fee || 0) > 0)
    .reduce(
      (acc, o) =>
        acc + (o.status === 'cancelled' ? Number(o.cancel_fee || 0) : Number(o.total_amount || 0)),
      0
    );
  const pixPaid = personOrders
    .filter((o) => (o.pix_payment_status === 'paid' || o.is_paid === 1) && o.status !== 'cancelled')
    .reduce((acc, o) => acc + Number(o.total_amount || 0), 0);
  const manualPaid = personPayments.reduce((acc, p) => acc + Number(p.amount || 0), 0);
  const totalPaid = pixPaid + manualPaid;
  const balance = Math.max(0, Number((totalBilled - totalPaid).toFixed(2)));

  // Courier summary
  const deliveredCount = personOrders.filter((o) => o.status === 'delivered').length;
  const cancelledOrRejectedCount = orders.filter(
    (o) =>
      (o.courier_id === person.id && o.status === 'cancelled') ||
      (o.rejected_by_couriers || []).includes(person.id)
  ).length;
  const courierHasActiveOrder = orders.some(
    (o) =>
      o.courier_id === person.id &&
      (o.status === 'accepted' || o.status === 'collected' || o.status === 'in_transit')
  );
  const courierEarnings = personOrders
    .filter((o) => o.status === 'delivered')
    .reduce((acc, o) => acc + Number(o.courier_amount || 0), 0);

  const cleanDigitsPhone = phone.replace(/\D/g, '');
  const whatsappUrl = `https://wa.me/${cleanDigitsPhone.startsWith('55') ? cleanDigitsPhone : `55${cleanDigitsPhone}`}`;

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMsg('');
    setErr('');

    let splitPayload: { courier_percent?: number; admin_percent?: number } = {};
    if (role === 'courier') {
      const split = resolveValidatedSplit();
      if (!split) {
        setErr('Informe porcentagens válidas entre 0% e 100% que somem 100%.');
        setSaving(false);
        return;
      }
      setCourierPercentStr(String(split.courierPercent));
      setAdminPercentStr(String(split.adminPercent));
      splitPayload = {
        courier_percent: split.courierPercent,
        admin_percent: split.adminPercent,
      };
    }

    if (role === 'client' && isPeriodicPaymentMethod(paymentMethod) && !paymentDueDate.trim()) {
      setErr('Informe a data de vencimento do primeiro pagamento para planos Semanal, Quinzenal ou Mensal.');
      setSaving(false);
      return;
    }

    try {
      await apiFetch(`/api/users/${person.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          full_name: fullName,
          phone,
          email,
          address,
          neighborhood,
          city,
          cpf,
          cnpj,
          rg,
          role,
          payment_method: paymentMethod,
          payment_due_date:
            role === 'client' && isPeriodicPaymentMethod(paymentMethod)
              ? paymentDueDate.trim()
              : null,
          assigned_zone_id: zoneId ? Number(zoneId) : null,
          assigned_pix_slot: pixSlot,
          plate,
          vehicle_model: vehicleModel,
          internal_notes: internalNotes,
          ...(role === 'client'
            ? {
                preferred_courier_id: preferredCourierId ? Number(preferredCourierId) : null,
                blocked_courier_ids: blockedCourierIds.filter(
                  (id) => String(id) !== preferredCourierId
                ),
              }
            : {}),
          ...splitPayload,
        }),
      });
      setMsg('Dados salvos com sucesso.');
      await onUpdated();
    } catch (error: any) {
      setErr(error.message || 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRecordPayment(e: FormEvent) {
    e.preventDefault();
    const val = parseFloat(payAmount.replace(',', '.'));
    if (Number.isNaN(val) || val <= 0) return;
    setRecordingPay(true);
    try {
      await apiFetch('/api/client-payments', {
        method: 'POST',
        body: JSON.stringify({
          client_id: person.id,
          amount: val,
          method: payMethod,
          note: payNote,
        }),
      });
      setPayAmount('');
      setPayNote('');
      setMsg('Pagamento registrado na ficha.');
      await onUpdated();
    } catch (error: any) {
      setErr(error.message || 'Erro ao registrar pagamento.');
    } finally {
      setRecordingPay(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl max-w-3xl w-full max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden shadow-2xl">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800 px-4 sm:px-6 py-3.5 sm:py-4 shrink-0 bg-white dark:bg-zinc-900">
          <div className="flex items-start gap-3">
            {person.photo_data && (
              <img
                src={person.photo_data}
                alt={person.full_name}
                className="w-12 h-12 rounded-full object-cover border-2 border-orange-500 shrink-0 mt-0.5"
              />
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                <span className="font-mono font-bold text-orange-600 dark:text-orange-400">
                  {person.registration_number}
                </span>
                <span>·</span>
                <span>Cadastro em {formatDateTime(person.created_at)}</span>
                <span>·</span>
                <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-200 font-semibold">
                  {person.role === 'courier' ? 'Motoboy' : 'Cliente'}
                </span>
                {person.role === 'courier' && person.rating_avg != null && (
                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 font-bold">
                    ⭐ {Number(person.rating_avg).toFixed(1)} ({person.rating_count || 0})
                  </span>
                )}
                {person.role === 'courier' && person.restrict_to_assigned_zone === 1 && (
                  <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200 font-bold">
                    Restrito à Zona
                  </span>
                )}
                {person.is_blocked === 1 && (
                  <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300 font-bold">
                    BLOQUEADO
                  </span>
                )}
                {person.is_overdue && (
                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200 font-bold">
                    EM ATRASO ({person.overdue_days || 0}d)
                  </span>
                )}
              </div>
              <h3 className="font-display text-xl font-bold text-purple-950 dark:text-white mt-1">
                {person.full_name}
              </h3>
            <div className="flex flex-wrap items-center gap-3 mt-2">
              {phone && (
                <>
                  <a
                    href={`tel:${cleanDigitsPhone}`}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    Ligar ({phone})
                  </a>
                  <a
                    href={whatsappUrl}
                    target="superexpress_whatsapp"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    WhatsApp
                  </a>
                </>
              )}
            </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onRequestBlock && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRequestBlock(person);
                }}
                className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold ${
                  person.is_blocked === 1
                    ? 'bg-blue-600 hover:bg-blue-700 text-white'
                    : 'border border-red-300 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40'
                }`}
              >
                {person.is_blocked === 1 ? (
                  <>
                    <Unlock className="w-3.5 h-3.5" />
                    Desbloquear
                  </>
                ) : (
                  <>
                    <Ban className="w-3.5 h-3.5" />
                    Bloquear
                  </>
                )}
              </button>
            )}
            {onRequestDelete && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRequestDelete(person);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Excluir
              </button>
            )}
            <button type="button" onClick={onClose}>
              <X className="w-5 h-5 text-zinc-400 hover:text-zinc-700" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-5">
        {msg && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 dark:bg-blue-950/50 dark:border-blue-800 px-3 py-2 text-xs text-blue-800 dark:text-blue-200">
            {msg}
          </div>
        )}
        {err && (
          <div className="rounded-lg border border-red-200 bg-red-50 dark:bg-red-950/50 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            {err}
          </div>
        )}

        {/* Editable Registration Details */}
        <form id="person-detail-form" onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                Número do cadastro
              </label>
              <input
                type="text"
                disabled
                value={person.registration_number}
                className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-950"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">Nome</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">Telefone</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(maskPhone(e.target.value))}
                placeholder="(41) 99999-1234"
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">E-mail</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">Perfil (Central define)</label>
              <SearchableSelect
                value={role}
                onChange={(val) => setRole(val as 'client' | 'courier')}
                allowClear={false}
                placeholder="Digite para buscar perfil..."
                options={[
                  { value: 'client', label: 'Cliente' },
                  { value: 'courier', label: 'Motoboy' },
                ]}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-1">
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">Endereço</label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">Bairro</label>
              <input
                type="text"
                value={neighborhood}
                onChange={(e) => setNeighborhood(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">Cidade</label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">CNPJ</label>
              <input
                type="text"
                value={cnpj}
                onChange={(e) => setCnpj(maskCnpj(e.target.value))}
                placeholder="12.345.678/0001-99"
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">CPF</label>
              <input
                type="text"
                value={cpf}
                onChange={(e) => setCpf(maskCpf(e.target.value))}
                placeholder="123.456.789-09"
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">RG</label>
              <input
                type="text"
                value={rg}
                onChange={(e) => setRg(maskRg(e.target.value))}
                placeholder="12.345.678-9"
                className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
              />
            </div>
          </div>

          {role === 'client' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    Forma de pagamento (Central define)
                  </label>
                  <SearchableSelect
                    value={paymentMethod}
                    onChange={(val) => {
                      const next = val as PaymentMethod;
                      setPaymentMethod(next);
                      if (!isPeriodicPaymentMethod(next)) {
                        setPaymentDueDate('');
                      }
                    }}
                    allowClear={false}
                    placeholder="Digite para buscar forma..."
                    options={[
                      { value: 'a_vista', label: 'À Vista (no ato da corrida)', keywords: 'vista ato' },
                      { value: 'dinheiro', label: 'Dinheiro (no ato da corrida)', keywords: 'especie ato' },
                      { value: 'pix', label: 'Pix (no ato da corrida)', keywords: 'pix ato' },
                      { value: 'bloco_semanal', label: 'Semanal', keywords: 'bloco semanal fechamento' },
                      { value: 'bloco_quinzenal', label: 'Quinzenal', keywords: 'bloco quinzenal fechamento' },
                      { value: 'bloco_mensal', label: 'Mensal', keywords: 'bloco mensal fechamento' },
                    ]}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    Zona / Tabela de Preços
                  </label>
                  <SearchableSelect
                    value={zoneId}
                    onChange={(val) => setZoneId(val)}
                    emptyLabel="Sem zona"
                    placeholder="Digite o nome da zona ou tabela..."
                    options={zones.map((z) => ({
                      value: String(z.id),
                      label: z.name,
                      keywords: z.name,
                    }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    Chave PIX padrão
                  </label>
                  <SearchableSelect
                    value={String(pixSlot)}
                    onChange={(val) => {
                      const num = Number(val);
                      setPixSlot(num === 3 ? 3 : num === 2 ? 2 : 1);
                    }}
                    allowClear={false}
                    placeholder="Selecione a chave PIX..."
                    options={[
                      { value: '1', label: 'Chave PIX 1 (CNPJ / NF)', keywords: '1 cnpj nf nota' },
                      { value: '2', label: 'Chave PIX 2 (Telefone)', keywords: '2 telefone celular' },
                      { value: '3', label: 'Chave PIX 3 (Opcional)', keywords: '3 opcional terceira' },
                    ]}
                  />
                </div>
              </div>

              {isPeriodicPaymentMethod(paymentMethod) ? (
                <div className="rounded-xl border border-purple-200 dark:border-purple-900 bg-purple-50/50 dark:bg-purple-950/20 p-3 grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                  <div>
                    <label className="block text-xs font-bold text-purple-900 dark:text-purple-200 mb-1">
                      Data de vencimento do primeiro pagamento *
                    </label>
                    <input
                      type="date"
                      required
                      value={paymentDueDate}
                      onChange={(e) => setPaymentDueDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-lg border border-purple-300 dark:border-purple-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <p className="text-xs text-blue-700 dark:text-blue-300">
                    O cliente não paga no ato da corrida — os valores acumulam para fechamento nesta data.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-zinc-500">
                  Pagamento no ato da corrida ({formatPaymentMethodLabel(paymentMethod)}). Não precisa de data de vencimento.
                </p>
              )}

              <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/20 p-3.5 space-y-3">
                <div>
                  <div className="text-xs font-bold text-amber-900 dark:text-amber-200">
                    Motoboy preferencial e bloqueados para este cliente
                  </div>
                  <p className="text-[11px] text-zinc-600 dark:text-zinc-400 mt-0.5">
                    O preferencial tem prioridade na distribuição automática quando estiver online. Motoboys bloqueados não veem nem recebem alertas das corridas deste cliente.
                  </p>
                </div>

                {couriers.length === 0 ? (
                  <p className="text-xs text-zinc-500">Nenhum motoboy aprovado cadastrado ainda.</p>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-amber-900 dark:text-amber-300 mb-1">
                        ★ Motoboy preferencial (opcional)
                      </label>
                      <SearchableSelect
                        value={preferredCourierId}
                        onChange={(nextVal) => {
                          setPreferredCourierId(nextVal);
                          if (nextVal) {
                            const num = Number(nextVal);
                            setBlockedCourierIds((prev) => prev.filter((id) => id !== num));
                          }
                        }}
                        emptyLabel="Nenhum (modo automático padrão)"
                        placeholder="Digite o nome, código ou placa do motoboy..."
                        inputClassName="border-amber-300 dark:border-amber-700"
                        options={couriers.map((c) => ({
                          value: String(c.id),
                          label: `${c.full_name} (${c.registration_number})`,
                          sublabel: [c.plate, c.phone].filter(Boolean).join(' · ') || undefined,
                          keywords: `${c.full_name} ${c.registration_number} ${c.plate || ''} ${c.phone || ''}`,
                        }))}
                      />
                    </div>

                    <div>
                      <div className="text-xs font-semibold text-red-800 dark:text-red-300 mb-1.5">
                        Bloquear motoboys de atender este cliente ({blockedCourierIds.length} selecionado{blockedCourierIds.length === 1 ? '' : 's'})
                      </div>
                      <div className="relative mb-2">
                        <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={blockedCourierSearch}
                          onChange={(e) => setBlockedCourierSearch(e.target.value)}
                          placeholder="Buscar motoboy por nome, código ou placa..."
                          className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-red-400"
                        />
                        {blockedCourierSearch && (
                          <button
                            type="button"
                            onClick={() => setBlockedCourierSearch('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"
                            aria-label="Limpar busca de motoboy"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-1">
                        {(() => {
                          const q = blockedCourierSearch
                            .normalize('NFD')
                            .replace(/[\u0300-\u036f]/g, '')
                            .toLowerCase()
                            .trim();
                          const filtered = q
                            ? couriers.filter((c) => {
                                const hay = `${c.full_name} ${c.registration_number} ${c.plate || ''} ${c.phone || ''}`
                                  .normalize('NFD')
                                  .replace(/[\u0300-\u036f]/g, '')
                                  .toLowerCase();
                                return hay.includes(q);
                              })
                            : couriers;
                          if (filtered.length === 0) {
                            return (
                              <p className="col-span-full text-xs text-zinc-500 py-2 text-center">
                                Nenhum motoboy encontrado para "{blockedCourierSearch}".
                              </p>
                            );
                          }
                          return filtered.map((c) => {
                            const isBlocked = blockedCourierIds.includes(c.id);
                            return (
                              <label
                                key={c.id}
                                className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                                  isBlocked
                                    ? 'bg-red-100 dark:bg-red-950/60 border-red-400 dark:border-red-700 text-red-900 dark:text-red-200 font-semibold'
                                    : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isBlocked}
                                  onChange={() => {
                                    if (isBlocked) {
                                      setBlockedCourierIds((prev) => prev.filter((id) => id !== c.id));
                                    } else {
                                      setBlockedCourierIds((prev) => [...prev, c.id]);
                                      if (preferredCourierId === String(c.id)) {
                                        setPreferredCourierId('');
                                      }
                                    }
                                  }}
                                  className="rounded border-zinc-400 text-red-600 focus:ring-red-500"
                                />
                                <span className="truncate">
                                  {c.full_name} ({c.registration_number})
                                </span>
                              </label>
                            );
                          });
                        })()}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">Placa</label>
                  <input
                    type="text"
                    value={plate}
                    onChange={(e) => setPlate(e.target.value.toUpperCase())}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">Modelo da Moto</label>
                  <input
                    type="text"
                    value={vehicleModel}
                    onChange={(e) => setVehicleModel(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">Chave PIX do Motoboy</label>
                  <input
                    type="text"
                    disabled
                    value={person.pix_key || 'Não cadastrada pelo motoboy'}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-950 text-zinc-600 dark:text-zinc-400"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-orange-200 dark:border-orange-900 bg-orange-50/50 dark:bg-orange-950/20 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-orange-900 dark:text-orange-200">
                    Porcentagem Individual deste Motoboy
                  </span>
                  <span className="text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                    Os dois valores somam sempre 100%
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      Porcentagem do Motoboy (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      value={courierPercentStr}
                      onChange={(e) => handleCourierPercentInput(e.target.value)}
                      onBlur={() => {
                        const split = resolveValidatedSplit();
                        if (split) {
                          setCourierPercentStr(String(split.courierPercent));
                          setAdminPercentStr(String(split.adminPercent));
                        }
                      }}
                      className="w-full px-3 py-2 text-sm font-mono font-bold text-orange-700 dark:text-orange-300 rounded-lg border border-orange-300 dark:border-orange-800 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      Porcentagem da Central/Aplicativo (%)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      value={adminPercentStr}
                      onChange={(e) => handleAdminPercentInput(e.target.value)}
                      onBlur={() => {
                        const split = resolveValidatedSplit();
                        if (split) {
                          setCourierPercentStr(String(split.courierPercent));
                          setAdminPercentStr(String(split.adminPercent));
                        }
                      }}
                      className="w-full px-3 py-2 text-sm font-mono font-bold text-purple-800 dark:text-purple-300 rounded-lg border border-purple-300 dark:border-purple-800 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Central-only Internal Notes (Observações) */}
          <div className="rounded-xl border border-purple-200 dark:border-purple-900 bg-purple-50/40 dark:bg-purple-950/20 p-3.5 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-purple-900 dark:text-purple-200">
                Observações (Notas internas)
              </label>
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-purple-700 text-white">
                Somente a Central vê e edita
              </span>
            </div>
            <textarea
              rows={3}
              value={internalNotes}
              onChange={(e) => setInternalNotes(e.target.value)}
              placeholder="Anotações internas sobre este cadastro (invisível para cliente e motoboy)..."
              className="w-full px-3 py-2 text-sm rounded-lg border border-purple-200 dark:border-purple-800 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
          </div>

        </form>

        {/* Financial / Operational Summary */}
        {person.role === 'client' ? (
          <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4 space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="rounded-xl bg-purple-50 dark:bg-purple-950/30 p-3 border border-purple-200 dark:border-purple-900">
                <div className="text-xs text-purple-800 dark:text-purple-300">Qtd. Corridas</div>
                <div className="font-display font-bold text-lg text-purple-900 dark:text-purple-200 tabular-nums">
                  {personOrders.length}
                </div>
                <div className="text-[10px] text-zinc-500 mt-0.5">
                  {clientDeliveredCount} ent. · {clientActiveCount} and. · {clientCancelledCount} canc.
                </div>
              </div>
              <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3 border border-zinc-200 dark:border-zinc-800">
                <div className="text-xs text-zinc-500">Valor Total</div>
                <div className="font-display font-bold text-lg text-purple-900 dark:text-purple-300 tabular-nums">
                  {formatCurrency(totalBilled)}
                </div>
              </div>
              <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3 border border-zinc-200 dark:border-zinc-800">
                <div className="text-xs text-zinc-500">Já Pago</div>
                <div className="font-display font-bold text-lg text-blue-600 dark:text-blue-400 tabular-nums">
                  {formatCurrency(totalPaid)}
                </div>
              </div>
              <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3 border border-zinc-200 dark:border-zinc-800">
                <div className="text-xs text-zinc-500">Saldo Pendente</div>
                <div className="font-display font-bold text-lg text-orange-600 dark:text-orange-400 tabular-nums">
                  {balance === 0 ? 'Conta quitada' : formatCurrency(balance)}
                </div>
              </div>
            </div>

            <form
              onSubmit={handleRecordPayment}
              className="flex flex-wrap items-end gap-2 bg-zinc-50 dark:bg-zinc-950 p-3 rounded-xl border border-zinc-200 dark:border-zinc-800"
            >
              <div className="flex-1 min-w-[120px]">
                <label className="block text-[11px] font-medium text-purple-900 dark:text-purple-300 mb-1">
                  Registrar pagamento parcial/total (R$)
                </label>
                <input
                  type="text"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  placeholder="Ex: 150,00"
                  className="w-full px-3 py-1.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                />
              </div>
              <div className="w-36">
                <label className="block text-[11px] font-medium text-purple-900 dark:text-purple-300 mb-1">Forma</label>
                <SearchableSelect
                  value={payMethod}
                  onChange={(val) => setPayMethod(val)}
                  compact
                  allowClear={false}
                  placeholder="Forma..."
                  options={[
                    { value: 'pix', label: 'PIX' },
                    { value: 'dinheiro', label: 'Dinheiro' },
                    { value: 'bloco', label: 'Bloco' },
                  ]}
                />
              </div>
              <div className="flex-1 min-w-[140px]">
                <label className="block text-[11px] font-medium text-purple-900 dark:text-purple-300 mb-1">Obs.</label>
                <input
                  type="text"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="Opcional"
                  className="w-full px-3 py-1.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                />
              </div>
              <button
                type="submit"
                disabled={recordingPay}
                className="px-4 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold h-[34px]"
              >
                Registrar
              </button>
            </form>
          </div>
        ) : (
          <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4 grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
            <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3 border border-zinc-200 dark:border-zinc-800">
              <div className="text-xs text-zinc-500">Status e Bateria</div>
              <div className="font-bold text-xs mt-1">
                {person.is_online !== 1
                  ? '🔴 Desconectado'
                  : courierHasActiveOrder
                  ? '🟡 Ocupado'
                  : '🟢 Disponível'}
              </div>
              {person.battery_level != null && (
                <div
                  title={
                    person.battery_updated_at
                      ? `Atualizada em ${formatDateTime(person.battery_updated_at)}`
                      : undefined
                  }
                  className={`text-xs mt-0.5 font-mono font-bold ${
                    person.battery_level <= 15
                      ? 'text-red-600'
                      : person.battery_level <= 30
                      ? 'text-amber-500'
                      : 'text-emerald-600'
                  }`}
                >
                  🔋 {person.battery_level}%
                  {person.battery_updated_at && (
                    <span className="text-[10px] font-normal text-zinc-400 ml-1">
                      ({formatShortTimeOrDate(person.battery_updated_at)})
                    </span>
                  )}
                </div>
              )}
              <div className="text-[10px] text-zinc-400 mt-0.5">
                {formatDateTime(person.online_status_changed_at)}
              </div>
            </div>
            <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3 border border-zinc-200 dark:border-zinc-800">
              <div className="text-xs text-zinc-500">Total de corridas</div>
              <div className="font-display font-bold text-lg text-purple-900 dark:text-purple-300 tabular-nums mt-1">
                {personOrders.length}
              </div>
            </div>
            <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3 border border-zinc-200 dark:border-zinc-800">
              <div className="text-xs text-zinc-500">Concluídas</div>
              <div className="font-display font-bold text-lg text-blue-600 dark:text-blue-400 tabular-nums mt-1">
                {deliveredCount}
              </div>
            </div>
            <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3 border border-zinc-200 dark:border-zinc-800">
              <div className="text-xs text-zinc-500">Canceladas/Recusadas</div>
              <div className="font-display font-bold text-lg text-red-600 dark:text-red-400 tabular-nums mt-1">
                {cancelledOrRejectedCount}
              </div>
            </div>
            <div className="rounded-xl bg-zinc-50 dark:bg-zinc-950 p-3 border border-zinc-200 dark:border-zinc-800">
              <div className="text-xs text-zinc-500">
                Repasse ({person.courier_percent ?? 75}% / {person.admin_percent ?? 25}%)
              </div>
              <div className="font-display font-bold text-lg text-orange-600 dark:text-orange-400 tabular-nums mt-1">
                {formatCurrency(courierEarnings)}
              </div>
            </div>
          </div>
        )}

        {/* History Table */}
        <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="text-sm font-bold text-purple-900 dark:text-purple-300">
              Histórico de Corridas ({personOrders.length})
            </div>
            {person.role === 'client' && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-blue-700 dark:text-blue-300">
                  {formatClientPaymentSummary(person.payment_method, person.payment_due_date)}
                </span>
                {personOrders.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      exportRowsToCsv(
                        `historico-${person.registration_number || person.id}.csv`,
                        ['Código', 'Data', 'Coleta', 'Entrega', 'Pagamento', 'Status', 'Valor'],
                        personOrders.map((o) => [
                          o.order_code,
                          formatDateTime(o.created_at),
                          `${o.pickup_address} (${o.pickup_neighborhood})`,
                          `${o.delivery_address} (${o.delivery_neighborhood})`,
                          formatPaymentMethodLabel(o.payment_method),
                          o.status,
                          Number(o.total_amount || 0).toFixed(2).replace('.', ','),
                        ])
                      );
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200 text-[11px] font-bold hover:bg-purple-50 dark:hover:bg-purple-950/40"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Exportar CSV
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowRecalcModal(true)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-[11px] font-bold"
                >
                  <Calculator className="w-3.5 h-3.5" />
                  Recalcular pela tabela / Backup
                </button>
              </div>
            )}
          </div>
          {personOrders.length === 0 ? (
            <div className="text-xs text-zinc-500 py-4 text-center">
              Nenhuma corrida registrada para esta pessoa.
            </div>
          ) : (
            <div className="max-h-56 overflow-y-auto border border-zinc-200 dark:border-zinc-800 rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-zinc-950 text-zinc-200 sticky top-0">
                  <tr>
                    <th className="text-left px-3 py-2">Código</th>
                    <th className="text-left px-3 py-2">Data</th>
                    <th className="text-left px-3 py-2">Rota</th>
                    <th className="text-left px-3 py-2">Status</th>
                    <th className="text-right px-3 py-2">Valor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {personOrders.map((o) => (
                    <tr key={o.id}>
                      <td className="px-3 py-2 font-mono font-semibold text-purple-800 dark:text-purple-300">{o.order_code}</td>
                      <td className="px-3 py-2 text-zinc-500">{formatDateTime(o.created_at)}</td>
                      <td className="px-3 py-2">
                        {o.pickup_neighborhood} → {o.delivery_neighborhood} ({formatPaymentMethodLabel(o.payment_method)})
                      </td>
                      <td className="px-3 py-2">
                        {o.status === 'waiting'
                          ? 'Aguardando'
                          : o.status === 'accepted'
                          ? 'Motoboy a caminho'
                          : o.status === 'collected'
                          ? 'Coletado'
                          : o.status === 'in_transit'
                          ? 'Em rota de entrega'
                          : o.status === 'delivered'
                          ? 'Entregue'
                          : 'Cancelada'}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                        <div className="inline-flex items-center justify-end gap-2">
                          <div>
                            {formatCurrency(
                              person.role === 'courier' ? o.courier_amount : o.total_amount
                            )}
                            {person.role === 'courier' && (
                              <span className="block text-[10px] font-normal text-zinc-500">
                                {o.courier_percent ?? person.courier_percent ?? 75}% de {formatCurrency(o.total_amount)}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => openQuickPriceEdit(o)}
                            title="Editar valor desta corrida"
                            className="p-1 rounded-md border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        </div>

        <div className="px-4 sm:px-6 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 shrink-0 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            Fechar
          </button>
          <button
            type="submit"
            form="person-detail-form"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Salvando...' : 'Salvar Dados da Ficha'}
          </button>
        </div>
      </div>
      {showRecalcModal && person.role === 'client' && (
        <ClientPriceRecalcModal
          client={person}
          onClose={() => setShowRecalcModal(false)}
          onApplied={onUpdated}
        />
      )}
      {quickEditOrder && (
        <div className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center p-3">
          <form
            onSubmit={handleSaveQuickPriceEdit}
            className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl w-full max-w-sm overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
              <div className="text-sm font-bold text-purple-900 dark:text-purple-300">
                Editar Valor — {quickEditOrder.order_code}
              </div>
              <button type="button" onClick={() => setQuickEditOrder(null)}>
                <X className="w-4 h-4 text-zinc-400" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="text-zinc-500">
                {quickEditOrder.pickup_neighborhood} → {quickEditOrder.delivery_neighborhood}
              </div>
              <div>
                <label className="block font-semibold text-purple-900 dark:text-purple-300 mb-1">
                  Valor total / Cliente (R$)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={quickEditTotal}
                  onChange={(e) => {
                    const val = e.target.value;
                    setQuickEditTotal(val);
                    if (!quickEditCourierManual) {
                      const p = parseFloat(val.replace(',', '.'));
                      if (!Number.isNaN(p) && p >= 0) {
                        const pct = Number(quickEditOrder.courier_percent ?? 75);
                        setQuickEditCourier(((p * pct) / 100).toFixed(2));
                      }
                    }
                  }}
                  className="w-full px-3 py-2 text-sm font-mono font-bold rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>
              {(() => {
                const pt = parseFloat(quickEditTotal.replace(',', '.'));
                const pc = parseFloat(quickEditCourier.replace(',', '.'));
                const st = Number.isNaN(pt) || pt < 0 ? 0 : pt;
                const sc = Number.isNaN(pc) || pc < 0 ? 0 : Math.min(pc, st);
                const centralVal = Math.max(0, Number((st - sc).toFixed(2)));
                const pct = Number(quickEditOrder.courier_percent ?? 75);
                return (
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="font-semibold">Repasse motoboy (R$)</label>
                      {quickEditCourierManual ? (
                        <button
                          type="button"
                          onClick={() => {
                            setQuickEditCourierManual(false);
                            setQuickEditCourier(((st * pct) / 100).toFixed(2));
                          }}
                          className="text-[10px] text-purple-700 dark:text-purple-300 font-semibold hover:underline"
                        >
                          Auto ({pct}%)
                        </button>
                      ) : (
                        <span className="text-[10px] text-zinc-500">Auto ({pct}%)</span>
                      )}
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={quickEditCourier}
                      onChange={(e) => {
                        setQuickEditCourierManual(true);
                        setQuickEditCourier(e.target.value);
                      }}
                      className="w-full px-2.5 py-1.5 text-sm font-mono rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                    />
                    <div className="flex items-center justify-between pt-1 border-t border-zinc-200 dark:border-zinc-800">
                      <span className="text-zinc-500">Central:</span>
                      <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                        {formatCurrency(centralVal)}
                      </span>
                    </div>
                  </div>
                );
              })()}
              <div>
                <label className="block font-semibold text-zinc-600 dark:text-zinc-300 mb-1">
                  Motivo (opcional)
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={quickEditReason}
                  onChange={(e) => setQuickEditReason(e.target.value)}
                  placeholder="Ex: Ajuste conforme tabela"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>
            </div>
            <div className="px-4 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setQuickEditOrder(null)}
                className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-xs"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingQuickEdit}
                className="px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold disabled:opacity-50"
              >
                {savingQuickEdit ? 'Salvando...' : 'Salvar Valor'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
