import { LogOut, Menu, Moon, Radio, ShieldCheck, Sun, Volume2, VolumeX, X } from 'lucide-react';
import type { UserProfile } from '../types';
import { PWAInstallButton } from './PWAControls';
import ShareAppButton from './ShareAppButton';

interface BrandHeaderProps {
  user: UserProfile;
  dark: boolean;
  onToggleDark: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onLogout: () => void;
  onRequestExit?: () => void;
  onToggleCourierOnline?: () => void;
  togglingOnline?: boolean;
  onOpenPermissions?: () => void;
  permissionsNeedsAttention?: boolean;
  onOpenAudioCenter?: () => void;
  continuousAudioPlaying?: boolean;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
}

export default function BrandHeader({
  user,
  dark,
  onToggleDark,
  soundEnabled,
  onToggleSound,
  onLogout,
  onRequestExit,
  onToggleCourierOnline,
  togglingOnline,
  onOpenPermissions,
  permissionsNeedsAttention,
  onOpenAudioCenter,
  continuousAudioPlaying,
  sidebarOpen,
  onToggleSidebar,
}: BrandHeaderProps) {
  const roleLabel =
    user.role === 'admin'
      ? 'Central'
      : user.role === 'courier'
      ? 'Motoboy'
      : 'Cliente';

  const isFullWidthHeader = Boolean(onToggleSidebar) && !sidebarOpen;

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-800 bg-zinc-950 text-white shadow-sm">
      <div
        className={`${
          isFullWidthHeader ? 'max-w-none w-full px-3 sm:px-5' : 'max-w-[1440px] mx-auto px-3 sm:px-6'
        } h-16 flex items-center justify-between gap-2 sm:gap-4`}
      >
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          {onToggleSidebar && (
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label={sidebarOpen ? 'Recolher menu lateral' : 'Abrir menu lateral'}
              title={sidebarOpen ? 'Recolher menu lateral (Tela cheia)' : 'Abrir menu lateral'}
              aria-expanded={Boolean(sidebarOpen)}
              className={`p-2 rounded-lg border transition-colors shrink-0 ${
                sidebarOpen
                  ? 'border-orange-500 bg-orange-600/20 text-orange-300 hover:bg-orange-600/30'
                  : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 hover:text-white'
              }`}
            >
              <Menu className="w-5 h-5" />
            </button>
          )}
          <img
            src="/src/assets/images/brand_express_logo_1795625096035.jpg"
            alt="Logo Motoboy"
            referrerPolicy="no-referrer"
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg object-cover border border-orange-500/60 shrink-0"
          />
          <span className="font-display font-extrabold text-base sm:text-xl tracking-tight text-white whitespace-nowrap truncate">
            Motoboy
          </span>
        </div>

        <div className="hidden lg:flex items-center gap-2 text-xs text-zinc-300">
          <span className="font-semibold text-white">{user.full_name}</span>
          <span aria-hidden="true">·</span>
          <span className="px-2 py-0.5 rounded bg-purple-600/30 border border-purple-500/40 text-purple-200 font-semibold">
            {roleLabel}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono text-orange-300">{user.registration_number}</span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          {user.role === 'courier' && onToggleCourierOnline && (
            <button
              type="button"
              onClick={onToggleCourierOnline}
              disabled={togglingOnline}
              className={`px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-lg text-xs font-bold text-white transition-colors whitespace-nowrap shrink-0 ${
                user.is_online === 1
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-red-600 hover:bg-red-700'
              }`}
            >
              {user.is_online === 1 ? 'Online' : 'Off-line'}
            </button>
          )}

          <PWAInstallButton compact />
          <ShareAppButton compact />

          {onOpenPermissions && permissionsNeedsAttention && (
            <button
              type="button"
              onClick={onOpenPermissions}
              aria-label="Permissões e Segundo Plano"
              title="Configurar notificações, som e segundo plano"
              className="relative inline-flex items-center gap-1.5 px-2.5 py-1.5 sm:py-2 rounded-lg border border-amber-500/70 bg-amber-600/20 text-amber-200 hover:bg-amber-600/30 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span className="hidden md:inline">Permissões</span>
              <span className="w-2 h-2 rounded-full bg-orange-500" aria-hidden="true" />
            </button>
          )}

          {onOpenAudioCenter && (
            <button
              type="button"
              onClick={onOpenAudioCenter}
              aria-label="Áudio Contínuo e Alertas em 2º Plano"
              title="Central de Áudio Contínuo, Volume, Repetições e Testes"
              className={`relative inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 sm:py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                continuousAudioPlaying
                  ? 'border-emerald-500 bg-emerald-600/25 text-emerald-200 hover:bg-emerald-600/35'
                  : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
              }`}
            >
              <Radio className={`w-4 h-4 shrink-0 ${continuousAudioPlaying ? 'text-emerald-400 animate-pulse' : 'text-purple-400'}`} />
              <span className="hidden md:inline">Áudio 2º Plano</span>
              {continuousAudioPlaying && (
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" aria-hidden="true" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onToggleSound}
            aria-label={soundEnabled ? 'Desligar som' : 'Ligar som'}
            title={soundEnabled ? 'Som ligado (clique para silenciar)' : 'Som desligado (clique para ativar)'}
            className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 sm:py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              soundEnabled
                ? 'border-orange-500 bg-orange-600 text-white hover:bg-orange-700'
                : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            <span className="hidden sm:inline">{soundEnabled ? 'Som Ligado' : 'Som Desligado'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleDark}
            aria-label={dark ? 'Ativar tema claro' : 'Ativar tema escuro'}
            title={dark ? 'Tema claro' : 'Tema escuro'}
            className="p-1.5 sm:p-2 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 transition-colors"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-lg border border-zinc-700 bg-zinc-900 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sair da conta</span>
          </button>

          {onRequestExit && (
            <button
              type="button"
              onClick={onRequestExit}
              aria-label="Fechar aplicativo"
              title="Fechar aplicativo ou manter em segundo plano"
              className="p-1.5 sm:p-2 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-red-500/70 hover:bg-red-600/20 hover:text-white transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
