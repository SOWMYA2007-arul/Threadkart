import { expect, test as base, type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import type { Address, AddressInput, CartView } from '@threadkart/shared';

export const ADMIN = { email: process.env.ADMIN_EMAIL ?? 'admin@threadkart.local', password: process.env.ADMIN_PASSWORD ?? '' };
export const SELLER = { email: process.env.E2E_SELLER_EMAIL ?? 'ganga@sample.threadkart.local', password: process.env.E2E_SELLER_PASSWORD ?? 'SampleSeller2026' };
export const shopper = () => ({ email: process.env.E2E_SHOPPER_EMAIL!, password: process.env.E2E_SHOPPER_PASSWORD! });

/** Every test fails if the page throws or logs a console error (network 4xx/5xx noise excluded). */
export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(`console: ${m.text()}`);
      });
      await use(errors);
      expect(errors, 'browser errors during the test').toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export async function login(page: Page, who: { email: string; password: string }, next?: string) {
  await page.goto(next ? `/login?next=${encodeURIComponent(next)}` : '/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: /^Sign in/ }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await dismissToasts(page);
}

export async function dismissToasts(page: Page) {
  for (const b of await page.getByRole('button', { name: 'Dismiss notification' }).all()) await b.click({ timeout: 1000 }).catch(() => {});
}

/**
 * Puts the shopper in a known state through the API: an empty cart, and either no saved addresses
 * (so checkout asks for one) or exactly one. Tests then don't depend on what an earlier test left behind.
 */
export async function resetShopper(request: APIRequestContext, who: { email: string; password: string }, opts: { address: boolean }) {
  const res = await request.post('/api/v1/auth/login', { data: who });
  expect(res.ok(), 'shopper API login').toBeTruthy();
  const headers = { Authorization: `Bearer ${(await res.json()).accessToken as string}` };
  const ok = async (r: Promise<APIResponse>) => expect((await r).ok()).toBeTruthy();

  const cart = (await (await request.get('/api/v1/cart', { headers })).json()) as CartView;
  for (const line of cart.lines) await ok(request.delete(`/api/v1/cart/items/${line.id}`, { headers }));
  const { addresses } = (await (await request.get('/api/v1/users/me/addresses', { headers })).json()) as { addresses: Address[] };
  for (const a of addresses) await ok(request.delete(`/api/v1/users/me/addresses/${a.id}`, { headers }));
  if (opts.address) {
    const address: AddressInput = { recipientName: 'Asha Patel', phone: '9876543210', line1: '12 MG Road', city: 'Surat', state: 'Gujarat', postalCode: '395003', isDefault: true };
    await ok(request.post('/api/v1/users/me/addresses', { headers, data: address }));
  }
}
