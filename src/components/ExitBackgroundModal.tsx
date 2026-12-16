import { BatteryCharging, BellRing, Power, Smartphone, X } from 'lucide-react';

interface ExitBackgroundModalProps {
  open: boolean;
  busy?: boolean;
  onConfirmKeepBackground: () => void;
  onConfirmCloseAll: () => void;
  onCancel: () => void;
}

export default function ExitBackgroundModal({
  open,
  busy = false,
  onConfirmKeepBackground,
  onConfirmCloseAll,
  onCancel,
}: ExitBackgroundModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="exit-bg-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-2xl overflow-hidden">
        <div className="p-4 sm:p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-orange-600 text-white shrink-0">
                <BellRing className="w-5 h-5" />
              </div>
              <div>
                <h2
                  id="exit-bg-modal-title"
                  className="font-display font-extrabold text-base sm:text-lg leading-snug"
                >
                  Manter aberto em segundo plano para receber corridas?
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                  Escolha se deseja continuar recebendo alertas ou encerrar tudo agora.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              aria-label="Voltar ao aplicativo"
              className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 shrink-0 disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={onConfirmKeepBackground}
              disabled={busy}
              className="w-full text-left rounded-xl border-2 border-emerald-500 bg-emerald-600 hover:bg-emerald-700 text-white p-3.5 shadow-sm transition-colors disabled:opacity-60"
            >
              <div className="flex items-center gap-2.5 font-extrabold text-sm">
                <Smartphone className="w-4 h-4 shrink-0" />
                <span>✅ SIM — Manter aberto em segundo plano</span>
              </div>
              <p className="text-[11px] text-emerald-50 mt-1 leading-relaxed">
                Não fecha nem hiberna: continua acordado recebendo notificações e som mesmo com a tela desligada.
              </p>
            </button>

            <button
              type="button"
              onClick={onConfirmCloseAll}
              disabled={busy}
              className="w-full text-left rounded-xl border border-red-300 dark:border-red-800 bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-950/70 text-red-950 dark:text-red-100 p-3.5 transition-colors disabled:opacity-60"
            >
              <div className="flex items-center gap-2.5 font-extrabold text-sm">
                <Power className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                <span>❌ NÃO — Encerrar e parar avisos</span>
              </div>
              <p className="text-[11px] text-red-800 dark:text-red-200/80 mt-1 leading-relaxed">
                Encerrar tudo, fechar o aplicativo e parar de receber notificações.
              </p>
            </button>
          </div>

          <div className="rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 px-3 py-2 flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-400">
            <BatteryCharging className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>
              Ao escolher <strong>SIM</strong>, basta apertar o botão Início (Home) ou bloquear a tela do celular.
            </span>
          </div>
        </div>

        <div className="px-4 sm:px-5 py-2.5 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 flex justify-end">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-800 transition-colors disabled:opacity-50"
          >
            Voltar ao app
          </button>
        </div>
      </div>
    </div>
  );
}
