import { expect, test as base, type Locator, type Page } from '@playwright/test';

/** Every test fails on console errors (CSP violations included) and uncaught page errors. */
export const test = base.extend<{ page: Page }>({
	page: async ({ page }, use) => {
		const problems: string[] = [];
		page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
		page.on('console', (msg) => {
			if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
		});
		await use(page);
		expect(problems, 'console errors and page errors').toEqual([]);
	}
});

export { expect };

/** On phones the navigation lives in an off-canvas sheet; open it when the trigger is visible. */
export async function openNav(page: Page): Promise<Locator> {
	const trigger = page.locator('[data-sidebar="trigger"]');
	if (await trigger.isVisible()) {
		await trigger.click();
		const sheet = page.locator('[data-slot="sidebar"][data-mobile="true"]');
		await expect(sheet).toBeVisible();
		return sheet;
	}
	return page.locator('[data-slot="sidebar-container"]');
}
