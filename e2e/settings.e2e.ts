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

test('the date and time preference changes how every page shows dates', async ({ page }, t) => {
	test.skip(t.project.name === 'phone', 'the preference is shared by both projects');
	const save = async (zone: string, style: RegExp, clock: RegExp) => {
		await page.goto('/settings?tab=appearance');
		await page.getByRole('combobox', { name: 'Zaman dilimi' }).click();
		await page.getByRole('textbox', { name: 'Zaman dilimi ara…' }).fill(zone);
		await page.getByRole('option', { name: zone, exact: true }).click();
		await page.getByRole('combobox', { name: 'Tarih biçimi' }).click();
		await page.getByRole('option', { name: style }).click();
		await page.getByRole('combobox', { name: 'Saat biçimi' }).click();
		await page.getByRole('option', { name: clock }).click();
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText('Tarih ve saat biçimi kaydedildi.')).toBeVisible();
	};
	try {
		await save('Europe/Istanbul', /Gün\.ay\.yıl/, /12 saat/);
		// the sessions list is rendered on the server with the saved preference
		await page.goto('/settings?tab=sessions');
		await expect(page.getByRole('tabpanel')).toContainText(
			/\d{2}\.\d{2}\.\d{4} \d{1,2}:\d{2} [AP]M GMT\+3/
		);
	} finally {
		await save('UTC', /Yıl-ay-gün/, /24 saat/);
	}
	await page.goto('/settings?tab=sessions');
	await expect(page.getByRole('tabpanel')).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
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
