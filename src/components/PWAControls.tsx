import { useState } from 'react';
import { Download, RefreshCw, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { triggerAppUpdateReload } from '../utils/audio';
import { isNativeApp } from '../utils/nativeBridge';

import { getTotalOfflinePendingCount } from '../utils/offlineQueue';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  const pendingCount = getTotalOfflinePendingCount();
  if (isOnline && pendingCount === 0) return null;

  if (!isOnline) {
    return (
      <div
        role="status"
        className="bg-red-700 text-white px-4 py-2 border-b border-red-800 text-xs sm:text-sm font-semibold"
      >
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-center gap-2 text-center">
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>
            Sem conexão — seus dados estão salvos e vão enviar quando voltar
            {pendingCount > 0 ? ` (${pendingCount} pendente${pendingCount > 1 ? 's' : ''})` : ''}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      className="bg-amber-600 text-white px-4 py-1.5 border-b border-amber-700 text-xs font-semibold"
    >
      <div className="max-w-[1440px] mx-auto flex items-center justify-center gap-2 text-center">
        <span>
          Sinal restabelecido — enviando {pendingCount} item(ns) salvo(s)...
        </span>
      </div>
    </div>
  );
}

export function UpdatePromptBanner({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="bg-blue-700 text-white px-4 py-2.5 border-b border-blue-800">
      <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
        <div className="flex items-center gap-2 font-semibold">
          <RefreshCw className="w-4 h-4 shrink-0" />
          <span>Nova versão do Motoboy disponível!</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => triggerAppUpdateReload()}
            className="px-3 py-1 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-bold text-xs transition-colors"
          >
            Atualizar Agora
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Fechar aviso de atualização"
            className="p-1 rounded hover:bg-blue-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function PWAInstallButton({ compact = false }: { compact?: boolean }) {
  const { canInstallNatively, isInstalled, isIOS, platform, promptInstall } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  if (isNativeApp() || isInstalled) return null;

  async function handleClick() {
    if (canInstallNatively) {
      const outcome = await promptInstall();
      if (outcome !== 'unavailable') return;
    }
    setShowGuideModal(true);
  }

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title="Instalar aplicativo no celular ou computador"
        className={`inline-flex items-center gap-1.5 rounded-lg border border-orange-500/70 bg-orange-600/20 hover:bg-orange-600 text-orange-200 hover:text-white font-semibold transition-colors whitespace-nowrap shrink-0 ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-xs'
        }`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className={compact ? 'hidden sm:inline' : 'inline'}>Instalar App</span>
      </button>

      {showGuideModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2 sm:p-4">
          <div className="w-full max-w-md max-h-[calc(100dvh-1.5rem)] rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 p-4 sm:p-5 shadow-2xl flex flex-col overflow-hidden space-y-4">
            <div className="flex items-start justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-orange-600 text-white">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display font-bold text-base">Instalar Motoboy</h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Funciona igual no Computador, Android e iPhone
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-3">
              {isIOS ? (
                <div className="space-y-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 p-3.5 text-xs sm:text-sm">
                  <p className="font-bold text-blue-900 dark:text-blue-200 flex items-center gap-1.5">
                    <Share className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    Como instalar no iPhone (iOS / Safari):
                  </p>
                  <ol className="list-decimal pl-5 space-y-1.5 text-zinc-700 dark:text-zinc-300">
                    <li>
                      Toque no botão <strong>Compartilhar</strong> (quadrado com seta para cima) na barra do Safari.
                    </li>
                    <li>
                      Role e toque em <strong>&ldquo;Adicionar à Tela de Início&rdquo;</strong>.
                    </li>
                    <li>
                      Toque em <strong>Adicionar</strong> e abra o app <strong>Motoboy</strong> pelo ícone na tela inicial para receber notificações mesmo com a tela desligada.
                    </li>
                  </ol>
                </div>
              ) : platform === 'android' ? (
                <div className="space-y-2.5 rounded-xl bg-orange-50 dark:bg-orange-950/40 border border-orange-200 dark:border-orange-800 p-3.5 text-xs sm:text-sm">
                  <p className="font-bold text-orange-900 dark:text-orange-200">
                    Como instalar no Android:
                  </p>
                  <ol className="list-decimal pl-5 space-y-1.5 text-zinc-700 dark:text-zinc-300">
                    <li>
                      Toque no menu <strong>⋮</strong> (três pontinhos) do navegador Chrome.
                    </li>
                    <li>
                      Toque em <strong>&ldquo;Instalar aplicativo&rdquo;</strong> ou <strong>&ldquo;Adicionar à tela inicial&rdquo;</strong>.
                    </li>
                    <li>
                      Depois de instalado, permita notificações e mantenha a bateria em <strong>Sem restrições</strong> para continuar tocando com a tela desligada.
                    </li>
                  </ol>
                </div>
              ) : (
                <div className="space-y-2.5 rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800 p-3.5 text-xs sm:text-sm">
                  <p className="font-bold text-purple-900 dark:text-purple-200">
                    Como instalar no Computador:
                  </p>
                  <p className="text-zinc-700 dark:text-zinc-300">
                    Clique no ícone de <strong>Instalar App</strong> na barra de endereço do navegador (Chrome ou Edge) ou use o menu do navegador em <strong>Instalar Motoboy</strong> para abrir em janela dedicada.
                  </p>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="w-full py-2.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold transition-colors shrink-0"
            >
              Entendi
            </button>
          </div>
        </div>
      )}
    </>
  );
}
