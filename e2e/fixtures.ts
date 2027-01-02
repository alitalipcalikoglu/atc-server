import {
	expect,
	test as base,
	type Browser,
	type BrowserContext,
	type Locator,
	type Page,
	type TestInfo
} from '@playwright/test';
import {
	deleteSessionRow,
	injectSession,
	noHorizontalOverflow,
	useSession,
	type InjectedSession,
	withDb
} from './auth';

/** The browser logs every 4xx response of an XHR (e.g. the upload 409 the UI handles) as a console error. */
const EXPECTED_4XX = /^Failed to load resource: the server responded with a status of 4\d\d/;

export const hydrated = (page: Page) =>
	page.locator('html[data-hydrated]').waitFor({ state: 'attached' });

/**
 * Navigations resolve only after the app has hydrated (the root layout sets `data-hydrated`), so a
 * `fill()` right after `goto()` never races the client takeover under load.
 */
function awaitHydration(page: Page): { leaving: () => boolean } {
	const goto = page.goto.bind(page);
	let leaving = false;
	page.goto = async (url, options) => {
		leaving = true;
		const response = await goto(url, options).finally(() => (leaving = false));
		await hydrated(page);
		return response;
	};
	const reload = page.reload.bind(page);
	page.reload = async (options) => {
		leaving = true;
		const response = await reload(options).finally(() => (leaving = false));
		await hydrated(page);
		return response;
	};
	return { leaving: () => leaving };
}

/**
 * A page of its own that waits as the page of a test does. One straight from the browser does not:
 * a click right after its `goto()` came before the app had taken the button over, and did nothing.
 */
export async function openPage(from: Browser | BrowserContext): Promise<Page> {
	const page = await from.newPage();
	awaitHydration(page);
	return page;
}

/** Every test fails on console errors (CSP violations included) and uncaught page errors. */
export const test = base.extend<{ page: Page; requestsFail: boolean }>({
	/** The test cuts requests off itself: what the browser and the framework log about it is fine. */
	requestsFail: [false, { option: true }],
	page: async ({ page, requestsFail }, use) => {
		const { leaving } = awaitHydration(page);
		const problems: string[] = [];
		page.on('pageerror', (e) => {
			// a part of the page (a chart, an editor) was still on its way when the test left it: WebKit
			// reports that to the page that goes. On a page that stays the same words are a fault
			const cutOff = /Importing a module script failed|Unable to preload CSS/;
			if (leaving() && cutOff.test(e.message)) return;
			problems.push(`pageerror: ${e.message}`);
		});
		// a part of the build that is not there is a fault on every page, the one being left included
		page.on('response', (r) => {
			if (r.status() >= 400 && r.url().includes('/_app/immutable/'))
				problems.push(`${r.status()}: ${r.url()}`);
		});
		page.on('console', (msg) => {
			if (msg.type() === 'error' && !EXPECTED_4XX.test(msg.text()))
				problems.push(`console.error: ${msg.text()}`);
		});
		await use(page);
		// (WebKit words a request that was cut "Load failed", and a part of the page that was still
		// on its way when the page was left "Importing a module script failed")
		const cut =
			/net::ERR_FAILED|TypeError: (?:Failed to fetch|Load failed|Importing a module script failed)/;
		expect(
			problems.filter((p) => !(requestsFail && cut.test(p))),
			'console errors and page errors'
		).toEqual([]);
	}
});

export { expect };

/** Waits until a window has finished its opening animation: places measured midway are off.
 *  Endless ones (a blinking cursor, a spinner) never finish and are not waited for. */
export async function whenStill(locator: Locator): Promise<void> {
	await locator.evaluate((el) =>
		Promise.all(
			el
				.getAnimations({ subtree: true })
				.filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
				.map((a) => a.finished)
		)
	);
}

/** On phones the navigation lives in an off-canvas sheet; open it when the trigger is visible. */
export async function openNav(page: Page): Promise<Locator> {
	// a link or a form may just have loaded a new document, which `goto()` knows nothing of
	await hydrated(page);
	const trigger = page.locator('[data-sidebar="trigger"]');
	// by width, not visibility: before the stylesheet applies the desktop trigger is visible too
	if ((page.viewportSize()?.width ?? 1280) < 768) {
		await trigger.click();
		const sheet = page.locator('[data-slot="sidebar"][data-mobile="true"]');
		await expect(sheet).toBeVisible();
		return sheet;
	}
	return page.locator('[data-slot="sidebar-container"]');
}

/** A signed-in page in its own context with a private session, so tests can change session state. */
export const ownTest = test.extend<{ own: { page: Page; session: InjectedSession } }>({
	own: async ({ browser, baseURL, browserName }, use, testInfo) => {
		const { viewport, userAgent, isMobile, hasTouch, deviceScaleFactor } = testInfo.project.use;
		const context = await browser.newContext({
			baseURL,
			viewport,
			userAgent,
			isMobile,
			hasTouch,
			deviceScaleFactor,
			// WebKit hands requests to the worker, where a test's `page.route` does not see them
			serviceWorkers: browserName === 'webkit' ? 'block' : 'allow',
			storageState: { cookies: [], origins: [] }
		});
		const session = injectSession();
		await useSession(context, session, baseURL!);
		const page = await openPage(context);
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

/**
 * Runs `act` and fails when `box` changed its height at any moment of it, however short: content
 * that goes away while the next one loads moves everything below it.
 */
export async function expectSteady(box: Locator, act: () => Promise<void>): Promise<void> {
	await whenStill(box);
	const seen = await box.evaluateHandle((el) => {
		const heights = new Set<number>();
		const observer = new ResizeObserver(() =>
			heights.add(Math.round(el.getBoundingClientRect().height))
		);
		observer.observe(el);
		return { heights, observer };
	});
	await act();
	await whenStill(box);
	const heights = await seen.evaluate(({ heights, observer }) => {
		observer.disconnect();
		return [...heights];
	});
	expect(heights, 'the height changed while new content came in').toHaveLength(1);
}

/** Opens a closed part of the new app window ("Süreç", "Gelişmiş ayarlar"); the settings tab has none. */
export async function openSection(scope: Page | Locator, name: string): Promise<void> {
	const toggle = scope.getByRole('button', { name, exact: true });
	if ((await toggle.count()) > 0 && (await toggle.getAttribute('aria-expanded')) === 'false')
		await toggle.click();
}

/** The start of an app from one file: "Başlatma" is "Kendiliğinden bulunsun" until a file is chosen. */
export async function startFromFile(scope: Page | Locator, file: string): Promise<void> {
	// the list opens outside a dialog, on the page itself
	const page = 'goto' in scope ? scope : scope.page();
	await openSection(scope, 'Süreç');
	await scope.getByRole('combobox', { name: 'Başlatma' }).click();
	await page.getByRole('option', { name: 'Bir dosya' }).click();
	await scope.getByLabel('Başlangıç dosyası').fill(file);
}

/**
 * A git address typed in: with a git account on the server the form starts on "Git hesabından"
 * (another test may have added one), so the plain repository is chosen first.
 */
export async function plainGit(dialog: Locator): Promise<void> {
	const plain = dialog.getByRole('radio', { name: 'Git deposu' });
	if ((await plain.count()) > 0) await plain.check();
}

/** Types a new password and its repetition. */
export async function fillTwice(scope: Page | Locator, label: string, text: string): Promise<void> {
	await scope.getByLabel(label, { exact: true }).fill(text);
	await scope.getByLabel(`${label} (tekrar)`).fill(text);
}

/** Closes the messages in the corner, as a user does when one lies over what is wanted next. */
export async function closeToasts(page: Page): Promise<void> {
	const toasts = page.locator('[data-sonner-toast]');
	await expect(async () => {
		for (const close of await toasts.locator('[data-close-button]').all())
			await close.click({ timeout: 1000 }).catch(() => undefined);
		await expect(toasts).toHaveCount(0, { timeout: 500 });
	}).toPass({ timeout: 10_000 });
}

/** The project a test runs in: objects carry its name, because both run against one server. */
export const project = (t: TestInfo): string => t.project.name;
export const isPhone = (t: TestInfo): boolean => project(t) === 'phone';

/** One app in the list of the Apps page. */
export const appRow = (page: Page, id: string) =>
	page.locator(`[data-testid="app-row"][data-id="${id}"]`);

/**
 * Takes away what each test of a file leaves in a list. Lists show 25 at a time: once the tests
 * before it had filled the page, a new record stood on the next one, where nobody looked.
 */
export function leavesNothing(table: 'app' | 'site'): void {
	const ids = (db: Parameters<Parameters<typeof withDb>[0]>[0]) =>
		(db.prepare(`select id from ${table}`).all() as { id: string }[]).map((r) => r.id);
	let before = new Set<string>();
	test.beforeEach(() => void (before = new Set(withDb(ids))));
	test.afterEach(() =>
		withDb((db) => {
			for (const id of ids(db))
				if (!before.has(id)) db.prepare(`delete from ${table} where id = ?`).run(id);
		})
	);
}

/** The page fits its width. */
export async function expectNoOverflow(page: Page): Promise<void> {
	const o = await noHorizontalOverflow(page);
	expect(o.scroll, 'no horizontal scroll').toBeLessThanOrEqual(o.client);
}

/** Picks an item of a row's "⋯" menu. */
export async function rowMenu(row: Locator, item: string): Promise<void> {
	// on a phone the notice of the last save lies over the button, and stays while the pointer is on it
	await closeToasts(row.page());
	await row.getByRole('button', { name: /için işlemler$/ }).click();
	await row.page().getByRole('menuitem', { name: item, exact: true }).click();
}
