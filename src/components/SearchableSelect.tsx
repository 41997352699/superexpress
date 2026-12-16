import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface SearchableOption {
  value: string;
  label: string;
  sublabel?: string;
  keywords?: string;
}

interface SearchableSelectProps {
  options: SearchableOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  emptyLabel?: string;
  emptySearchText?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  compact?: boolean;
  allowClear?: boolean;
  clearValue?: string;
  ariaLabel?: string;
}

function normalizeSearchText(str: string): string {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export default function SearchableSelect({
  options,
  value,
  onChange,
  placeholder = 'Digite para buscar...',
  emptyLabel,
  emptySearchText = 'Nenhum item encontrado.',
  required = false,
  disabled = false,
  className = '',
  inputClassName = '',
  compact = false,
  allowClear = true,
  clearValue = '',
  ariaLabel,
}: SearchableSelectProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value]
  );

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [dropdownStyle, setDropdownStyle] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const indexedOptions = useMemo(
    () =>
      options.map((opt) => ({
        opt,
        normLabel: normalizeSearchText(opt.label),
        normAll: normalizeSearchText(
          `${opt.label} ${opt.sublabel || ''} ${opt.keywords || ''}`
        ),
      })),
    [options]
  );

  const filteredOptions = useMemo(() => {
    const q = normalizeSearchText(query);
    if (!q) return options;
    const tokens = q.split(/\s+/).filter(Boolean);
    const scored: { opt: SearchableOption; score: number }[] = [];

    for (const item of indexedOptions) {
      let allMatch = true;
      for (const tok of tokens) {
        if (!item.normAll.includes(tok)) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;

      let score = 3;
      if (item.normLabel === q) {
        score = 0;
      } else if (item.normLabel.startsWith(q)) {
        score = 1;
      } else if (tokens.every((t) => item.normLabel.includes(t))) {
        score = 2;
      }
      scored.push({ opt: item.opt, score });
    }

    scored.sort((a, b) => a.score - b.score);
    return scored.map((s) => s.opt);
  }, [indexedOptions, options, query]);

  const updateDropdownPosition = () => {
    const el = wrapperRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const minWidth = Math.max(rect.width, 220);
    const safeLeft = Math.max(8, Math.min(rect.left, window.innerWidth - minWidth - 8));
    const width = Math.min(minWidth, window.innerWidth - 16);

    if (spaceBelow >= 200 || spaceBelow >= spaceAbove) {
      setDropdownStyle({
        top: rect.bottom + 4,
        left: safeLeft,
        width,
        maxHeight: Math.max(140, Math.min(280, spaceBelow)),
      });
    } else {
      setDropdownStyle({
        bottom: window.innerHeight - rect.top + 4,
        left: safeLeft,
        width,
        maxHeight: Math.max(140, Math.min(280, spaceAbove)),
      });
    }
  };

  useEffect(() => {
    if (!open) return;
    updateDropdownPosition();

    const handleReposition = () => updateDropdownPosition();
    const handleOutsideClick = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapperRef.current?.contains(target)) return;
      if (dropdownRef.current?.contains(target)) return;
      setOpen(false);
      setQuery('');
    };

    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick);

    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
    };
  }, [open]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [query, open]);

  const handleSelectOption = (opt: SearchableOption) => {
    onChange(opt.value);
    setOpen(false);
    setQuery('');
    inputRef.current?.blur();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter')) {
      e.preventDefault();
      setOpen(true);
      return;
    }
    if (!open) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) =>
        filteredOptions.length > 0 ? (prev + 1) % filteredOptions.length : 0
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) =>
        filteredOptions.length > 0
          ? (prev - 1 + filteredOptions.length) % filteredOptions.length
          : 0
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredOptions[highlightedIndex] || filteredOptions[0];
      if (target) {
        handleSelectOption(target);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      setQuery('');
      inputRef.current?.blur();
    }
  };

  const displayText = open
    ? query
    : selectedOption
    ? selectedOption.label
    : emptyLabel || '';

  const showClearBtn =
    !disabled &&
    allowClear &&
    (open ? query.length > 0 : value !== clearValue && value !== '');

  return (
    <div ref={wrapperRef} className={`relative ${className}`}>
      {required && (
        <input
          type="text"
          tabIndex={-1}
          aria-hidden="true"
          required
          value={value}
          onChange={() => {}}
          className="sr-only pointer-events-none"
        />
      )}

      <div className="relative flex items-center">
        <Search
          className={`pointer-events-none absolute left-2.5 text-zinc-400 shrink-0 ${
            compact ? 'w-3.5 h-3.5' : 'w-4 h-4'
          }`}
        />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          autoComplete="off"
          disabled={disabled}
          value={displayText}
          placeholder={
            open
              ? placeholder
              : selectedOption
              ? selectedOption.label
              : emptyLabel || placeholder
          }
          onFocus={() => {
            if (disabled) return;
            setOpen(true);
            setQuery('');
          }}
          onClick={() => {
            if (disabled) return;
            if (!open) {
              setOpen(true);
              setQuery('');
            }
          }}
          onChange={(e) => {
            if (!open) setOpen(true);
            setQuery(e.target.value);
          }}
          onKeyDown={handleKeyDown}
          className={`w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 dark:placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-orange-500 disabled:opacity-60 ${
            compact ? 'pl-8 pr-12 py-1.5 text-xs' : 'pl-8 pr-14 py-2 text-sm'
          } ${inputClassName}`}
        />

        <div className="absolute right-1.5 flex items-center gap-0.5">
          {showClearBtn && (
            <button
              type="button"
              tabIndex={-1}
              aria-label="Limpar seleção"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (open && query.length > 0) {
                  setQuery('');
                  inputRef.current?.focus();
                } else {
                  onChange(clearValue);
                  setQuery('');
                  setOpen(false);
                }
              }}
              className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-zinc-800 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              <X className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            aria-label="Abrir lista"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (disabled) return;
              if (open) {
                setOpen(false);
                setQuery('');
                inputRef.current?.blur();
              } else {
                setOpen(true);
                setQuery('');
                inputRef.current?.focus();
              }
            }}
            className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-zinc-800 text-zinc-400"
          >
            <ChevronDown
              className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} transition-transform ${
                open ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {open &&
        dropdownStyle &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={dropdownRef}
            style={{
              position: 'fixed',
              top: dropdownStyle.top,
              bottom: dropdownStyle.bottom,
              left: dropdownStyle.left,
              width: dropdownStyle.width,
              maxHeight: dropdownStyle.maxHeight,
              zIndex: 9999,
            }}
            className="rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl overflow-y-auto overscroll-contain py-1"
          >
            {filteredOptions.length === 0 ? (
              <div className="px-3 py-3 text-xs text-zinc-500 dark:text-zinc-400 text-center">
                {emptySearchText}
              </div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightedIndex;
                return (
                  <button
                    key={`${opt.value}-${idx}`}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onClick={() => handleSelectOption(opt)}
                    className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                      isHighlighted
                        ? 'bg-orange-50 dark:bg-orange-950/60 text-orange-950 dark:text-orange-100'
                        : isSelected
                        ? 'bg-purple-50/70 dark:bg-purple-950/40 text-purple-950 dark:text-purple-100'
                        : 'text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className={`truncate ${compact ? 'text-xs' : 'text-sm'} ${isSelected ? 'font-bold' : 'font-medium'}`}>
                        {opt.label}
                      </div>
                      {opt.sublabel && (
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                          {opt.sublabel}
                        </div>
                      )}
                    </div>
                    {isSelected && (
                      <Check className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />
                    )}
                  </button>
                );
              })
            )}
          </div>,
          document.body
        )}
    </div>
  );
}
