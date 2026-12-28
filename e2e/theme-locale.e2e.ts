import { expect, openNav, test } from './fixtures';

test('the panel is dark until the light theme is picked, which persists', async ({ page }) => {
	await page.goto('/settings');
	const html = page.locator('html');
	await expect(html).toHaveClass(/dark/);
	// the browser and the phone draw their own scroll indicators and controls for this theme
	const scheme = () => html.evaluate((el) => getComputedStyle(el).colorScheme);
	expect(await scheme()).toBe('dark');
	await page.getByRole('main').getByRole('button', { name: 'Açık temaya geç' }).click();
	await expect(html).not.toHaveClass(/dark/);
	await page.reload();
	await expect(html).not.toHaveClass(/dark/);
	expect(await scheme()).toBe('light');
	await page.getByRole('main').getByRole('button', { name: 'Koyu temaya geç' }).click();
	await expect(html).toHaveClass(/dark/);
	await page.reload();
	await expect(html).toHaveClass(/dark/);
});

test('theme toggle works from the sidebar footer', { tag: '@phone' }, async ({ page }) => {
	await page.goto('/');
	const nav = await openNav(page);
	await nav.getByRole('button', { name: 'Açık temaya geç' }).click();
	await expect(page.locator('html')).not.toHaveClass(/dark/);
	await page.goto('/');
	await expect(page.locator('html')).not.toHaveClass(/dark/);
});

test(
	'locale switch moves to /en and translates the navigation',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.goto('/');
		let nav = await openNav(page);
		await expect(nav.getByRole('link', { name: 'Ayarlar' })).toBeVisible();
		await nav.getByRole('link', { name: 'en', exact: true }).click();
		await expect(page).toHaveURL(/\/en\/?$/);
		await expect(page.locator('html')).toHaveAttribute('lang', 'en');
		nav = await openNav(page);
		await expect(nav.getByRole('link', { name: 'Settings' })).toBeVisible();
		await expect(nav.getByRole('link', { name: 'Settings' })).toHaveAttribute(
			'href',
			'/en/settings'
		);
		await expect(page).toHaveTitle(/^Dashboard · /);
		// the home stat tile (the navigation has an Uptime item too)
		await expect(page.locator('main').getByText('Uptime', { exact: true })).toBeVisible();
	}
);
