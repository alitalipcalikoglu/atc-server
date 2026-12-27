import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { noHorizontalOverflow } from './auth';
import { expect, test, isPhone, project } from './fixtures';
import { PAGES, settled, tabsOf } from './pages';
import { themes, violations, withSamples, withTheme } from './sweep';

// The sweep of the whole panel at once: nothing moves while a page loads, no Turkish in the English
// panel, the sign-in pages. One page after another: sweep-server.e2e.ts and sweep-apps.e2e.ts.

const made = withSamples();

test('every page of the panel is in the sweep', () => {
	const root = 'src/routes/(app)';
	const routes = readdirSync(root, { recursive: true, encoding: 'utf8' })
		.filter((f) => f.endsWith('+page.svelte'))
		.map((f) => (dirname(f) === '.' ? '/' : `/${dirname(f)}`));
	expect(Object.keys(PAGES).sort()).toEqual(routes.sort());
});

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
		for (const url of await tabsOf(page, address(made.samples))) {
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
			for (const url of await tabsOf(page, address(made.samples))) {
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
	// not `openPage`: the page shown without a connection has no app to wait for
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
