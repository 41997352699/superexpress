import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { ClipboardPaste, FolderOpen, FolderSearch, Upload } from 'lucide-react';

interface AudioFilePickerProps {
  disabled?: boolean;
  busyLabel?: string;
  buttonLabel?: string;
  compact?: boolean;
  onFileSelected: (file: File) => void | Promise<void>;
  onFeedbackError?: (message: string) => void;
}

interface OpenFilePickerWindow extends Window {
  showOpenFilePicker?: (options?: {
    multiple?: boolean;
    excludeAcceptAllOption?: boolean;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<Array<{ getFile: () => Promise<File> }>>;
}

export default function AudioFilePicker({
  disabled = false,
  busyLabel = 'Enviando...',
  buttonLabel = 'Escolher arquivo de som (MP3)',
  compact = false,
  onFileSelected,
  onFeedbackError,
}: AudioFilePickerProps) {
  // Primary input mixes audio extensions + application/octet-stream so Android Chrome bypasses
  // the Camera / Voice Recorder / Media-only sheet and opens the Document / File browser directly.
  const filteredInputRef = useRef<HTMLInputElement | null>(null);
  // Secondary input omits `accept` completely (*/*) so every folder (Downloads, Músicas, Meus Arquivos)
  // and every .mp3 file is guaranteed selectable on any Android OEM.
  const allFoldersInputRef = useRef<HTMLInputElement | null>(null);
  const pasteZoneRef = useRef<HTMLDivElement | null>(null);

  const [dragOver, setDragOver] = useState(false);
  const [pasteFocused, setPasteFocused] = useState(false);
  const [localHint, setLocalHint] = useState('');

  const reportError = (msg: string) => {
    setLocalHint(msg);
    onFeedbackError?.(msg);
  };

  async function dataUrlToFile(dataUrl: string, fallbackName = 'som-colado.mp3'): Promise<File> {
    const resp = await fetch(dataUrl);
    const blob = await resp.blob();
    const mime = (blob.type || 'audio/mpeg').toLowerCase();
    const ext = mime.includes('wav')
      ? 'wav'
      : mime.includes('ogg')
      ? 'ogg'
      : mime.includes('mp4') || mime.includes('m4a')
      ? 'm4a'
      : mime.includes('aac')
      ? 'aac'
      : 'mp3';
    const name = fallbackName.includes('.') ? fallbackName : `som-colado.${ext}`;
    return new File([blob], name, { type: mime });
  }

  function clearPasteZone() {
    if (pasteZoneRef.current) {
      pasteZoneRef.current.innerHTML = '';
    }
  }

  async function pickViaNativeOrFilteredInput() {
    if (disabled) return;
    setLocalHint('');

    const win = typeof window !== 'undefined' ? (window as OpenFilePickerWindow) : undefined;
    let isTopLevel = false;
    try {
      isTopLevel = Boolean(win && win.self === win.top);
    } catch {
      isTopLevel = false;
    }

    if (isTopLevel && typeof win?.showOpenFilePicker === 'function') {
      try {
        const handles = await win.showOpenFilePicker({
          multiple: false,
          excludeAcceptAllOption: false,
          types: [
            {
              description: 'Arquivos de Som (MP3, WAV, OGG, M4A)',
              accept: {
                'audio/mpeg': ['.mp3', '.mpeg', '.mpga'],
                'audio/wav': ['.wav'],
                'audio/ogg': ['.ogg', '.opus'],
                'audio/mp4': ['.m4a'],
                'audio/aac': ['.aac'],
                'application/octet-stream': ['.mp3'],
              },
            },
          ],
        });
        const handle = handles?.[0];
        if (handle) {
          const file = await handle.getFile();
          if (file) {
            await onFileSelected(file);
          }
        }
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        // Fall back to standard file input below
      }
    }

    filteredInputRef.current?.click();
  }

  function pickFromAllFolders() {
    if (disabled) return;
    setLocalHint('');
    allFoldersInputRef.current?.click();
  }

  async function processExtractedTextPayload(raw: string): Promise<boolean> {
    const txt = (raw || '').trim();
    if (!txt) return false;

    const dataUriMatch = txt.match(/data:(?:audio\/[a-zA-Z0-9.+-]+|application\/ogg);base64,[A-Za-z0-9+/=]+/i);
    if (dataUriMatch) {
      const file = await dataUrlToFile(dataUriMatch[0]);
      await onFileSelected(file);
      return true;
    }

    if (/^(file:\/\/|content:\/\/|\/storage\/|\/sdcard\/|[a-zA-Z]:\\)/i.test(txt) || /\.mp3(\?.*)?$/i.test(txt)) {
      reportError(
        'O celular colou apenas o nome/caminho do arquivo. Por segurança do Android, arquivos copiados em "Meus Arquivos" não vêm pelo Colar — toque em "Abrir Pastas (Downloads / Músicas)" logo acima para escolher esse .mp3 direto da pasta.'
      );
      return true;
    }

    reportError(
      'O que foi colado não é um arquivo de áudio MP3. Toque em "Abrir Pastas (Downloads / Músicas)" acima para selecionar o arquivo .mp3 no celular.'
    );
    return true;
  }

  async function handlePaste(e: ClipboardEvent<HTMLDivElement>) {
    e.preventDefault();
    if (disabled) return;
    setLocalHint('');
    clearPasteZone();

    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      await onFileSelected(files[0]);
      return;
    }

    const items = e.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (
          it.kind === 'file' ||
          it.type.startsWith('audio/') ||
          it.type === 'application/ogg' ||
          it.type === 'application/octet-stream'
        ) {
          const f = it.getAsFile();
          if (f) {
            await onFileSelected(f);
            return;
          }
        }
      }
    }

    const html = e.clipboardData?.getData('text/html') || '';
    if (html && (await processExtractedTextPayload(html))) {
      return;
    }

    const txt = e.clipboardData?.getData('text/plain') || '';
    if (txt && (await processExtractedTextPayload(txt))) {
      return;
    }

    reportError(
      'Nenhum arquivo MP3 veio na área de transferência. Se você copiou em "Meus Arquivos / Arquivos", use o botão "Abrir Pastas (Downloads / Músicas)" logo acima para selecionar o .mp3.'
    );
  }

  async function handleClipboardButton() {
    if (disabled) return;
    setLocalHint('');
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;

    try {
      if (clip && typeof clip.read === 'function') {
        const items = await clip.read();
        for (const item of items) {
          const audioType = item.types.find(
            (t) => t.startsWith('audio/') || t === 'application/ogg' || t === 'application/octet-stream'
          );
          if (audioType) {
            const blob = await item.getType(audioType);
            const ext = audioType.includes('wav')
              ? 'wav'
              : audioType.includes('ogg')
              ? 'ogg'
              : audioType.includes('mp4') || audioType.includes('m4a')
              ? 'm4a'
              : 'mp3';
            const file = new File([blob], `som-colado.${ext}`, { type: blob.type || audioType });
            await onFileSelected(file);
            return;
          }
          if (item.types.includes('text/html')) {
            const blob = await item.getType('text/html');
            const htmlText = await blob.text();
            if (htmlText.includes('data:audio/') && (await processExtractedTextPayload(htmlText))) {
              return;
            }
          }
        }
      }
      if (clip && typeof clip.readText === 'function') {
        const txt = (await clip.readText()).trim();
        if (txt && (await processExtractedTextPayload(txt))) {
          return;
        }
      }

      pasteZoneRef.current?.focus();
      reportError(
        'Não há arquivo de áudio na área de transferência. Segure o dedo dentro da caixa tracejada abaixo e toque em "Colar", ou toque em "Abrir Pastas (Downloads / Músicas)" acima.'
      );
    } catch {
      pasteZoneRef.current?.focus();
      reportError(
        'Toque e segure dentro da caixa tracejada abaixo e escolha "Colar", ou toque em "Abrir Pastas (Downloads / Músicas)" acima.'
      );
    }
  }

  async function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    if (disabled) return;
    setLocalHint('');
    const f = e.dataTransfer?.files?.[0];
    if (f) {
      await onFileSelected(f);
    }
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      className={`space-y-2.5 rounded-xl transition-colors ${
        dragOver ? 'ring-2 ring-purple-500 bg-purple-50/70 dark:bg-purple-950/30 p-2' : ''
      }`}
    >
      {/* Hidden input 1: includes application/octet-stream so Android opens File Manager instead of Voice Recorder */}
      <input
        ref={filteredInputRef}
        type="file"
        accept=".mp3,.wav,.ogg,.m4a,.aac,audio/*,application/octet-stream"
        disabled={disabled}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) await onFileSelected(f);
        }}
        className="hidden"
      />

      {/* Hidden input 2: no accept filter so all folders and .mp3 files are always visible */}
      <input
        ref={allFoldersInputRef}
        type="file"
        disabled={disabled}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) await onFileSelected(f);
        }}
        className="hidden"
      />

      <div className="flex flex-wrap items-center gap-2 select-none">
        <button
          type="button"
          disabled={disabled}
          onClick={pickViaNativeOrFilteredInput}
          className={`select-none inline-flex items-center gap-1.5 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold cursor-pointer disabled:opacity-60 ${
            compact ? 'px-3 py-1.5' : 'px-3.5 py-2'
          }`}
        >
          <FolderOpen className={compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} />
          {disabled ? busyLabel : buttonLabel}
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={pickFromAllFolders}
          className={`select-none inline-flex items-center gap-1.5 rounded-lg border border-purple-400 dark:border-purple-600 bg-purple-50 dark:bg-purple-950/40 text-purple-900 dark:text-purple-100 text-xs font-bold hover:bg-purple-100 dark:hover:bg-purple-900/50 cursor-pointer disabled:opacity-60 ${
            compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
          }`}
        >
          <FolderSearch className="w-3.5 h-3.5" />
          Abrir Pastas (Downloads / Músicas)
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={handleClipboardButton}
          className={`select-none inline-flex items-center gap-1.5 rounded-lg border border-purple-300 dark:border-purple-700 bg-white dark:bg-zinc-900 text-purple-800 dark:text-purple-200 text-xs font-semibold hover:bg-purple-50 dark:hover:bg-purple-950/40 disabled:opacity-60 ${
            compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
          }`}
        >
          <ClipboardPaste className="w-3.5 h-3.5" />
          Colar MP3
        </button>
      </div>

      {/* Rich contentEditable paste zone (opaque & empty DOM so Android shows "Colar" instead of "Copiar / Selecionar tudo") */}
      <div
        className={`relative rounded-lg border border-dashed text-xs transition-colors ${
          pasteFocused
            ? 'border-purple-600 bg-purple-50/70 dark:bg-purple-950/30 ring-2 ring-purple-400/50'
            : 'border-purple-300 dark:border-purple-700 bg-white/90 dark:bg-zinc-900'
        }`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none select-none flex items-center gap-2 px-3 py-2.5 text-zinc-500 dark:text-zinc-400"
        >
          <Upload className="w-3.5 h-3.5 shrink-0 text-purple-600 dark:text-purple-400" />
          <span className="truncate">
            Toque e segure AQUI dentro para <strong className="text-purple-800 dark:text-purple-200">COLAR</strong> o MP3 (ou arraste o arquivo)
          </span>
        </div>
        <div
          ref={pasteZoneRef}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-label="Área para colar arquivo de som MP3"
          tabIndex={disabled ? -1 : 0}
          onFocus={() => setPasteFocused(true)}
          onBlur={() => {
            setPasteFocused(false);
            clearPasteZone();
          }}
          onInput={clearPasteZone}
          onPaste={handlePaste}
          className="absolute inset-0 z-10 w-full h-full bg-transparent text-transparent caret-purple-600 cursor-text rounded-lg px-3 py-2.5 focus:outline-none"
        />
      </div>

      {localHint && (
        <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-1.5 text-[11px] font-medium text-amber-900 dark:text-amber-200">
          {localHint}
        </div>
      )}

      <p className="select-none text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
        Dica no celular: se abrir na tela &ldquo;Recentes&rdquo;, toque no menu <strong>☰</strong> (ou <strong>Procurar / Meus Arquivos</strong>) para abrir{' '}
        <strong>Downloads</strong> ou <strong>Músicas</strong> e escolher qualquer arquivo <strong>.mp3</strong> (máx. 3 MB).
      </p>
    </div>
  );
}
