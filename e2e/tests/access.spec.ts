import { expect, login, shopper, test } from './fixtures.js';

test.describe('access control', () => {
  test('signed-out visitors are sent to sign in, then back to where they were going @mobile', async ({ page }) => {
    await page.goto('/seller/products');
    await expect(page).toHaveURL(/\/login\?next=%2Fseller%2Fproducts/);
    await page.goto('/account/orders');
    await expect(page).toHaveURL(/\/login\?next=%2Faccount%2Forders/);
  });

  test('a shopper cannot open the admin or seller consoles', async ({ page }) => {
    await login(page, shopper());
    for (const path of ['/admin', '/admin/demand', '/seller', '/seller/forecasts']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: 'You don’t have access here' })).toBeVisible();
    }
  });

  test('the API enforces roles itself, not just the pages', async ({ request }) => {
    const { email, password } = shopper();
    const anon = await request.get('/api/v1/admin/demand/overview');
    expect(anon.status()).toBe(401);
    const res = await request.post('/api/v1/auth/login', { data: { email, password } });
    const { accessToken } = (await res.json()) as { accessToken: string };
    const headers = { Authorization: `Bearer ${accessToken}` };
    for (const path of ['/api/v1/admin/demand/overview', '/api/v1/admin/forecasts', '/api/v1/seller/forecasts', '/api/v1/admin/audit-logs']) {
      expect((await request.get(path, { headers })).status(), path).toBe(403);
    }
    const tampered = accessToken.slice(0, -4) + (accessToken.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect((await request.get('/api/v1/users/me', { headers: { Authorization: `Bearer ${tampered}` } })).status()).toBe(401);
  });
});
