import { Bell, Check } from 'lucide-react';
import { formatDateTime } from '../utils/geo';
import type { Notice } from '../types';

interface NoticesBannerProps {
  notices: Notice[];
  onMarkRead: (id: number) => void;
}

export default function NoticesBanner({ notices, onMarkRead }: NoticesBannerProps) {
  const unread = notices.filter((n) => !n.is_read);
  if (unread.length === 0) return null;

  return (
    <div className="space-y-2 mb-5">
      {unread.map((n) => (
        <div
          key={n.id}
          className="rounded-xl border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-blue-600 text-white shrink-0">
              <Bell className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                {n.title}
              </div>
              <p className="text-sm text-zinc-700 dark:text-zinc-200 mt-0.5">{n.message}</p>
              <div className="text-xs text-blue-700 dark:text-blue-300 mt-1">
                Enviado pela Central · {formatDateTime(n.created_at)}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onMarkRead(n.id)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            <Check className="w-3.5 h-3.5" />
            Ciente
          </button>
        </div>
      ))}
    </div>
  );
}
