/**
 * End-to-end tests: real browser, real API, real database (seeded), mock payment provider.
 *
 *   npm run dev:backend & npm run dev:frontend      (and optionally the AI service)
 *   npm run e2e                                      all journeys
 *   npm run e2e -- --grep @ai                        only the AI journeys (need the AI service)
 *
 * Environment: E2E_BASE_URL (default http://localhost:5173), E2E_API_URL (default {base}/api/v1 via the Vite proxy),
 * DATABASE_URL (to mark the test shopper's e-mail verified), ADMIN_EMAIL / ADMIN_PASSWORD, E2E_SELLER_EMAIL / E2E_SELLER_PASSWORD.
 */
import { defineConfig, devices } from '@playwright/test';

const base = process.env.E2E_BASE_URL ?? 'http://localhost:5173';

export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  fullyParallel: false, // journeys share one database; keep them ordered and independent of timing
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: base,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grep: /@mobile/ },
  ],
});
