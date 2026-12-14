import { expect, test } from './fixtures';

test('settings tabs switch through the URL', async ({ page }) => {
	await page.goto('/settings');
	await expect(page.locator('h1')).toHaveCount(1);
	await expect(page.locator('h1')).toHaveText('Ayarlar');
	await expect(page.getByRole('tab', { name: 'Genel' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('tabpanel')).toContainText('Uygulama adı');

	await page.getByRole('tab', { name: 'Görünüm' }).click();
	await expect(page).toHaveURL(/\/settings\?tab=appearance$/);
	await expect(page.getByRole('tab', { name: 'Görünüm' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('tabpanel')).toContainText('Açık veya koyu renk düzeni.');
	await expect(page).toHaveTitle(/^Ayarlar · Görünüm · .+$/);

	await page.goto('/settings?tab=general');
	await expect(page.getByRole('tab', { name: 'Genel' })).toHaveAttribute('aria-selected', 'true');
	await page.goto('/settings?tab=bogus');
	await expect(page.getByRole('tab', { name: 'Genel' })).toHaveAttribute('aria-selected', 'true');
});

test('saving the app name updates the brand and keeps the tab', async ({ page }, testInfo) => {
	const name = `Atc ${testInfo.project.name}`;
	await page.goto('/settings?tab=general');
	const input = page.getByLabel('Uygulama adı');
	await input.fill(name);
	await page.getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.getByRole('status')).toContainText('Uygulama adı kaydedildi.');
	await expect(page.locator('[data-testid="brand"]:visible')).toHaveText(name);
	await expect(page).toHaveURL(/tab=general/);
	await page.reload();
	await expect(input).toHaveValue(name);
	await expect(page).toHaveTitle(new RegExp(`· ${name}$`));

	// Restore the default so other tests see the stock brand.
	await input.fill('ATC Server');
	await page.getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.locator('[data-testid="brand"]:visible')).toHaveText('ATC Server');
});

test('an invalid app name keeps the typed value and shows the field error', async ({ page }) => {
	await page.goto('/settings?tab=general');
	const input = page.getByLabel('Uygulama adı');
	await input.fill('x'.repeat(41));
	await page.getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.getByText('En fazla 40 karakter olabilir.')).toBeVisible();
	await expect(input).toHaveValue('x'.repeat(41));
	await expect(input).toHaveAttribute('aria-invalid', 'true');
});
