import type { Locator, Page } from '@playwright/test';
import { noHorizontalOverflow } from './auth';
import { expect, test } from './fixtures';
import { PAGES, settled, tabsOf } from './pages';
import { withSamples } from './sweep';

// The panel without a mouse, on a screen of 1440 x 900 enlarged to 200 %: what is left of it is
// 720 x 450. Every stop of the Tab key is seen, shows that it is the one, and lets go again; every
// window opens, is worked through and closes from the keyboard.

const made = withSamples();
const ENLARGED = { width: 720, height: 450 };
/** A page has at most this many stops; one more is a circle that never ends. */
const STOPS = 400;
/** What takes the Tab key for itself; how to get out is written beside it. */
const OWN_TAB = '.xterm, .cm-editor';

type Stop = { key: string; name: string; fault: string | null; end: boolean };

/** Looks at what has the focus, and whether what had it before looks different now. */
const look = (page: Page, within: string | null): Promise<Stop> =>
	page.evaluate(
		async ([scope, own]) => {
			// what comes in or changes its colours on the focus needs a moment even without motion
			const moment = () => new Promise((r) => setTimeout(r, 120));
			const w = window as unknown as {
				last?: { el: Element; look: string; name: string };
				ids?: WeakMap<Element, number>;
				count?: number;
			};
			const lookOf = (el: Element): string => {
				// a hidden input inside a drawn control shows its focus on that one
				const parts = [el, el.parentElement, el.nextElementSibling].filter((x) => x !== null);
				return parts
					.map((x) => {
						const s = getComputedStyle(x);
						return [
							s.outline,
							s.boxShadow,
							s.borderColor,
							s.backgroundColor,
							s.textDecoration
						].join();
					})
					.join('|');
			};
			const el = document.activeElement ?? document.body;
			const name =
				`${el.tagName.toLowerCase()}${(el as HTMLInputElement).type === 'date' ? '[date]' : ''} "${(el.getAttribute('aria-label') ?? (el as HTMLElement).innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)}"` +
				(el.id ? ` #${el.id}` : '');
			w.ids ??= new WeakMap();
			w.count ??= 0;
			if (!w.ids.has(el)) w.ids.set(el, ++w.count);
			const key = String(w.ids.get(el));
			const end = el === document.body || el === document.documentElement;
			let fault: string | null = null;
			const before = w.last;
			const same = () => before!.el.isConnected && lookOf(before!.el) === before!.look;
			if (before && before.el !== el && same()) {
				await moment();
				if (same()) fault = `${before.name} does not show that it has the focus`;
			}
			if (end) w.last = undefined;
			else if (before?.el !== el) w.last = { el, look: lookOf(el), name };
			if (end || el.closest(own)) return { key, name, fault, end };
			if (scope && !el.closest(scope))
				return { key, name, fault: `the focus left for ${name}`, end };
			const sight = (): string | null => {
				const box = el.getBoundingClientRect();
				const drawn =
					box.width < 3 || getComputedStyle(el).opacity === '0' ? el.parentElement! : el;
				const r = drawn.getBoundingClientRect();
				const [left, right] = [Math.max(r.left, 0), Math.min(r.right, innerWidth)];
				const [top, bottom] = [Math.max(r.top, 0), Math.min(r.bottom, innerHeight)];
				if (right - left < 2 || bottom - top < 2) return `${name} is out of sight`;
				const spots = [0.5, 0.15, 0.85].flatMap((x) =>
					[0.5, 0.15, 0.85].map((y) =>
						document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y)
					)
				);
				if (spots.some((s) => s && (drawn.contains(s) || s.contains(drawn)))) return null;
				return `${name} is covered by ${spots[0]?.tagName.toLowerCase()}.${String(spots[0]?.className).slice(0, 60)}`;
			};
			if (sight() !== null) {
				await moment();
				fault = sight() ?? fault;
			}
			// of the parts of a date only the first shows on the whole field; the others show themselves
			if (before?.el !== el) w.last = { el, look: lookOf(el), name };
			return { key, name, fault, end };
		},
		[within, OWN_TAB] as const
	);

/** Tab after Tab until it comes round; what was wrong on the way. */
async function walk(page: Page, within: string | null = null): Promise<string[]> {
	const found: string[] = [];
	const seen = new Set<string>();
	let first: string | null = null;
	let still = '';
	for (let i = 0; i < STOPS; i++) {
		await page.keyboard.press('Tab');
		const s = await look(page, within);
		if (s.fault) found.push(s.fault);
		if (s.end || s.key === first) return found;
		// a date has a stop for each of its parts
		if (s.key === still && !s.name.startsWith('input[date]')) {
			if (await page.evaluate((own) => !!document.activeElement?.closest(own), OWN_TAB))
				return found;
			// a window with one control in it comes round at once
			if (within) return found;
			return [...found, `${s.name} does not let go of the Tab key`];
		}
		first ??= s.key;
		still = s.key;
		seen.add(s.key);
	}
	return [...found, `no end after ${STOPS} stops (${seen.size} different ones)`];
}

/** What answers to a click and to nothing else. */
const mouseOnly = (page: Page): Promise<string[]> =>
	page.evaluate(() => {
		const REACHED =
			'a[href], button, input, select, textarea, label, summary, [tabindex], [role=tab], [role=option], [role=menuitem], [contenteditable]';
		return [...document.querySelectorAll('main *, [role=dialog] *')]
			.filter((el) => getComputedStyle(el).cursor === 'pointer' && el.getClientRects().length > 0)
			.filter((el) => !el.closest(REACHED) && !el.querySelector(REACHED))
			.filter((el) => !el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer')
			.map(
				(el) =>
					`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}" answers only to a mouse`
			);
	});

async function windows(page: Page, url: string): Promise<string[]> {
	const found: string[] = [];
	const buttons = page.getByRole('main').getByRole('button');
	const names = await buttons.evaluateAll((els) =>
		els
			.filter((el) => !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0)
			.map((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim())
			.filter((n) => n.endsWith('…'))
	);
	for (const name of new Set(names)) {
		const opener: Locator = page
			.getByRole('main')
			.getByRole('button', { name, exact: true })
			.first();
		await opener.focus();
		await page.keyboard.press('Enter');
		const win = page.locator('[role=dialog], [role=alertdialog]').last();
		const opened = await win.waitFor({ state: 'visible', timeout: 3000 }).then(
			() => true,
			() => false
		);
		if (!opened) {
			await page.goto(url);
			await settled(page);
			continue;
		}
		await settled(page);
		const box = await win.boundingBox();
		if (box && (box.y < -1 || box.y + box.height > ENLARGED.height + 1))
			found.push(
				`${name}: the window is higher than the screen (${Math.round(box.y)} to ${Math.round(box.y + box.height)})`
			);
		for (const f of await walk(
			page,
			'[role=dialog], [role=alertdialog], [role=listbox], [role=menu]'
		))
			found.push(`${name}: ${f}`);
		await page.keyboard.press('Escape');
		const closed = await win.waitFor({ state: 'hidden', timeout: 3000 }).then(
			() => true,
			() => false
		);
		if (!closed) found.push(`${name}: Escape does not close it`);
		else if (!(await opener.evaluate((el) => el === document.activeElement).catch(() => true)))
			found.push(`${name}: the focus does not come back to its button`);
		if (!closed) await page.goto(url);
	}
	return found;
}

test.use({ viewport: ENLARGED });
for (const [route, address] of Object.entries(PAGES))
	test(`${route} is worked with the keyboard alone at 200 %`, async ({ page }) => {
		test.setTimeout(180_000);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		const found = new Set<string>();
		for (const url of await tabsOf(page, address(made.samples))) {
			await page.goto(url);
			await settled(page);
			const o = await noHorizontalOverflow(page);
			if (o.scroll > o.client) found.add(`${url} scrolls to ${o.scroll}px`);
			for (const f of [
				...(await walk(page)),
				...(await mouseOnly(page)),
				...(await windows(page, url))
			])
				found.add(`${url}: ${f}`);
		}
		expect([...found]).toEqual([]);
	});
