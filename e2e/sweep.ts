import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { layoutFaults, noHorizontalOverflow, stackedHeaderActions } from './auth';
import { expect, test, isPhone, project } from './fixtures';
import {
	createSamples,
	outsidePage,
	PAGES,
	removeSamples,
	settled,
	tabsOf,
	type Samples
} from './pages';

// What the sweep of the panel's pages is made of, in three files that run beside each other
// (sweep*.e2e.ts). Every page and tab: accessibility (axe-core against WCAG 2.2 AA; serious and
// critical violations fail, the rest is printed), no sideways scrolling at the widths in use, and
// an English panel without Turkish left in it.

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const FAILING = new Set(['serious', 'critical']);
/** Colours are the same at any width: the phone scans the default theme only. */
export const themes = (t: TestInfo) =>
	isPhone(t) ? (['dark'] as const) : (['light', 'dark'] as const);
/** Between the phone and the wide desktop the sidebar and the tables compete for the room. */
const widths = (t: TestInfo) => (isPhone(t) ? [390] : [1440, 1280, 1024, 800]);

/** The records whose own pages are opened, made before the tests of a file and removed after them. */
export function withSamples(): { samples: Samples } {
	const made = {} as { samples: Samples };
	test.beforeAll(async ({ browser }, t) => {
		const { context, page } = await outsidePage(browser);
		made.samples = await createSamples(page, project(t));
		await context.close();
	});
	test.afterAll(async ({ browser }) => {
		const { context, page } = await outsidePage(browser);
		await removeSamples(page, made.samples);
		await context.close();
	});
	return made;
}

/**
 * Cells of a table whose text is broken into lines while the row has room for it: a second column
 * stood at the far edge, as narrow as its title, with an address in two pieces and an empty half
 * beside it. The column that names the record may wrap; it holds sentences.
 */
export const brokenCells = (page: Page): Promise<string[]> =>
	page.evaluate(() => {
		const linesOf = (n: Text): DOMRect[] => {
			const range = document.createRange();
			range.selectNodeContents(n);
			return [...range.getClientRects()].filter((r) => r.width > 0);
		};
		const textsOf = (cell: Element): Text[] => {
			const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
			const out: Text[] = [];
			while (walk.nextNode())
				if (walk.currentNode.textContent?.trim()) out.push(walk.currentNode as Text);
			return out;
		};
		const roomIn = (cell: HTMLElement): number => {
			const { paddingLeft, paddingRight } = getComputedStyle(cell);
			const inner = cell.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
			const boxes = [
				...textsOf(cell).flatMap(linesOf),
				...[...cell.querySelectorAll('button, a, svg, input, [data-slot=badge]')].map((e) =>
					e.getBoundingClientRect()
				)
			].filter((r) => r.width > 0);
			if (!boxes.length) return inner;
			const left = Math.min(...boxes.map((r) => r.left));
			const right = Math.max(...boxes.map((r) => r.right));
			return inner - (right - left);
		};
		return [...document.querySelectorAll('[data-slot=table]')].flatMap((table) =>
			[...table.querySelectorAll('tbody tr')].flatMap((row) => {
				const cells = [...row.querySelectorAll<HTMLElement>('td')].filter((c) => c.clientWidth > 0);
				const free = cells.reduce((sum, c) => sum + Math.max(0, roomIn(c)), 0);
				return cells
					.filter((c) => !c.classList.contains('w-full'))
					.flatMap((c) =>
						textsOf(c).flatMap((n) => {
							const lines = linesOf(n);
							if (new Set(lines.map((r) => Math.round(r.top))).size < 2) return [];
							const whole = lines.reduce((sum, r) => sum + r.width, 0);
							const widest = Math.max(...lines.map((r) => r.width));
							return whole - widest + 24 < free
								? [`a table breaks "${n.textContent?.trim().slice(0, 60)}" with room beside it`]
								: [];
						})
					);
			})
		);
	});

/**
 * Buttons beside each other that carry one icon and have different names, as somebody sees them:
 * the parts of a card come from several components, so the lint (`icon-twice`) sees only some.
 */
export const iconTwins = (page: Page): Promise<string[]> =>
	page.evaluate(() =>
		[...document.querySelectorAll('[data-slot=card-action], tbody tr, [role=dialog]')].flatMap(
			(group) => {
				const seen = new Map<string, string>();
				return [...group.querySelectorAll<HTMLElement>('button, a')].flatMap((el) => {
					if (el.closest('[data-slot=card-action], tbody tr, [role=dialog]') !== group) return [];
					const icon = /\blucide-[\w-]+/.exec(
						el.querySelector(':scope svg')?.getAttribute('class') ?? ''
					)?.[0];
					const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
					if (!icon || /-(trash-2|copy)$/.test(icon) || !name || !el.offsetParent) return [];
					const other = seen.get(icon);
					seen.set(icon, other ?? name);
					return other && other !== name ? [`"${other}" and "${name}" share ${icon}`] : [];
				});
			}
		)
	);

export async function withTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
	const url = test.info().project.use.baseURL!;
	await page.context().addCookies([{ name: 'theme', value: theme, url }]);
}

/**
 * The windows a view opens (every button whose label ends in "…"), each measured like a page:
 * most forms of the panel are in a window, and no sweep looked into one.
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

export async function violations(page: Page, where: string): Promise<string[]> {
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

/** The pages about the server itself; the others are about what runs on it. */
const OF_THE_SERVER = /^\/(backups|mail|notifications|security|server|settings|uptime)(\/|$)/;

/** One test per page of one half of the panel: no page is in both, none in neither. */
export function sweepPages(ofTheServer: boolean): void {
	const made = withSamples();
	for (const [route, address] of Object.entries(PAGES)) {
		if (OF_THE_SERVER.test(route) !== ofTheServer) continue;
		test(`${route} is accessible and fits the screen on every tab`, async ({ page }, t) => {
			test.setTimeout(120_000);
			const found: string[] = [];
			const urls = await tabsOf(page, address(made.samples));
			// the tools are windows over the home page
			if (route === '/') urls.push('/?open=files', '/?open=terminal', '/?open=servers');
			for (const theme of themes(t)) {
				await withTheme(page, theme);
				for (const url of urls) {
					expect((await page.goto(url))?.status(), url).toBeLessThan(400);
					await expect(page.locator('h1')).toHaveCount(1);
					await settled(page);
					found.push(...(await violations(page, `[${theme}] ${url}`)));
					if (theme !== 'dark') continue;
					for (const f of await layoutFaults(page, isPhone(t))) found.push(`${url}: ${f}`);
					for (const f of await brokenCells(page)) found.push(`${url}: ${f}`);
					for (const f of await iconTwins(page)) found.push(`${url}: ${f}`);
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
}
