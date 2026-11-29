import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      manifest: {
        name: 'zero-7 Kasse',
        short_name: 'Kasse',
        lang: 'de-CH',
        display: 'standalone',
        // Kasse auf dem Tablet quer, Lager-Ansicht auf dem Smartphone hoch
        orientation: 'any',
        background_color: '#faf6f0',
        theme_color: '#2b2622',
        start_url: '/',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        // Nur die App-Hülle cachen. API-Antworten (Preise, Bestand) nie aus dem Cache.
        globPatterns: ['**/*.{js,css,html,svg}'],
        navigateFallbackDenylist: [/^\/admin-api/, /^\/shop-api/],
      },
    }),
  ],
  server: {
    // Lokal dieselbe Origin wie die App: Das Sitzungs-Cookie der API gilt ohne CORS-Sonderfälle
    proxy: { '/admin-api': 'http://localhost:3000' },
  },
  build: {
    sourcemap: true,
  },
});
