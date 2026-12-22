import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// Only the throw-away Compose stack on this host: the tests change data (registers, stock,
// orders) and trust its self-signed certificates, so there is deliberately no override.
export const SHOP = 'https://www.localhost';
export const API = 'https://api.localhost';
export const POS = 'https://kasse.localhost';

// The fake camera shows a label with the code 2900000000018 (sample stock).
const label = fileURLToPath(new URL('fixtures/label.mjpeg', import.meta.url));

export default defineConfig({
  testDir: 'tests',
  globalSetup: './setup.ts',
  // One stack, shared data (registers, stocktakes): the files run one after the other.
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'report' }]],
  outputDir: 'results',
  use: {
    ...devices['Desktop Chrome'],
    ignoreHTTPSErrors: true,
    locale: 'de-CH',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      args: [
        '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP localhost 127.0.0.1',
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        `--use-file-for-fake-video-capture=${label}`,
      ],
    },
  },
});
