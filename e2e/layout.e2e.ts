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
