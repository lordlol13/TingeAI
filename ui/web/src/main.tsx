import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

function notifyNativeError(message: string) {
  try {
    window.__TIYIN_NATIVE__?.reportUiError?.(message);
  } catch {
    // Ignore native bridge logging errors
  }
}

window.addEventListener('error', (event) => {
  const detail = event.message || String(event.error || 'Unknown script error');
  notifyNativeError(detail);
});

window.addEventListener('unhandledrejection', (event) => {
  const detail =
    event.reason instanceof Error
      ? event.reason.message
      : String(event.reason ?? 'Unhandled promise rejection');
  notifyNativeError(detail);
});

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<App />);
  window.requestAnimationFrame(() => {
    try {
      window.__TIYIN_NATIVE__?.onUiReady?.();
    } catch {
      // Ignore outside native bridge
    }
  });
}
