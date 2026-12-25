import { noHorizontalOverflow, stackedHeaderActions, tabListOverflow } from './auth';
import { expect, test } from './fixtures';

test('settings account, security and sessions fit the screen', async ({ page }) => {
	for (const tab of ['account', 'security']) {
		await page.goto(`/settings?tab=${tab}`);
		await expect(page.locator('h1')).toHaveCount(1);
		const o = await noHorizontalOverflow(page);
		expect(o.scroll, tab).toBeLessThanOrEqual(o.client);
		expect(await stackedHeaderActions(page), tab).toEqual([]);
	}
});

test('server overview and disks fit the screen in both themes', async ({ page }) => {
	for (const theme of ['light', 'dark']) {
		await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
		for (const q of ['', '?tab=disks', '?range=30d']) {
			await page.goto(`/server${q}`);
			await expect(page.locator('h1')).toHaveCount(1);
			// the four resource charts; the ATC Server card adds its own two once it has a history
			if (!q.includes('disks')) await expect(page.getByTestId('metric-chart').nth(3)).toBeVisible();
			const o = await noHorizontalOverflow(page);
			expect(o.scroll, q).toBeLessThanOrEqual(o.client);
		}
	}
});

test('services tabs and detail fit the screen in both themes', async ({ page }) => {
	for (const theme of ['light', 'dark']) {
		await page.emulateMedia({ colorScheme: theme as 'light' | 'dark' });
		for (const path of [
			'/server?tab=services',
			'/server?tab=services&view=processes',
			'/server?tab=journal',
			'/server?tab=services&view=updates',
			'/server/services/caddy.service'
		]) {
			await page.goto(path);
			await expect(page.locator('h1')).toHaveCount(1);
			const o = await noHorizontalOverflow(page);
			expect(o.scroll, path).toBeLessThanOrEqual(o.client);
		}
	}
});

test('the page keeps its vertical scrollbar gutter and tab bars never scroll', async ({ page }) => {
	for (const path of ['/settings?tab=account', '/server', '/server?tab=services']) {
		await page.goto(path);
		expect(await tabListOverflow(page), path).toEqual({ fits: true, scrollbar: false });
	}
	const overflowY = await page.evaluate(() => getComputedStyle(document.documentElement).overflowY);
	expect(overflowY).toBe('scroll');
});

test('the terminal page fits the viewport with the full-width content column', async ({ page }) => {
	// The content column is a flex child without a width cap; xterm's fitted canvas once pushed it 1 px wide.
	await page.goto('/terminal');
	// a session another test opened may still be there (sessions outlive the page): one badge each
	await expect(page.getByText('Bağlı', { exact: true }).first()).toBeVisible();
	const o = await noHorizontalOverflow(page);
	expect(o.scroll).toBeLessThanOrEqual(o.client);
});

test('a dialog ignores a single click outside, closes on a double click and on Escape', async ({
	page
}) => {
	await page.goto('/server?tab=services&view=processes');
	const open = async () => {
		await page.getByTestId('process-command-cell').first().click();
		await expect(page.getByRole('dialog')).toBeVisible();
	};
	await open();
	// a stray click beside the dialog (top-left corner is always overlay) keeps it open
	await page.mouse.click(4, 4);
	await page.waitForTimeout(500);
	await expect(page.getByRole('dialog')).toBeVisible();
	await page.mouse.dblclick(4, 4);
	await expect(page.getByRole('dialog')).toHaveCount(0);

	await open();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog')).toHaveCount(0);

	// confirms behave the same: the terminate confirm of a process row
	await page.getByRole('button', { name: '3012 için işlemler' }).click();
	await page.getByRole('menuitem', { name: 'Sonlandır…', exact: true }).click();
	await expect(page.getByRole('alertdialog')).toBeVisible();
	await page.mouse.click(4, 4);
	await page.waitForTimeout(500);
	await expect(page.getByRole('alertdialog')).toBeVisible();
	await page.mouse.dblclick(4, 4);
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await expect(page.getByTestId('process-row')).toHaveCount(8);
});

// WebKit hands the requests of a page with a service worker to the worker, where `page.route` does
// not see them: the data was not held and the bar was gone before it was looked at
test.describe('without the service worker', () => {
	test.use({ serviceWorkers: 'block' });

	test('the global loader shows while a page loads and is idle once the data is complete', async ({
		page
	}) => {
		await page.goto('/server?tab=services');
		const loader = page.getByTestId('global-loader');
		await expect(loader).toHaveAttribute('data-state', 'idle');
		// hold the next tab's data so the bar is observable, then let it through
		await page.route('**/server/__data.json**', async (route) => {
			await new Promise((r) => setTimeout(r, 900));
			await route.continue();
		});
		await page.getByRole('tab', { name: 'Süreçler' }).click();
		await expect(loader).toHaveAttribute('data-state', 'loading');
		await expect(loader.getByRole('progressbar', { name: 'Yükleniyor' })).toBeVisible();
		await expect(page).toHaveURL(/view=processes/);
		await expect(loader).toHaveAttribute('data-state', 'idle');
		await expect(page.getByTestId('process-row')).toHaveCount(8);
		await page.unroute('**/server/__data.json**');
	});
});

test('logo and name lead home; text of controls cannot be selected', async ({ page }, t) => {
	await page.goto('/docker');
	const brand = page.getByTestId('brand').filter({ visible: true });
	await brand.click();
	await expect(page).toHaveURL(/\/$/);
	const selectable = (selector: string) =>
		page
			.locator(selector)
			.filter({ visible: true })
			.first()
			.evaluate((el) => getComputedStyle(el).userSelect);
	await page.goto('/backups?tab=plan');
	for (const s of ['[data-testid="brand"]', '[role="tab"], [data-slot="tabs-trigger"]', 'label'])
		expect(await selectable(s), s).toBe('none');
	expect(await selectable('main button')).toBe('none');
	// what is read stays selectable
	expect(await selectable('h1')).not.toBe('none');
	if (t.project.name === 'phone') await page.locator('[data-sidebar="trigger"]').first().click();
	expect(await selectable('[data-sidebar="sidebar"]')).toBe('none');
	await page.goto('/server');
	expect(await selectable('[data-slot="badge"]')).toBe('none');
});

// review (whole-project analysis): the keyboard had to walk the whole menu on every page, and the
// tabs were lower than every other control
test('the first Tab stop skips to the page, and tabs are as tall as the other controls', async ({
	page
}) => {
	await page.goto('/server');
	const skip = page.getByTestId('skip-link');
	await expect(skip).not.toBeInViewport();
	await page.keyboard.press('Tab');
	await expect(skip).toBeFocused();
	await expect(skip).toBeInViewport();
	await expect(skip).toHaveText('İçeriğe geç');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/#content$/);
	const tab = await page.getByRole('tab').first().boundingBox();
	expect(tab?.height ?? 0).toBeGreaterThanOrEqual(36);
});
