import { useEffect, useId, useRef, useState } from 'react';
import { Check, MapPin, Pencil, Search, X } from 'lucide-react';
import { apiFetch } from '../utils/api';
import OsmMap from './OsmMap';
import type { GeocodeSuggestion } from '../types';

export interface SelectedAddressValue {
  address: string;
  neighborhood: string;
  city: string;
  cep: string;
  lat: number;
  lng: number;
  confirmed: boolean;
  detection_source?: GeocodeSuggestion['detection_source'];
  is_ambiguous?: boolean;
  ambiguous_neighborhoods?: string[];
}

interface AddressPickerProps {
  label: string;
  value: SelectedAddressValue | null;
  onChange: (val: SelectedAddressValue | null) => void;
  placeholder?: string;
  onQueryTextChange?: (text: string) => void;
  allowTypedAddress?: boolean;
}

interface NeighborhoodEntry {
  neighborhood: string;
  city: string;
}

let cachedNeighborhoodsPromise: Promise<NeighborhoodEntry[]> | null = null;

function loadOfficialNeighborhoods(): Promise<NeighborhoodEntry[]> {
  if (!cachedNeighborhoodsPromise) {
    cachedNeighborhoodsPromise = apiFetch<{ neighborhoods: NeighborhoodEntry[] }>('/api/neighborhoods')
      .then((res) => res.neighborhoods || [])
      .catch(() => []);
  }
  return cachedNeighborhoodsPromise;
}

function detectionBadgeLabel(source?: GeocodeSuggestion['detection_source']): string | null {
  switch (source) {
    case 'saved_override':
      return 'Salvo para esta rua/número';
    case 'official_street_number':
    case 'viacep':
      return 'Base oficial Rua + Número';
    case 'center_tiebreak':
      return 'Apoio: prox. do Centro';
    default:
      return null;
  }
}

export default function AddressPicker({
  label,
  value,
  onChange,
  placeholder = 'Ex: Av. Marechal Floriano Peixoto, 250',
  onQueryTextChange,
  allowTypedAddress = false,
}: AddressPickerProps) {
  const [query, setQuery] = useState(value?.address || '');
  const [cepInput, setCepInput] = useState(value?.cep || '');
  const [suggestions, setSuggestions] = useState<GeocodeSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [showList, setShowList] = useState(false);
  const [adjustingPin, setAdjustingPin] = useState(false);

  // Manual neighborhood correction UI state
  const [editingNeighborhood, setEditingNeighborhood] = useState(false);
  const [draftNeighborhood, setDraftNeighborhood] = useState('');
  const [draftCity, setDraftCity] = useState('Curitiba');
  const [savingOverride, setSavingOverride] = useState(false);
  const [overrideFeedback, setOverrideFeedback] = useState('');
  const [overrideError, setOverrideError] = useState('');
  const [officialNeighborhoods, setOfficialNeighborhoods] = useState<NeighborhoodEntry[]>([]);
  const [pinMovedManually, setPinMovedManually] = useState(false);

  const datalistId = useId();
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    let mounted = true;
    loadOfficialNeighborhoods().then((list) => {
      if (mounted && list.length > 0) setOfficialNeighborhoods(list);
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (value && value.address !== query && !showList) {
      setQuery(value.address);
      setCepInput(value.cep || '');
      onQueryTextChange?.(value.address);
    } else if (!value && query && !showList) {
      setQuery('');
      setCepInput('');
      onQueryTextChange?.('');
    }
  }, [value?.address, value?.cep, value]);

  useEffect(() => {
    if (value) {
      setDraftNeighborhood(value.neighborhood || '');
      setDraftCity(value.city || 'Curitiba');
    } else {
      setEditingNeighborhood(false);
      setOverrideFeedback('');
      setOverrideError('');
    }
  }, [value?.address, value?.neighborhood, value?.city]);

  async function runSearch(searchTerm: string, overrideCep?: string) {
    const q = searchTerm.trim();
    const cleanCep = (overrideCep ?? cepInput).replace(/\D/g, '');
    if (q.length < 3 && cleanCep.length !== 8) {
      setSuggestions([]);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q) qs.set('q', q);
      if (cleanCep.length === 8) qs.set('cep', cleanCep);
      const data = await apiFetch<{ results: GeocodeSuggestion[] }>(
        `/api/geocode?${qs.toString()}`
      );
      setSuggestions(data.results || []);
      setShowList(true);
    } catch {
      setSuggestions([]);
    } finally {
      setLoading(false);
    }
  }

  function handleQueryChange(text: string) {
    setQuery(text);
    setOverrideFeedback('');
    onQueryTextChange?.(text);
    if (!text.trim()) {
      onChange(null);
    } else if (value && text.trim() !== value.address.trim()) {
      onChange(null);
    }
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    if (text.trim().length >= 3) {
      debounceRef.current = window.setTimeout(() => {
        runSearch(text);
      }, 360);
    } else {
      setSuggestions([]);
      setShowList(false);
    }
  }

  function matchOfficialNeighborhood(rawText: string): NeighborhoodEntry | null {
    if (!rawText || officialNeighborhoods.length === 0) return null;
    const norm = (s: string) =>
      s
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
    const stripPrefix = (k: string) => k.replace(/^(?:zona|bairro|regiao)\s+/i, '').trim();

    const rawSegments = rawText
      .split(/[,/\n()]+|\s+[-–—]+\s+/)
      .map((s) => norm(s))
      .filter(Boolean);

    const knownCities = Array.from(
      new Set(officialNeighborhoods.map((n) => norm(n.city)).filter(Boolean))
    );
    let detectedCity = '';
    for (let i = rawSegments.length - 1; i >= 0; i--) {
      const segClean = rawSegments[i].replace(/\s+(?:pr|parana|br|brasil)$/i, '').trim();
      const hitCity = knownCities.find((c) => c === segClean);
      if (hitCity) {
        detectedCity = hitCity;
        break;
      }
    }

    const candidates: string[] = [];
    for (const seg of [norm(rawText), ...rawSegments]) {
      if (!seg) continue;
      candidates.push(seg);
      const stripped = stripPrefix(seg);
      if (stripped && stripped !== seg) candidates.push(stripped);
    }

    // 1. Prefer specific non-city neighborhood match first (prioritizing detectedCity if present)
    for (const cand of candidates) {
      if (detectedCity && cand === detectedCity) continue;
      const exactMatches = officialNeighborhoods.filter((n) => norm(n.neighborhood) === cand);
      if (exactMatches.length > 0) {
        if (detectedCity) {
          const inCity = exactMatches.find((n) => norm(n.city) === detectedCity);
          if (inCity) return inCity;
          if (detectedCity !== 'curitiba') continue;
        }
        return (
          exactMatches.find((n) => norm(n.city) === 'curitiba') || exactMatches[0]
        );
      }
    }

    // 2. Fallback to city-wide entry if detectedCity exists (e.g. "Piraquara" / "Vila Macedo, Piraquara")
    if (detectedCity) {
      const cityWide = officialNeighborhoods.find(
        (n) => norm(n.neighborhood) === detectedCity && norm(n.city) === detectedCity
      );
      if (cityWide) return cityWide;
      const anyCityRow = officialNeighborhoods.find((n) => norm(n.city) === detectedCity);
      if (anyCityRow) {
        return { neighborhood: '', city: anyCityRow.city };
      }
    }
    return null;
  }

  async function confirmTypedAddress() {
    const clean = query.trim();
    if (clean.length < 3) return;
    setShowList(false);
    setAdjustingPin(false);
    setOverrideFeedback('');

    // Consult official street+number catalog/overrides before falling back to blank
    let detected: GeocodeSuggestion | undefined = suggestions[0];
    if (!detected) {
      try {
        setLoading(true);
        const qs = new URLSearchParams({ q: clean });
        const cleanCep = cepInput.replace(/\D/g, '');
        if (cleanCep.length === 8) qs.set('cep', cleanCep);
        const data = await apiFetch<{ results: GeocodeSuggestion[] }>(
          `/api/geocode?${qs.toString()}`
        );
        detected = data.results?.[0];
      } catch {
        // Fallback below
      } finally {
        setLoading(false);
      }
    }

    const officialFallback =
      !detected || !detected.neighborhood ? matchOfficialNeighborhood(clean) : null;

    if (detected) {
      setCepInput(detected.cep || cepInput.trim());
      onChange({
        address: clean,
        neighborhood: detected.neighborhood || officialFallback?.neighborhood || '',
        city: detected.city || officialFallback?.city || 'Curitiba',
        cep: detected.cep || cepInput.trim(),
        lat: detected.lat,
        lng: detected.lng,
        confirmed: true,
        detection_source: detected.detection_source,
        is_ambiguous: detected.is_ambiguous,
        ambiguous_neighborhoods: detected.ambiguous_neighborhoods,
      });
      return;
    }

    if (officialFallback) {
      onChange({
        address: clean,
        neighborhood: officialFallback.neighborhood,
        city: officialFallback.city || 'Curitiba',
        cep: cepInput.trim(),
        lat: -25.4372,
        lng: -49.27,
        confirmed: true,
      });
      if (!officialFallback.neighborhood) setEditingNeighborhood(true);
      return;
    }

    onChange({
      address: clean,
      neighborhood: '',
      city: 'Curitiba',
      cep: cepInput.trim(),
      lat: -25.4372,
      lng: -49.27,
      confirmed: true,
    });
    setEditingNeighborhood(true);
  }

  function selectSuggestion(item: GeocodeSuggestion) {
    setQuery(item.street);
    onQueryTextChange?.(item.street);
    setCepInput(item.cep || '');
    setShowList(false);
    setAdjustingPin(false);
    setPinMovedManually(false);
    setEditingNeighborhood(false);
    setOverrideFeedback('');
    setOverrideError('');
    onChange({
      address: item.street,
      neighborhood: item.neighborhood,
      city: item.city,
      cep: item.cep,
      lat: item.lat,
      lng: item.lng,
      confirmed: true,
      detection_source: item.detection_source,
      is_ambiguous: item.is_ambiguous,
      ambiguous_neighborhoods: item.ambiguous_neighborhoods,
    });
  }

  async function openManualMapSelection() {
    let baseLat = value?.lat ?? -25.4372;
    let baseLng = value?.lng ?? -49.27;
    let baseNb = value?.neighborhood || '';
    let baseCity = value?.city || 'Curitiba';
    const typed = query.trim();
    const isGeneric =
      (Math.abs(baseLat - -25.4372) < 0.0005 && Math.abs(baseLng - -49.27) < 0.0005) ||
      (Math.abs(baseLat - -25.4284) < 0.0005 && Math.abs(baseLng - -49.2733) < 0.0005) ||
      (Math.abs(baseLat - -25.4422) < 0.0005 && Math.abs(baseLng - -49.2845) < 0.0005);

    if (typed.length >= 3 && (!value || isGeneric)) {
      try {
        setLoading(true);
        const qs = new URLSearchParams({ q: typed });
        const cleanCep = cepInput.replace(/\D/g, '');
        if (cleanCep.length === 8) qs.set('cep', cleanCep);
        const data = await apiFetch<{ results: GeocodeSuggestion[] }>(`/api/geocode?${qs.toString()}`);
        const first = data.results?.[0];
        if (first && Number.isFinite(first.lat) && Number.isFinite(first.lng)) {
          baseLat = first.lat;
          baseLng = first.lng;
          if (!baseNb && first.neighborhood) baseNb = first.neighborhood;
          if (first.city) baseCity = first.city;
        }
      } catch {
        // Keep fallback center for manual map drag
      } finally {
        setLoading(false);
      }
    }

    onChange({
      address: typed || 'Ponto selecionado no mapa',
      neighborhood: baseNb || (baseCity.toLowerCase() === 'curitiba' ? 'Centro' : ''),
      city: baseCity,
      cep: cepInput.trim(),
      lat: baseLat,
      lng: baseLng,
      confirmed: false,
      detection_source: value?.detection_source,
      is_ambiguous: value?.is_ambiguous,
      ambiguous_neighborhoods: value?.ambiguous_neighborhoods,
    });
    setAdjustingPin(true);
    setShowList(false);
  }

  async function handleSaveNeighborhoodOverride() {
    if (!value) return;
    const cleanNeighborhood = draftNeighborhood.trim();
    const cleanCity = draftCity.trim() || 'Curitiba';
    if (cleanNeighborhood.length < 2) {
      setOverrideError('Informe o nome do bairro correto.');
      return;
    }
    setOverrideError('');
    setSavingOverride(true);

    let nextLat = value.lat;
    let nextLng = value.lng;
    const isGenericCenter =
      (Math.abs(nextLat - -25.4372) < 0.0005 && Math.abs(nextLng - -49.27) < 0.0005) ||
      (Math.abs(nextLat - -25.4284) < 0.0005 && Math.abs(nextLng - -49.2733) < 0.0005) ||
      (Math.abs(nextLat - -25.4422) < 0.0005 && Math.abs(nextLng - -49.2845) < 0.0005);
    const neighborhoodChanged =
      cleanNeighborhood.toLowerCase() !== (value.neighborhood || '').trim().toLowerCase();

    if ((!pinMovedManually && neighborhoodChanged) || (isGenericCenter && cleanNeighborhood.toLowerCase() !== 'centro')) {
      try {
        const qs = new URLSearchParams({
          q: value.address,
          neighborhood: cleanNeighborhood,
          city: cleanCity,
        });
        if (value.cep) qs.set('cep', value.cep);
        const geoRes = await apiFetch<{ results: GeocodeSuggestion[] }>(`/api/geocode?${qs.toString()}`);
        const match =
          geoRes.results?.find(
            (r) => r.neighborhood.toLowerCase() === cleanNeighborhood.toLowerCase()
          ) || geoRes.results?.[0];
        if (match && Number.isFinite(match.lat) && Number.isFinite(match.lng)) {
          nextLat = match.lat;
          nextLng = match.lng;
        }
      } catch {
        // Keep current lat/lng if lookup fails
      }
    }

    try {
      await apiFetch('/api/geocode/override', {
        method: 'POST',
        body: JSON.stringify({
          street: value.address,
          neighborhood: cleanNeighborhood,
          city: cleanCity,
          cep: value.cep,
          lat: nextLat,
          lng: nextLng,
        }),
      });
      onChange({
        ...value,
        neighborhood: cleanNeighborhood,
        city: cleanCity,
        lat: nextLat,
        lng: nextLng,
        confirmed: true,
        detection_source: 'saved_override',
        is_ambiguous: false,
      });
      setEditingNeighborhood(false);
      setOverrideFeedback(`Bairro "${cleanNeighborhood}" e ponto no mapa salvos para esta rua e número.`);
    } catch (err: any) {
      onChange({
        ...value,
        neighborhood: cleanNeighborhood,
        city: cleanCity,
        lat: nextLat,
        lng: nextLng,
        confirmed: true,
      });
      setOverrideError(err?.message || 'Não foi possível salvar no servidor agora.');
    } finally {
      setSavingOverride(false);
    }
  }

  const badgeText = value ? detectionBadgeLabel(value.detection_source) : null;

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <label className="text-sm font-semibold text-purple-900 dark:text-purple-200">
          {label}
        </label>
        <button
          type="button"
          onClick={openManualMapSelection}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
        >
          <MapPin className="w-3.5 h-3.5" />
          Selecionar no Mapa
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
        <div className="sm:col-span-8 relative">
          <input
            type="text"
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder={placeholder}
            className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500"
          />

          {showList && suggestions.length > 0 && (
            <div className="absolute z-30 left-0 right-0 mt-1 max-h-64 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-lg divide-y divide-zinc-100 dark:divide-zinc-800">
              {suggestions.map((s) => {
                const srcLabel = detectionBadgeLabel(s.detection_source);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => selectSuggestion(s)}
                    className="w-full text-left px-3 py-2.5 hover:bg-orange-50 dark:hover:bg-zinc-800 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {s.street}
                      </span>
                      {srcLabel && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-300 whitespace-nowrap shrink-0">
                          {srcLabel}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-zinc-500 dark:text-zinc-400">
                      {s.neighborhood} · {s.city}
                      {s.cep ? ` · CEP ${s.cep}` : ''}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="sm:col-span-2">
          <input
            type="text"
            value={cepInput}
            onChange={(e) => {
              const next = e.target.value;
              setCepInput(next);
              if (value) onChange({ ...value, cep: next });
              const digits = next.replace(/\D/g, '');
              if (digits.length === 8) {
                runSearch(query, next);
              }
            }}
            placeholder="CEP"
            maxLength={9}
            className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500"
          />
        </div>

        <div className="sm:col-span-2">
          <button
            type="button"
            onClick={() => runSearch(query, cepInput)}
            disabled={loading || (query.trim().length < 3 && cepInput.replace(/\D/g, '').length !== 8)}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-sm font-semibold rounded-lg bg-orange-600 hover:bg-orange-700 text-white disabled:opacity-50 whitespace-nowrap"
          >
            <Search className="w-4 h-4" />
            {loading ? '...' : 'Buscar'}
          </button>
        </div>
      </div>

      {!value && query.trim().length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-amber-700 dark:text-amber-300">
          <span>
            {allowTypedAddress
              ? 'Selecione na lista para preencher bairro/CEP, ou use o endereço digitado diretamente.'
              : <>Clique em <strong>Buscar</strong> e selecione um endereço na lista (ou use <strong>Selecionar no Mapa</strong>).</>}
          </span>
          {allowTypedAddress && query.trim().length >= 3 && (
            <button
              type="button"
              onClick={confirmTypedAddress}
              className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
            >
              Usar endereço digitado
            </button>
          )}
        </div>
      )}

      {value && (
        <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-zinc-700 dark:text-zinc-200">
              <span className="font-semibold">{value.address}</span>
              <span className="mx-1.5 text-zinc-400">·</span>
              <span>{value.neighborhood || 'Sem bairro'}</span>
              <span className="mx-1.5 text-zinc-400">·</span>
              <span className="font-medium">{value.city}</span>
              {value.cep ? (
                <>
                  <span className="mx-1.5 text-zinc-400">·</span>
                  <span>CEP {value.cep}</span>
                </>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`font-semibold ${
                  value.confirmed
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-blue-700 dark:text-blue-400'
                }`}
              >
                {value.confirmed ? 'Local confirmado' : 'Confirme o ponto no mapa'}
              </span>
              {value.confirmed && (
                <button
                  type="button"
                  onClick={() => {
                    setAdjustingPin(true);
                    onChange({ ...value, confirmed: false });
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-100 dark:bg-blue-950/60 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-900/60 whitespace-nowrap shrink-0"
                >
                  <MapPin className="w-3 h-3" />
                  Ajustar pin no mapa
                </button>
              )}
            </div>
          </div>

          {/* Campo explícito de confirmação do bairro detectado + botão Alterar */}
          <div
            className={`rounded-lg border p-2.5 space-y-2 ${
              value.is_ambiguous || !value.neighborhood
                ? 'border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30'
                : 'border-purple-200 dark:border-purple-800 bg-white dark:bg-zinc-950'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-bold text-purple-900 dark:text-purple-200">
                    📍 Bairro detectado: {value.neighborhood || 'Não identificado'}
                  </span>
                  {badgeText && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/60 text-purple-800 dark:text-purple-200">
                      {badgeText}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-zinc-600 dark:text-zinc-300">
                  Identificado como <strong>{value.neighborhood || 'Não identificado'}</strong>. Está correto?
                  {value.is_ambiguous
                    ? ' (Esta rua passa por mais de um bairro — se necessário, altere abaixo.)'
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDraftNeighborhood(value.neighborhood || '');
                  setDraftCity(value.city || 'Curitiba');
                  setOverrideError('');
                  setEditingNeighborhood((prev) => !prev);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-md border border-orange-300 dark:border-orange-700 bg-orange-50 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 hover:bg-orange-100 whitespace-nowrap shrink-0"
              >
                <Pencil className="w-3 h-3" />
                {editingNeighborhood ? 'Fechar' : 'Alterar'}
              </button>
            </div>

            {overrideFeedback && !editingNeighborhood && (
              <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                ✓ {overrideFeedback}
              </p>
            )}

            {editingNeighborhood && (
              <div className="pt-1.5 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                {value.ambiguous_neighborhoods && value.ambiguous_neighborhoods.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-zinc-500">Bairros desta rua:</span>
                    {value.ambiguous_neighborhoods.map((nb) => (
                      <button
                        key={nb}
                        type="button"
                        onClick={() => setDraftNeighborhood(nb)}
                        className={`px-2 py-0.5 text-[11px] font-semibold rounded border transition-colors ${
                          draftNeighborhood.toLowerCase() === nb.toLowerCase()
                            ? 'bg-orange-600 text-white border-orange-600'
                            : 'bg-zinc-100 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 border-zinc-300 dark:border-zinc-700 hover:border-orange-400'
                        }`}
                      >
                        {nb}
                      </button>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-5">
                    <input
                      type="text"
                      list={datalistId}
                      value={draftNeighborhood}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraftNeighborhood(val);
                        const match = officialNeighborhoods.find(
                          (item) => item.neighborhood.toLowerCase() === val.trim().toLowerCase()
                        );
                        if (match) setDraftCity(match.city);
                      }}
                      placeholder="Digite ou escolha o bairro..."
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                    />
                    <datalist id={datalistId}>
                      {officialNeighborhoods.map((item) => (
                        <option
                          key={`${item.neighborhood}-${item.city}`}
                          value={item.neighborhood}
                        >
                          {item.neighborhood} ({item.city})
                        </option>
                      ))}
                    </datalist>
                  </div>
                  <div className="sm:col-span-4">
                    <input
                      type="text"
                      value={draftCity}
                      onChange={(e) => setDraftCity(e.target.value)}
                      placeholder="Cidade"
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                    />
                  </div>
                  <div className="sm:col-span-3 flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={savingOverride}
                      onClick={handleSaveNeighborhoodOverride}
                      className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {savingOverride ? 'Salvando...' : 'Salvar bairro'}
                    </button>
                  </div>
                </div>

                {overrideError && (
                  <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
                    {overrideError}
                  </p>
                )}
              </div>
            )}
          </div>

          {!value.confirmed && (
            <>
              <OsmMap
                mode="picker"
                lat={value.lat}
                lng={value.lng}
                heightClass="h-44"
                onMovePin={(lat, lng) => {
                  setPinMovedManually(true);
                  onChange({ ...value, lat, lng, confirmed: false });
                }}
              />

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <p className="text-xs text-zinc-600 dark:text-zinc-300">
                  {adjustingPin
                    ? 'Arraste o alfinete laranja ou clique no mapa até o ponto exato.'
                    : 'É este o local correto?'}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onChange({ ...value, confirmed: true })}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-orange-600 text-white hover:bg-orange-700 whitespace-nowrap shrink-0"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Sim, confirmar ponto
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdjustingPin(true)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-purple-300 dark:border-purple-700 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/40 whitespace-nowrap shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                    Não, ajustar alfinete
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
