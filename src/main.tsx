import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import 'leaflet/dist/leaflet.css';
import './index.css';
import App from './App';

const PublicTrackView = lazy(() => import('./components/PublicTrackView'));

function getPublicTrackToken(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('track');
    if (!raw) return null;
    const cleaned = raw.trim();
    return /^[a-zA-Z0-9_-]{8,80}$/.test(cleaned) ? cleaned : null;
  } catch {
    return null;
  }
}

const trackToken = getPublicTrackToken();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {trackToken ? (
      <Suspense
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 text-zinc-600 dark:text-zinc-300 text-sm font-medium">
            Carregando rastreamento...
          </div>
        }
      >
        <PublicTrackView token={trackToken} />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>
);

