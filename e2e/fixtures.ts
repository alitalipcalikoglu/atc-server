import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { deleteSessionRow, injectSession, useSession, type InjectedSession } from './auth';

/** The browser logs every 4xx response of an XHR (e.g. the upload 409 the UI handles) as a console error. */
const EXPECTED_4XX = /^Failed to load resource: the server responded with a status of 4\d\d/;

/** Every test fails on console errors (CSP violations included) and uncaught page errors. */
export const test = base.extend<{ page: Page }>({
	page: async ({ page }, use) => {
		const problems: string[] = [];
		page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
		page.on('console', (msg) => {
			if (msg.type() === 'error' && !EXPECTED_4XX.test(msg.text()))
				problems.push(`console.error: ${msg.text()}`);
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

/** A signed-in page in its own context with a private session, so tests can change session state. */
export const ownTest = test.extend<{ own: { page: Page; session: InjectedSession } }>({
	own: async ({ browser, baseURL }, use, testInfo) => {
		const { viewport, userAgent, isMobile, hasTouch, deviceScaleFactor } = testInfo.project.use;
		const context = await browser.newContext({
			baseURL,
			viewport,
			userAgent,
			isMobile,
			hasTouch,
			deviceScaleFactor,
			storageState: { cookies: [], origins: [] }
		});
		const session = injectSession();
		await useSession(context, session, baseURL!);
		const page = await context.newPage();
		const problems: string[] = [];
		page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
		page.on('console', (msg) => {
			if (msg.type() === 'error' && !EXPECTED_4XX.test(msg.text()))
				problems.push(`console.error: ${msg.text()}`);
		});
		await use({ page, session });
		await context.close();
		deleteSessionRow(session.id);
		expect(problems, 'console errors and page errors').toEqual([]);
	}
});
