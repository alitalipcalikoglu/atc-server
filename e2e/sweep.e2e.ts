import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { layoutFaults, noHorizontalOverflow, stackedHeaderActions } from './auth';
import { expect, test } from './fixtures';
import {
	createSamples,
	outsidePage,
	PAGES,
	removeSamples,
	settled,
	tabsOf,
	type Samples
} from './pages';

// Every page and tab: accessibility (axe-core against WCAG 2.2 AA; serious and critical violations
// fail, the rest is printed), no sideways scrolling at the widths in use, and an English panel
// without Turkish left in it. It runs after the suites that fill the lists.

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const FAILING = new Set(['serious', 'critical']);
const project = (t: TestInfo) => t.project.name;
const isPhone = (t: TestInfo) => project(t) === 'phone';
/** Colours are the same at any width: the phone scans the default theme only. */
const themes = (t: TestInfo) => (isPhone(t) ? (['dark'] as const) : (['light', 'dark'] as const));
/** Between the phone and the wide desktop the sidebar and the tables compete for the room. */
const widths = (t: TestInfo) => (isPhone(t) ? [390] : [1440, 1280, 1024, 800]);

let samples: Samples;
test.beforeAll(async ({ browser }, t) => {
	const { context, page } = await outsidePage(browser);
	samples = await createSamples(page, project(t));
	await context.close();
});
test.afterAll(async ({ browser }) => {
	const { context, page } = await outsidePage(browser);
	await removeSamples(page, samples);
	await context.close();
});

async function withTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
	const url = test.info().project.use.baseURL!;
	await page.context().addCookies([{ name: 'theme', value: theme, url }]);
}

/**
 * The windows a view opens (every button whose label ends in "…"), each measured like a page:
 * most forms of the panel are in a window, and no sweep looked into one (audit 2026-12-23).
 */
async function windowFaults(page: Page, url: string, touch: boolean): Promise<string[]> {
	const found: string[] = [];
	const openers = await page
		.getByRole('main')
		.getByRole('button')
		.evaluateAll((els) =>
			els
				.map((el, i) => ({
					i,
					name: (el.getAttribute('aria-label') ?? el.textContent ?? '').trim()
				}))
				.filter((b) => b.name.endsWith('…') && !(els[b.i] as HTMLButtonElement).disabled)
				.map((b) => b.name)
		);
	for (const name of [...new Set(openers)]) {
		const button = page.getByRole('main').getByRole('button', { name, exact: true }).first();
		if (!(await button.isVisible())) continue;
		await button.click();
		const win = page.locator('[role=dialog], [role=alertdialog]').last();
		try {
			await win.waitFor({ state: 'visible', timeout: 3000 });
		} catch {
			// a menu or a navigation, not a window
			if (page.url().replace(/^https?:\/\/[^/]+/, '') !== url) await page.goto(url);
			else await page.keyboard.press('Escape');
			continue;
		}
		await settled(page);
		const where = `${url} › ${name}`;
		found.push(...(await violations(page, where)));
		for (const f of await layoutFaults(page, touch, '[role=dialog], [role=alertdialog]'))
			found.push(`${where}: ${f}`);
		const wide = await win.evaluate((el) => el.scrollWidth - el.clientWidth);
		if (wide > 1) found.push(`${where}: the window scrolls sideways by ${wide} px`);
		await page.keyboard.press('Escape');
		await win.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => page.goto(url));
	}
	return found;
}

async function violations(page: Page, where: string): Promise<string[]> {
	const look = () => new AxeBuilder({ page }).withTags(TAGS).analyze();
	let result = await look();
	// A button that is enabled while axe looks is measured half way through its colours: what is
	// found counts when it is still there once nothing moves any more.
	if (result.violations.some((v) => FAILING.has(v.impact ?? ''))) {
		await settled(page);
		result = await look();
	}
	return result.violations.flatMap((v) => {
		const targets = v.nodes
			.slice(0, 4)
			// a generated id says nothing: the start of the element says which one it is
			.map(
				(n) =>
					`${n.target.join(' ')} ${n.html.replace(/\s+/g, ' ').slice(0, 90)} ${n.failureSummary?.replace(/\s+/g, ' ').slice(0, 200) ?? ''}`
			)
			.join(' | ');
		const line = `${where}: ${v.id} (${v.impact}) ${v.help} → ${targets}`;
		if (FAILING.has(v.impact ?? '')) return [line];
		console.log(`a11y minor ${line}`);
		return [];
	});
}

test('every page of the panel is in the sweep', () => {
	const root = 'src/routes/(app)';
	const routes = readdirSync(root, { recursive: true, encoding: 'utf8' })
		.filter((f) => f.endsWith('+page.svelte'))
		.map((f) => (dirname(f) === '.' ? '/' : `/${dirname(f)}`));
	expect(Object.keys(PAGES).sort()).toEqual(routes.sort());
});

for (const [route, address] of Object.entries(PAGES)) {
	test(`${route} is accessible and fits the screen on every tab`, async ({ page }, t) => {
		test.setTimeout(120_000);
		const found: string[] = [];
		const urls = await tabsOf(page, address(samples));
		// the tools are windows over the home page
		if (route === '/') urls.push('/?open=files', '/?open=terminal');
		for (const theme of themes(t)) {
			await withTheme(page, theme);
			for (const url of urls) {
				expect((await page.goto(url))?.status(), url).toBeLessThan(400);
				await expect(page.locator('h1')).toHaveCount(1);
				await settled(page);
				found.push(...(await violations(page, `[${theme}] ${url}`)));
				if (theme !== 'dark') continue;
				for (const f of await layoutFaults(page, isPhone(t))) found.push(`${url}: ${f}`);
				// a tool's window is over the page: it is what is measured, nothing under it can be opened
				if (url.includes('open='))
					for (const f of await layoutFaults(page, isPhone(t), '[role=dialog]'))
						found.push(`${url} (window): ${f}`);
				else found.push(...(await windowFaults(page, url, isPhone(t))));
				const before = page.viewportSize()!;
				for (const width of widths(t)) {
					await page.setViewportSize({ width, height: before.height });
					const o = await noHorizontalOverflow(page);
					if (o.scroll > o.client) found.push(`${url} at ${width}px scrolls to ${o.scroll}px`);
					for (const card of await stackedHeaderActions(page))
						found.push(`${url} at ${width}px: the buttons of "${card}" wrap`);
				}
				await page.setViewportSize(before);
			}
		}
		expect(found).toEqual([]);
	});
}

// The user's rule: nothing moves by itself. What arrives after the first paint has its place kept.
test('no page moves its content while it loads', async ({ page }, t) => {
	test.setTimeout(180_000);
	await page.addInitScript(() => {
		const w = window as unknown as { shifts: string[] };
		w.shifts = [];
		new PerformanceObserver((list) => {
			for (const e of list.getEntries() as unknown as {
				value: number;
				sources: { node: Element | null; previousRect: DOMRect; currentRect: DOMRect }[];
			}[]) {
				if (e.value < 0.01) continue;
				const s = e.sources[0];
				w.shifts.push(
					`${e.value.toFixed(3)} ${s?.node?.nodeName ?? ''} "${(s?.node?.textContent ?? '').trim().slice(0, 50)}" ${Math.round(s?.previousRect.y ?? 0)} → ${Math.round(s?.currentRect.y ?? 0)}`
				);
			}
		}).observe({ type: 'layout-shift', buffered: true });
	});
	const found: string[] = [];
	for (const address of Object.values(PAGES))
		for (const url of await tabsOf(page, address(samples))) {
			await page.goto(url);
			await page.waitForTimeout(600);
			const shifts = await page.evaluate(() => (window as unknown as { shifts: string[] }).shifts);
			for (const s of shifts) found.push(`[${project(t)}] ${url}: ${s}`);
		}
	expect(found).toEqual([]);
});

test('the English panel has no Turkish text and fits the screen', async ({ page }, t) => {
	test.setTimeout(180_000);
	const found: string[] = [];
	const baseURL = t.project.use.baseURL!;
	if (!isPhone(t)) await page.setViewportSize({ width: 1024, height: 900 });
	try {
		for (const address of Object.values(PAGES))
			for (const url of await tabsOf(page, address(samples))) {
				await page.goto(`/en${url === '/' ? '' : url}`);
				await expect(page.locator('html')).toHaveAttribute('lang', 'en');
				await expect(page.locator('h1')).toHaveCount(1);
				const o = await noHorizontalOverflow(page);
				if (o.scroll > o.client) found.push(`/en${url} scrolls to ${o.scroll}px`);
				// letters English does not have; what the user typed (names, logs, files) is not ours
				const words = await page.evaluate(() => {
					const own = (n: Node) =>
						!n.parentElement?.closest('script, style, pre, code, [lang="tr"], [data-user-text]');
					const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
					const out: string[] = [];
					while (walk.nextNode())
						if (own(walk.currentNode) && /[ğĞıİşŞ]/.test(walk.currentNode.textContent ?? ''))
							out.push(walk.currentNode.textContent!.trim().slice(0, 80));
					return out;
				});
				for (const w of words) found.push(`/en${url}: "${w}"`);
			}
	} finally {
		// the language of the other suites
		await page.context().addCookies([{ name: 'PARAGLIDE_LOCALE', value: 'tr', url: baseURL }]);
	}
	expect(found).toEqual([]);
});

test('the sign-in pages are accessible and fit the screen', async ({ browser }, t) => {
	const { viewport } = t.project.use;
	const context = await browser.newContext({ storageState: undefined, viewport });
	const page = await context.newPage();
	const found: string[] = [];
	try {
		for (const theme of themes(t)) {
			await withTheme(page, theme);
			for (const url of ['/login', '/en/login', '/offline']) {
				await page.goto(url);
				// the offline page holds a hidden section for each language
				await expect(page.locator('h1:visible')).toHaveCount(1);
				await settled(page);
				found.push(...(await violations(page, `[${theme}] ${url}`)));
				const o = await noHorizontalOverflow(page);
				if (o.scroll > o.client) found.push(`${url} scrolls to ${o.scroll}px`);
			}
		}
	} finally {
		await context.close();
	}
	expect(found).toEqual([]);
});
