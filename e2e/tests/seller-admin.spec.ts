import path from 'node:path';
import { ADMIN, SELLER, dismissToasts, expect, login, test } from './fixtures.js';

const name = `E2E Indigo Dot Cotton ${Date.now().toString(36)}`;

test.describe.serial('seller listing → admin review → public catalogue', () => {
  test('a seller creates a listing with a photo and submits it for review', async ({ page }) => {
    await login(page, SELLER);
    await page.goto('/seller/products/new');
    await page.getByLabel('Listing name').fill(name);
    const category = page.getByLabel('Category');
    await category.selectOption({ index: 1 });
    await page.getByLabel('Main material').selectOption('COTTON');
    await page.getByLabel('Description').fill('Soft indigo cotton with small ivory dots, hand-dyed. Breathable for summer kurtas and shirts.');
    await page.getByLabel('Fibre 1', { exact: true }).fill('Cotton');
    await page.getByLabel('Fibre 1 percentage').fill('100');
    await page.getByLabel('Colour name').fill('Indigo');
    await page.getByLabel(/^Price \//).fill('420');
    await page.getByLabel(/^Opening stock/).fill('150');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(/\/seller\/products\/[0-9a-f-]{36}(#photos)?$/);

    // Submitting needs a photo: the button stays disabled until one is uploaded.
    const submit = page.getByRole('button', { name: 'Submit for review' });
    await expect(submit).toBeDisabled();
    await page.locator('input[type="file"]').setInputFiles(path.join(import.meta.dirname, '../fixtures/indigo-cotton.jpg'));
    await expect(page.getByRole('button', { name: 'Delete photo' })).toBeVisible();
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page.getByText(/In review|Pending review/i).first()).toBeVisible();
    await dismissToasts(page);
  });

  test('an admin approves it and it appears in search', async ({ page }) => {
    test.skip(!ADMIN.password, 'ADMIN_PASSWORD not set');
    await login(page, ADMIN);
    await page.goto('/admin/catalogue');
    await page.getByRole('link', { name: new RegExp(name) }).click();
    await page.getByRole('button', { name: 'Approve & publish' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approve & publish' }).click();
    await expect(page.getByText('Live', { exact: true })).toBeVisible();

    await page.goto(`/search?q=${encodeURIComponent('indigo dot cotton')}`);
    await expect(page.getByRole('link', { name }).first()).toBeVisible();
  });
});
