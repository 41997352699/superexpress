import type { AppSettings } from '../types';
import ShareAppButton from './ShareAppButton';

interface AppFooterProps {
  settings: Partial<AppSettings> | null;
}

export default function AppFooter({ settings }: AppFooterProps) {
  const name = settings?.company_name || 'Motoboy';
  const phone = settings?.company_phone || '(41) 99999-0000';

  return (
    <footer className="border-t border-zinc-800 bg-zinc-950 text-zinc-300 py-4 px-4 sm:px-6 mt-auto">
      <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-white">
          <span className="text-orange-400">●</span> {name}
        </span>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <ShareAppButton appName={name} />
          <a
            href={`tel:${phone.replace(/\D/g, '')}`}
            className="text-blue-400 hover:text-blue-300 transition-colors tabular-nums font-medium"
          >
            Telefone: {phone}
          </a>
        </div>
      </div>
    </footer>
  );
}
