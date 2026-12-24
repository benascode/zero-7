import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// By default the throw-away Compose stack on this host (self-signed certificates). The tests
// change data (registers, stock, orders): another installation only on purpose, a test or
// staging deployment with the CI store settings (STORE_LEGAL_NAME "Example Store", STORE_EMAIL
// shop@example.com) and PAYMENT_DEMO, never production. It needs all three URLs and
// E2E_CONFIRM set to the three host names (shop,api,pos); their certificates are checked.
// No traces there: they would keep the superadmin password of the sign-in requests.
const { E2E_SHOP_URL, E2E_API_URL, E2E_POS_URL } = process.env;
const remote = [
  ['E2E_SHOP_URL', E2E_SHOP_URL ?? ''],
  ['E2E_API_URL', E2E_API_URL ?? ''],
  ['E2E_POS_URL', E2E_POS_URL ?? ''],
] as const;

function target(): { shop: string; api: string; pos: string; local: boolean } {
  if (remote.every(([, u]) => u === '')) {
    return {
      shop: 'https://www.localhost',
      api: 'https://api.localhost',
      pos: 'https://kasse.localhost',
      local: true,
    };
  }
  const [shop, api, pos] = remote.map(([name, u]) => {
    // The value is not repeated in the error: it might carry credentials.
    const url = URL.canParse(u) ? new URL(u) : undefined;
    const plain =
      url?.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
    if (url?.protocol !== 'https:' || !plain) {
      throw new Error(`${name} must be a plain https origin`);
    }
    return url.origin;
  }) as [string, string, string];
  // All three hosts receive the superadmin password and get data changed: each one confirmed.
  const hosts = [shop, api, pos].map((o) => new URL(o).hostname).join(',');
  if (process.env.E2E_CONFIRM !== hosts) {
    throw new Error(`the tests change data on ${hosts}: set E2E_CONFIRM=${hosts} to confirm`);
  }
  return { shop, api, pos, local: false };
}

const t = target();
export const SHOP = t.shop;
export const API = t.api;
export const POS = t.pos;
/** Compose stack on this host: self-signed certificates, names resolved to 127.0.0.1. */
export const LOCAL = t.local;

// The fake camera shows a label with the code 2900000000018 (sample stock).
const label = fileURLToPath(new URL('fixtures/label.mjpeg', import.meta.url));

export default defineConfig({
  testDir: 'tests',
  globalSetup: './setup.ts',
  // One stack, shared data (registers, stocktakes): the files run one after the other.
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // A deployment behind a platform router (rollouts, node drains) gets the same retry as CI.
  retries: process.env.CI || !LOCAL ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'report' }]],
  outputDir: 'results',
  use: {
    ...devices['Desktop Chrome'],
    ignoreHTTPSErrors: LOCAL,
    locale: 'de-CH',
    trace: LOCAL ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
    launchOptions: {
      args: [
        ...(LOCAL
          ? ['--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP localhost 127.0.0.1']
          : []),
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        `--use-file-for-fake-video-capture=${label}`,
      ],
    },
  },
});
