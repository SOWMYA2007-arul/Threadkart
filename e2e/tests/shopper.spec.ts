import { initialVariant, type ProductCard, type ProductDetail, type ProductListResponse } from '@threadkart/shared';
import { dismissToasts, expect, login, resetShopper, shopper, test } from './fixtures.js';

/** A per-metre listing with a real minimum order (20-50 m wholesale listings in the seed) and enough stock. */
async function pickProduct(request: import('@playwright/test').APIRequestContext): Promise<ProductCard> {
  const res = await request.get('/api/v1/products?q=cotton&pageSize=48');
  expect(res.ok()).toBeTruthy();
  const pick = ((await res.json()) as ProductListResponse).items.find((p) => p.priceUnit === 'METRE' && p.moqMin >= 2 && p.available >= 3 * p.moqMin);
  expect(pick, 'a cotton listing sold per metre with a minimum order above 1 m').toBeTruthy();
  return pick!;
}

test.describe('shopper journey', () => {
  test('search → product → MOQ enforced → cart → checkout → test payment → confirmed order', async ({ page, request }) => {
    const product = await pickProduct(request);
    await resetShopper(request, shopper(), { address: false });
    await login(page, shopper());

    // Search from the header, open the listing from the results.
    const search = page.getByRole('textbox', { name: 'Search products' }).filter({ visible: true });
    await search.fill('cotton');
    await search.press('Enter');
    await expect(page).toHaveURL(/\/search\?q=cotton/);
    await page.locator(`main a[href="/p/${product.id}/${product.slug}"]`).first().click();
    await expect(page.getByRole('heading', { level: 1, name: product.name })).toBeVisible();

    // Quantity below the minimum order is corrected to the minimum.
    const qty = page.getByRole('spinbutton', { name: 'Quantity' }).or(page.getByLabel('Quantity', { exact: true })).first();
    await qty.fill('0.5');
    await qty.blur();
    // the page opens on the first variant in stock; its minimum order is what the quantity snaps to
    const detail = (await (await request.get(`/api/v1/products/${product.id}`)).json()).product as ProductDetail;
    await expect(qty).toHaveValue(String(initialVariant(detail.variants, null)!.moq));

    await page.getByRole('button', { name: 'Add to cart' }).click();
    await expect(page.getByRole('link', { name: /^Cart, 1 item/ })).toBeVisible();
    await dismissToasts(page);
    await page.getByRole('link', { name: /^Cart, 1 item/ }).click();

    // In the cart the quantity can't go below the minimum order either.
    await expect(page.getByText(product.name).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Decrease quantity' })).toBeDisabled();
    await page.getByRole('button', { name: 'Checkout' }).click();

    // First order: add a delivery address.
    await expect(page.getByRole('heading', { level: 1, name: 'Checkout' })).toBeVisible();
    await page.getByLabel('Full name').fill('Asha Patel');
    await page.getByLabel('Mobile number').fill('9876543210');
    await page.getByLabel('House / building, street').fill('12 MG Road');
    await page.getByLabel('City').fill('Surat');
    await page.getByLabel('PIN code').fill('395003');
    await page.getByLabel('State').selectOption('Gujarat');
    await page.getByRole('button', { name: 'Save address' }).click();

    // Pay with the clearly labelled test gateway.
    await page.getByRole('button', { name: /^Place order & pay/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Test payment' });
    await expect(dialog.getByText('No real money moves')).toBeVisible();
    await dialog.getByRole('button', { name: /^Pay ₹/ }).click();

    await expect(page).toHaveURL(/\/account\/orders\/[0-9a-f-]+\?placed=1/);
    await expect(page.getByText(/Order TK-[\w-]+ confirmed/)).toBeVisible();
    await expect(page.getByText(product.name).first()).toBeVisible();
    await expect(page.getByRole('link', { name: /^Cart$/ })).toBeVisible(); // cart emptied
  });

  test('a failed payment keeps the order unpaid and says so', async ({ page, request }) => {
    const product = await pickProduct(request);
    await resetShopper(request, shopper(), { address: true });
    await login(page, shopper(), `/p/${product.id}/${product.slug}`);
    await page.getByRole('button', { name: 'Add to cart' }).click();
    await expect(page.getByRole('link', { name: /^Cart, 1 item/ })).toBeVisible();
    await page.goto('/checkout');
    await page.getByRole('button', { name: /^Place order & pay/ }).click(); // the saved address is pre-selected
    await page.getByRole('dialog', { name: 'Test payment' }).getByRole('button', { name: 'Simulate a failed payment' }).click();
    await expect(page.getByText(/Payment failed/).first()).toBeVisible();
    await expect(page).toHaveURL(/\/account\/orders\/[0-9a-f-]+$/);
  });
});

test('on a phone: search, open a listing, and adding to cart asks to sign in @mobile', async ({ page }) => {
  await page.goto('/');
  const search = page.getByRole('textbox', { name: 'Search products' }).filter({ visible: true });
  await search.fill('linen');
  await search.press('Enter');
  await page.locator('main a[href^="/p/"]').first().click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Add to cart' }).click();
  await expect(page).toHaveURL(/\/login\?next=%2Fp%2F/);
});

test('ready-made garments: pick a size before adding to cart, and the cart shows it', async ({ page, request }) => {
  await resetShopper(request, shopper(), { address: false });
  // A kurti with at least one size in stock (sold-out sizes are shown but disabled for buying).
  const list = (await (await request.get('/api/v1/products?category=kurtis&pageSize=24')).json()) as ProductListResponse;
  let target: { id: string; slug: string; size: string } | undefined;
  for (const p of list.items) {
    const detail = (await (await request.get(`/api/v1/products/${p.id}`)).json()).product as ProductDetail;
    const first = detail.variants[0]!;
    const v = detail.variants.find((x) => x.colourName === first.colourName && x.sizeLabel && x.available > 0);
    if (v) {
      target = { id: p.id, slug: p.slug, size: v.sizeLabel! };
      break;
    }
  }
  expect(target, 'a kurti with a size in stock').toBeTruthy();

  await login(page, shopper(), `/p/${target!.id}/${target!.slug}`);
  const add = page.getByRole('button', { name: 'Choose a size' });
  await expect(add).toBeDisabled();
  await page.getByRole('button', { name: `Size ${target!.size}`, exact: true }).click();
  await page.getByRole('button', { name: 'Add to cart' }).click();
  await dismissToasts(page);
  await page.goto('/cart');
  await expect(page.getByText(new RegExp(`Size ${target!.size}\\b`)).first()).toBeVisible();
});
