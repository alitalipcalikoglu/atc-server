import { noHorizontalOverflow, tabListOverflow } from './auth';
import { expect, test } from './fixtures';

test('settings account, security and sessions fit the screen', async ({ page }) => {
	for (const tab of ['account', 'security', 'sessions']) {
		await page.goto(`/settings?tab=${tab}`);
		await expect(page.locator('h1')).toHaveCount(1);
		const o = await noHorizontalOverflow(page);
		expect(o.scroll, tab).toBeLessThanOrEqual(o.client);
	}
});

test('server overview and disks fit the screen in both themes', async ({ page }) => {
	for (const theme of ['light', 'dark']) {
		await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
		for (const q of ['', '?tab=disks', '?range=30d']) {
			await page.goto(`/server${q}`);
			await expect(page.locator('h1')).toHaveCount(1);
			if (!q.includes('disks')) await expect(page.getByTestId('metric-chart')).toHaveCount(4);
			const o = await noHorizontalOverflow(page);
			expect(o.scroll, q).toBeLessThanOrEqual(o.client);
		}
	}
});

test('services tabs and detail fit the screen in both themes', async ({ page }) => {
	for (const theme of ['light', 'dark']) {
		await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
		for (const path of [
			'/services',
			'/services?tab=processes',
			'/services?tab=journal',
			'/services?tab=updates',
			'/services/caddy.service'
		]) {
			await page.goto(path);
			await expect(page.locator('h1')).toHaveCount(1);
			const o = await noHorizontalOverflow(page);
			expect(o.scroll, path).toBeLessThanOrEqual(o.client);
		}
	}
});

test('the page keeps its vertical scrollbar gutter and tab bars never scroll', async ({ page }) => {
	for (const path of ['/settings?tab=account', '/server', '/services']) {
		await page.goto(path);
		expect(await tabListOverflow(page), path).toEqual({ fits: true, scrollbar: false });
	}
	const overflowY = await page.evaluate(() => getComputedStyle(document.documentElement).overflowY);
	expect(overflowY).toBe('scroll');
});

test('the terminal page fits the viewport with the full-width content column', async ({ page }) => {
	// The content column is a flex child without a width cap; xterm's fitted canvas once pushed it 1 px wide.
	await page.goto('/terminal');
	await expect(page.getByText('Bağlı', { exact: true })).toBeVisible();
	const o = await noHorizontalOverflow(page);
	expect(o.scroll).toBeLessThanOrEqual(o.client);
});
