import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import { updateActivated, updateReady } from './app-update';
import { I18nProvider } from './i18n';
import './index.css';

const updateSW = registerSW({
  immediate: true,
  // Shown in the till when no sale runs (app-update.ts); reloading takes the new version.
  onNeedRefresh: () => updateReady(() => updateSW(true)),
  // Never the default reload: another tab may be in the middle of a sale.
  onNeedReload: updateActivated,
});

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);
