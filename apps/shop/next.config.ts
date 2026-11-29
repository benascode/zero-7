import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/**
 * Sicherheits-Header für alle Seiten. Die Content-Security-Policy wird pro Request
 * mit Nonce in src/proxy.ts gesetzt.
 */
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(self)' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
];

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ['@zero7/shared'],
  images: {
    formats: ['image/avif', 'image/webp'],
    remotePatterns: process.env.ASSET_HOST
      ? [{ protocol: 'https', hostname: process.env.ASSET_HOST }]
      : [],
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  async redirects() {
    // 301 von alten Squarespace-URLs (vollständige Liste in Phase „Shop & Website“)
    return [
      { source: '/cart', destination: '/warenkorb', permanent: true },
      { source: '/contact', destination: '/kontakt', permanent: true },
    ];
  },
};

export default withNextIntl(nextConfig);
