import { noHorizontalOverflow } from './auth';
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
