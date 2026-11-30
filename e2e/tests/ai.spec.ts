import path from 'node:path';
import { expect, test } from './fixtures.js';

const AI_HEALTH = process.env.E2E_AI_URL ?? 'http://127.0.0.1:8000/health';

test.describe('AI features @ai', () => {
  test.beforeAll(async ({ request }) => {
    const ok = await request.get(AI_HEALTH).then((r) => r.ok()).catch(() => false);
    test.skip(!ok, `AI service not reachable at ${AI_HEALTH}`);
  });

  test('the fabric assistant answers with real catalogue products', async ({ page }) => {
    await page.goto('/assistant');
    const box = page.getByLabel('Ask ThreadKart a question').first();
    await box.fill('cotton fabric for a summer kurta under ₹500');
    await page.getByRole('button', { name: 'Send' }).click();
    const card = page.locator('main a[href^="/p/"]').first();
    await expect(card).toBeVisible({ timeout: 20_000 });
  });

  test('photo search returns similar fabrics', async ({ page }) => {
    await page.goto('/image-search');
    await page.getByLabel('Choose a photo').setInputFiles(path.join(import.meta.dirname, '../fixtures/indigo-cotton.jpg'));
    await expect(page.locator('main a[href^="/p/"]').first()).toBeVisible({ timeout: 30_000 });
  });

  test('the assistant handles order questions: signed out, it asks you to sign in', async ({ page }) => {
    await page.goto('/assistant');
    const box = page.getByLabel('Ask ThreadKart a question').first();
    await box.fill('When will my order arrive?');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText(/Sign in and I’ll look up your orders/)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('link', { name: 'Sign in' }).last()).toHaveAttribute('href', '/login?next=/assistant');
  });

  test('a photo of a kurti finds kurtis, not just fabric', async ({ page }) => {
    await page.goto('/image-search');
    await page.getByLabel('Choose a photo').setInputFiles(path.join(import.meta.dirname, '../../database/seeds/images/striped-a-line-cotton-kurti-indigo.jpg'));
    const first = page.locator('main a[href^="/p/"]').first();
    await expect(first).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('main a[href^="/p/"]').filter({ hasText: /Kurti|Kurta/ }).first()).toBeVisible();
  });

  test('product pages suggest what pairs well and what looks alike', async ({ page, request }) => {
    const list = await (await request.get('/api/v1/products?q=cotton&pageSize=5')).json();
    const p = list.items[0];
    await page.goto(`/p/${p.id}/${p.slug}`);
    await expect(page.getByRole('heading', { name: /Pairs well with|More like this/ }).first()).toBeVisible({ timeout: 20_000 });
  });
});
