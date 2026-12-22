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
        // Till on a tablet in landscape, stock view on a phone in portrait
        orientation: 'any',
        background_color: '#faf6f0',
        theme_color: '#2b2622',
        start_url: '/',
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        // Cache only the app shell. Never serve API responses (prices, stock) from cache.
        globPatterns: ['**/*.{js,css,html,svg}'],
        navigateFallbackDenylist: [
          /^\/paid\.html/,
          /^\/admin-api/,
          /^\/shop-api/,
          /^\/pos\//,
          /^\/inventory\//,
        ],
      },
    }),
  ],
  server: {
    // Locally the same origin as the app: the API's session cookie works without CORS special cases.
    // Port of the pos service as in apps/pos/.env.example.
    proxy: {
      '/admin-api': 'http://localhost:3000',
      '/inventory': 'http://localhost:3003',
      '/pos': 'http://localhost:3005',
    },
  },
  build: {
    sourcemap: true,
  },
});
