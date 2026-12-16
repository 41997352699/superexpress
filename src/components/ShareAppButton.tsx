import { useState } from 'react';
import { Check, Copy, Share2, X } from 'lucide-react';
import { getShareableAppUrl, shareAppNativeOrWeb } from '../utils/nativeBridge';

interface ShareAppButtonProps {
  compact?: boolean;
  appName?: string;
}

export default function ShareAppButton({
  compact = false,
  appName = 'Super Express Motoboy',
}: ShareAppButtonProps) {
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const shareUrl = getShareableAppUrl();

  async function handleShare() {
    const result = await shareAppNativeOrWeb({
      title: appName,
      text: `Acesse e compartilhe o aplicativo ${appName}:`,
      url: shareUrl,
    });
    if (result === 'unsupported') {
      setCopied(false);
      setFallbackOpen(true);
    }
  }

  async function handleCopy() {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(shareUrl);
        setCopied(true);
        setTimeout(() => setCopied(false), 3000);
        return;
      }
    } catch {
      // Fallback below
    }

    try {
      const input = document.createElement('textarea');
      input.value = shareUrl;
      input.setAttribute('readonly', 'true');
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      document.body.removeChild(input);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch {
      // User can still copy manually from the visible input
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={handleShare}
        aria-label="Compartilhar Aplicativo"
        title="Compartilhar Aplicativo"
        className={
          compact
            ? 'inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 sm:py-2 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 hover:border-orange-500/60 text-xs font-semibold transition-colors whitespace-nowrap shrink-0'
            : 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800 hover:border-orange-500/60 text-xs font-semibold transition-colors whitespace-nowrap'
        }
      >
        <Share2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-orange-400 shrink-0" />
        <span className={compact ? 'hidden xl:inline' : ''}>Compartilhar Aplicativo</span>
      </button>

      {fallbackOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="share-app-modal-title"
          onClick={() => setFallbackOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-orange-600 text-white shrink-0">
                  <Share2 className="w-4 h-4" />
                </div>
                <div>
                  <h2 id="share-app-modal-title" className="font-display font-bold text-sm sm:text-base">
                    Compartilhar Aplicativo
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Copie o link abaixo para enviar pelo WhatsApp, SMS ou outro aplicativo.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFallbackOpen(false)}
                aria-label="Fechar janela de compartilhamento"
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                readOnly
                value={shareUrl}
                onFocus={(e) => e.currentTarget.select()}
                aria-label="Link do aplicativo"
                className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-xs font-mono text-zinc-900 dark:text-zinc-100 select-all"
              />
              <button
                type="button"
                onClick={handleCopy}
                className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold text-white transition-colors shrink-0 ${
                  copied
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-orange-600 hover:bg-orange-700'
                }`}
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Link copiado!' : 'Copiar link'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
