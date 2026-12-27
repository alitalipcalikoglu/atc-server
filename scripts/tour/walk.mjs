// The way through the panel: signs in, takes every entry of the menu, every tab and view, one record
// of each kind, and every window a button or a row menu opens. What is there is read from the pages
// themselves, so a new page, tab or window needs no line here.
import { join } from 'node:path';
import { measurer } from './measure.mjs';
import { abnormal } from './verdict.mjs';

const WINDOW = '[role=dialog]:visible, [role=alertdialog]:visible';
/** Windows inside a window: this deep. */
const DEPTH = 2;

export async function walk(browser, { url, username, password, code, out }) {
	const origin = new URL(url).origin;
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		locale: 'tr-TR',
		// a service worker would answer requests the tour then does not see
		serviceWorkers: 'block'
	});
	const page = await context.newPage();
	page.setDefaultTimeout(10_000);
	await page.addInitScript(() => {
		globalThis.tourShift = 0;
		new PerformanceObserver((list) => {
			for (const e of list.getEntries()) if (!e.hadRecentInput) globalThis.tourShift += e.value;
		}).observe({ type: 'layout-shift', buffered: true });
	});

	const goto = async (path) => {
		const res = await page.goto(url + path);
		await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
		if (new URL(page.url()).pathname.startsWith('/login')) throw new Error('oturum kapandı');
		return res;
	};

	// --- sign in, before anything is stopped
	await page.goto(`${url}/login`);
	await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
	await page.locator('input[name=username]').fill(username);
	await page.locator('input[name=password]').fill(password);
	await page.locator('button[type=submit]').first().click();
	await page.waitForURL((u) => u.pathname !== '/login');
	if (new URL(page.url()).pathname === '/login/totp') {
		if (!code) throw new Error('the account asks for a second step: give its code as TOUR_CODE');
		await page.locator('input[name=code]').fill(code);
		await page.locator('button[type=submit]').first().click();
		await page.waitForURL((u) => !u.pathname.startsWith('/login'));
	}

	const skipped = new Set();
	// a button that asks for a file opens the system's own window: taken and left alone
	let asksForFile = false;
	page.on('filechooser', () => (asksForFile = true));
	// --- from here on the panel is only read
	await page.route('**/*', (route) => {
		const r = route.request();
		if (['GET', 'HEAD'].includes(r.method())) return route.fallback();
		skipped.add(`${r.method()} ${new URL(r.url()).pathname}: okuma olmadığı için gönderilmedi`);
		return route.abort('blockedbyclient');
	});
	await page.routeWebSocket(/./, () => {
		skipped.add('Terminal ve konsol: bağlantı kurulmadı');
	});

	const { steps, step } = measurer(page, {
		origin,
		shot: async (s, i) => {
			if (!abnormal(s).length) return null;
			const name = `${String(i + 1).padStart(3, '0')}.png`;
			return page.screenshot({ path: join(out, name) }).then(
				() => name,
				() => null
			);
		}
	});

	const here = () => {
		const u = new URL(page.url());
		return u.pathname + u.search;
	};
	const windows = () => page.locator(WINDOW);

	/** A button by its label; the hidden file field beside one has the same role and name. */
	const button = (scope, name) =>
		scope.getByRole('button', { name, exact: true }).and(page.locator('button')).first();

	/** Labels in a part of the page that open a window ("…"), each once. */
	const openers = (scope) =>
		scope.getByRole('button').evaluateAll((els) => [
			...new Set(
				els
					.filter(
						(e) =>
							!e.disabled && e.type !== 'file' && e.checkVisibility() && e.ariaHasPopup !== 'menu'
					)
					.map((e) => (e.ariaLabel ?? e.textContent ?? '').trim())
					.filter((n) => n.endsWith('…'))
			)
		]);

	/** Closes windows until `left` are open; opens the page anew when one of them stays. */
	async function close(left, path) {
		for (let i = 0; i < 4 && (await windows().count()) > left; i++) {
			await page.keyboard.press('Escape');
			await page.waitForTimeout(250);
		}
		if ((await windows().count()) > left || here() !== path) {
			await goto(path);
			return false;
		}
		return true;
	}

	/** Presses `button` and goes through the window it opens. */
	async function visit(opener, where, path, depth) {
		const before = await windows().count();
		const opened = await step('window', where, async () => {
			asksForFile = false;
			await opener.click();
			try {
				await page.waitForFunction(
					([sel, n]) =>
						[...document.querySelectorAll(sel)].filter((e) => e.checkVisibility()).length > n,
					['[role=dialog],[role=alertdialog]', before],
					{ timeout: 5000 }
				);
			} catch {
				skipped.add(`${where}: ${asksForFile ? 'dosya seçtiriyor' : 'pencere açmadı'}`);
				return false;
			}
		});
		if (opened) {
			const win = windows().last();
			for (const tab of await win.getByRole('tab', { selected: false }).allInnerTexts())
				await step('tab', `${where} › ${tab.trim()}`, () =>
					win.getByRole('tab', { name: tab.trim(), exact: true }).first().click()
				);
			if (depth < DEPTH)
				for (const name of await openers(win)) {
					const inner = button(win, name);
					await visit(inner, `${where} › ${name}`, path, depth + 1);
					// the page was opened anew: this window is gone, and the rest of it with it
					if ((await windows().count()) <= before) return;
				}
		}
		await close(before, path);
	}

	/** Every window of the page as it stands, and those of one row menu of each table or card. */
	async function windowsOf(path) {
		const main = page.locator('main');
		for (const name of await openers(main))
			await visit(button(main, name), `${path} › ${name}`, path, 1);
		const menus = await main.locator('button[aria-haspopup=menu]').evaluateAll((els) => {
			const seen = new Set();
			return els.flatMap((e, i) => {
				const list = e.closest('table,ul,[data-slot=card],header') ?? e.parentElement;
				if (seen.has(list) || e.disabled || !e.checkVisibility()) return [];
				seen.add(list);
				return [{ i, name: (e.ariaLabel ?? e.textContent ?? '').trim() }];
			});
		});
		for (const { i, name } of menus) {
			const menu = main.locator('button[aria-haspopup=menu]').nth(i);
			const items = page.getByRole('menuitem');
			const show = async () => {
				await menu.click();
				await items.first().waitFor();
			};
			try {
				await show();
			} catch {
				skipped.add(`${path} › ${name}: menü açılmadı`);
				continue;
			}
			const names = (await items.allInnerTexts()).map((t) => t.trim());
			await page.keyboard.press('Escape');
			for (const entry of [...new Set(names)].filter((n) => n.endsWith('…'))) {
				try {
					await show();
				} catch {
					break;
				}
				const item = page.getByRole('menuitem', { name: entry, exact: true }).first();
				if (await item.getAttribute('aria-disabled').then((v) => v === 'true')) {
					await page.keyboard.press('Escape');
					continue;
				}
				await visit(item, `${path} › ${name} › ${entry}`, path, 1);
			}
		}
	}

	/** The tabs of the bar numbered `level` that are not shown yet, and what each holds. */
	async function tabsOf(level) {
		const bar = page.locator('main').getByRole('tablist').nth(level);
		const path = here();
		const values =
			(await page.locator('main').getByRole('tablist').count()) > level
				? await bar
						.getByRole('tab')
						.evaluateAll((els) =>
							els.map((e) => ({ name: e.innerText.trim(), on: e.ariaSelected === 'true' }))
						)
				: [];
		if (level < 1) await tabsOf(level + 1);
		else await windowsOf(here());
		for (const { name } of values.filter((v) => !v.on)) {
			if (here() !== path) await goto(path);
			const ok = await step('tab', `${path} › ${name}`, async () => {
				await bar.getByRole('tab', { name, exact: true }).click();
				await page.waitForFunction((p) => location.pathname + location.search !== p, path, {
					timeout: 20_000
				});
			});
			if (!ok) continue;
			if (level < 1) await tabsOf(level + 1);
			else await windowsOf(here());
		}
	}

	// --- the menu
	await goto('/');
	const nav = page.locator('[data-sidebar=menu-button][href], [data-slot=sidebar] a[href]');
	const entries = [
		...new Set(await nav.evaluateAll((els) => els.map((e) => new URL(e.href).pathname)))
		// (the last one switches the language: the same pages once more)
	].filter((p) => !/^\/(api|logout|en(\/|$))/.test(p));
	for (const path of entries) {
		await goto(path === '/' ? '/server' : '/');
		await step('menu', path, async () => {
			await page.locator(`[data-slot=sidebar] a[href$="${path}"]`).first().click();
			await page.waitForURL((u) => u.pathname === path);
			await page.locator('h1').first().waitFor();
		});
	}

	// --- each page by its address, with one record of every kind it links to
	const seen = new Set();
	const kinds = new Set();
	const queue = [...entries];
	while (queue.length) {
		const path = queue.shift();
		if (seen.has(path)) continue;
		seen.add(path);
		const ok = await step('load', path, async () => {
			const res = await goto(path);
			if (res && res.status() >= 400) throw new Error(`sayfa ${res.status()} verdi`);
		});
		if (!ok) continue;
		console.log(`${steps.length} ${path}`);
		const links = new Set();
		const collect = async () => {
			for (const href of await page
				.locator('main a[href]')
				.evaluateAll((els) => els.filter((e) => !e.download && !e.target).map((e) => e.href)))
				links.add(href);
		};
		await collect();
		await tabsOf(0);
		await goto(path);
		for (const value of await page
			.locator('main [role=tablist]')
			.first()
			.getByRole('tab')
			.evaluateAll((els) => els.map((e) => e.dataset.value ?? ''))
			.catch(() => [])) {
			if (!value) continue;
			await goto(`${path}?tab=${value}`);
			await collect();
		}
		for (const href of links) {
			const u = new URL(href);
			const parts = u.pathname.split('/').filter(Boolean);
			if (u.origin !== origin || parts.length < 2 || ['api', 'en'].includes(parts[0])) continue;
			const kind = parts.slice(0, -1).join('/');
			if (kinds.has(kind)) continue;
			kinds.add(kind);
			queue.push(u.pathname);
		}
	}

	// --- the tools of the sidebar; the terminal opens without its shell
	for (const tool of ['files', 'terminal'])
		await step('window', `/?open=${tool}`, async () => {
			await goto(`/?open=${tool}`);
			await windows().first().waitFor();
		});
	await goto('/');
	const tools = page.locator('[data-slot=sidebar]').first();
	for (const name of await openers(tools))
		await visit(button(tools, name), `Menü › ${name}`, '/', 1);

	const version = await page
		.evaluate(() => fetch('/api/health').then((r) => r.json()))
		.then((h) => h.version)
		.catch(() => null);
	await context.close();
	return { steps, skipped: [...skipped].sort(), version };
}
