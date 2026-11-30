import type { ProductListResponse } from '@threadkart/shared';
import { expect, test } from './fixtures.js';

/**
 * Guards against horizontal page overflow on phones. A wide layout viewport makes mobile browsers
 * zoom out and mis-target taps, and it has already happened once (hidden "why this matches" text
 * escaping the card carousel on the product page).
 */
test.describe('mobile layout @mobile', () => {
  test('key pages fit the phone width', async ({ page, request }) => {
    const res = await request.get('/api/v1/products?q=linen&pageSize=1');
    expect(res.ok()).toBeTruthy();
    const product = ((await res.json()) as ProductListResponse).items[0];
    expect(product, 'at least one linen listing in the seed').toBeTruthy();

    const paths = ['/', '/search?q=cotton', `/p/${product!.id}/${product!.slug}`, '/assistant', '/image-search', '/cart', '/login', '/register'];
    for (const path of paths) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const { scrollWidth, clientWidth } = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(scrollWidth, `${path} is wider than the screen`).toBeLessThanOrEqual(clientWidth);
    }
  });
});
