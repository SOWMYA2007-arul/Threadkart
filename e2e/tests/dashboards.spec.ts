import { ADMIN, SELLER, expect, login, test } from './fixtures.js';

// Every console page renders without browser errors (the fixture fails the test on any console error).
test('every admin page loads', async ({ page }) => {
  test.skip(!ADMIN.password, 'ADMIN_PASSWORD not set');
  await login(page, ADMIN);
  const pages: [string, RegExp][] = [
    ['/admin', /Platform overview/],
    ['/admin/sellers', /Sellers/],
    ['/admin/users', /Users/],
    ['/admin/catalogue', /Catalogue/],
    ['/admin/orders', /Orders/],
    ['/admin/demand', /Demand intelligence/],
    ['/admin/forecasting', /Forecasting/],
    ['/admin/audit', /Audit log/],
  ];
  for (const [path, heading] of pages) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
});

test('every seller page loads', async ({ page }) => {
  await login(page, SELLER);
  const pages: [string, RegExp][] = [
    ['/seller', /Ganga|Overview|Dashboard/],
    ['/seller/products', /Products/],
    ['/seller/inventory', /Inventory/],
    ['/seller/orders', /Orders/],
    ['/seller/analytics', /Sales analytics/],
    ['/seller/forecasts', /Demand forecasts/],
  ];
  for (const [path, heading] of pages) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
});
