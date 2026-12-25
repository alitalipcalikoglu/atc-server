import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test as base, type Page } from '@playwright/test';
import { withDb } from './auth';
import { expect, hydrated, openNav, test, whenStill } from './fixtures';

// The installed panel: what the service worker keeps, the offline screen, the "Reload" banner of a
// new version, the install card and the icon badge.

/** Waits until the service worker controls the page (it claims open pages when it activates). */
async function controlled(page: Page): Promise<void> {
	await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
		timeout: 15_000
	});
}

test('the service worker keeps no page or data: only build files, icons and the offline screen', async ({
	page
}) => {
	await page.goto('/');
	await controlled(page);
	for (const path of ['/server', '/apps', '/notifications', '/settings']) {
		await page.goto(path);
		await expect(page.locator('h1')).toHaveCount(1);
	}
	const cached = await page.evaluate(async () => {
		const out: string[] = [];
		for (const key of await caches.keys())
			for (const req of await (await caches.open(key)).keys()) out.push(new URL(req.url).pathname);
		return out;
	});
	expect(cached).toEqual(expect.arrayContaining(['/offline', '/icons/icon-192.png']));
	for (const path of cached)
		expect(
			path === '/offline' || /^\/(offline|icons|_app\/immutable)\//.test(path),
			`cached ${path}`
		).toBe(true);
});

// the base test: requests that fail while offline are the point here, not console errors
base(
	'without a connection the offline screen shows no data and the page comes back by itself',
	async ({ page, context }) => {
		await page.goto('/server');
		await controlled(page);
		await hydrated(page);
		await context.setOffline(true);
		await page.reload();
		await expect(page.getByRole('heading', { name: 'Sunucuya ulaşılamıyor' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Şimdi dene' })).toBeVisible();
		// nothing of the server's page or data: only the fixed screen
		await expect(page.locator('[data-sidebar="sidebar"]')).toHaveCount(0);
		await context.setOffline(false);
		await expect(page.getByRole('heading', { level: 1, name: 'Sunucu' })).toBeVisible({
			timeout: 10_000
		});

		// a link followed in the app while offline ends on the same screen
		await hydrated(page);
		await context.setOffline(true);
		await page.goto('/apps').catch(() => undefined);
		await expect(page.getByRole('heading', { name: 'Sunucuya ulaşılamıyor' })).toBeVisible();
		await context.setOffline(false);
		await expect(page.getByRole('heading', { level: 1, name: 'Uygulamalar' })).toBeVisible();
	}
);

test('a new version waits for the Reload banner, then takes over', async ({ page }) => {
	await page.goto('/');
	await controlled(page);
	await hydrated(page);
	// the next build: the same worker with other bytes, as a new release brings (server/index.mjs)
	const flag = resolve('test-results/e2e-data/e2e-next-worker');
	writeFileSync(flag, '');
	try {
		await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()));
		const banner = page.getByTestId('update-banner');
		await expect(banner).toContainText('Panelin yeni sürümü hazır.');
		// it does not take over by itself: the page stays as it is until the click
		await page.evaluate(() => ((window as unknown as { before?: boolean }).before = true));
		await banner.getByRole('button', { name: 'Yenile' }).click();
		await page.waitForFunction(() => !(window as unknown as { before?: boolean }).before);
		await hydrated(page);
		await expect(page.getByTestId('update-banner')).toHaveCount(0);
	} finally {
		rmSync(flag, { force: true });
	}
	expect(
		await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting))
	).toBe(false);
});

test('the settings show how to install the panel as an app', async ({ page, browserName }) => {
	await page.goto('/settings');
	const card = page.getByTestId('pwa-install');
	await expect(card).toBeVisible();
	await expect(card.getByText('Uygulamayı yükle', { exact: true })).toBeVisible();
	// 127.0.0.1 counts as secure: no HTTPS warning
	await expect(card.getByTestId('pwa-https')).toHaveCount(0);
	// a headless browser offers no install prompt: the browser menu is named instead; an iPhone
	// never offers one, and is told the two steps of its share menu
	if (browserName === 'webkit') await expect(card.getByTestId('pwa-ios-steps')).toBeVisible();
	else await expect(card.getByText(/Tarayıcı bir yükleme önerisi sunmadı/)).toBeVisible();

	const manifest = (await (await page.request.get('/manifest.webmanifest')).json()) as {
		shortcuts: { name: string; url: string }[];
	};
	expect(manifest.shortcuts.map((s) => s.name)).toEqual([
		'Sunucu',
		'Uygulamalar',
		'Bildirimler',
		'Terminal'
	]);
});

test('the app icon shows the number of open alerts', async ({ page }) => {
	await page.addInitScript(() => {
		const w = window as unknown as { badges: (number | null)[] };
		w.badges = [];
		Object.assign(navigator, {
			setAppBadge: (n?: number) => (w.badges.push(n ?? null), Promise.resolve()),
			clearAppBadge: () => (w.badges.push(0), Promise.resolve())
		});
	});
	const key = `/e2e-badge-${test.info().project.name}`;
	const now = new Date().toISOString();
	const open = () =>
		withDb(
			(db) =>
				db.prepare(`select count(*) as n from notification_event where state = 'firing'`).get() as {
					n: number;
				}
		).n;
	withDb((db) =>
		db
			.prepare(
				`insert into notification_event (kind, key, severity, title, state, fired_at) values ('disk.high', ?, 'warning', 'Badge test', 'firing', ?)`
			)
			.run(key, now)
	);
	try {
		await page.goto('/');
		await hydrated(page);
		const want = open();
		expect(want).toBeGreaterThan(0);
		await expect
			.poll(() => page.evaluate(() => (window as unknown as { badges: number[] }).badges.at(-1)))
			.toBe(want);
	} finally {
		withDb((db) => db.prepare(`delete from notification_event where key = ?`).run(key));
	}
});

test(
	'the phone menu fills the screen on every page and its list scrolls',
	{ tag: '@phone' },
	async ({ page, browserName }, t) => {
		test.skip(t.project.name !== 'phone', 'phone menu');
		// WebKit on Linux draws scrollbars that take room (8 px), an iPhone's lie over the page: the
		// menu came out 8 px short of the screen there, which no phone shows
		test.skip(browserName === 'webkit', 'scrollbars of WebKit on Linux take room');
		const menuBox = async () => {
			const menu = await openNav(page);
			await whenStill(menu);
			return menu.evaluate((el) => {
				const list = el.querySelector('[data-slot="sidebar-content"]') as HTMLElement;
				list.scrollTop = 1000;
				return {
					height: el.getBoundingClientRect().height,
					screen: innerHeight,
					overflows: list.scrollHeight > list.clientHeight,
					scrolled: list.scrollTop > 0
				};
			});
		};
		for (const path of ['/notifications', '/server']) {
			await page.goto(path);
			const b = await menuBox();
			expect(b.height).toBe(b.screen);
		}
		// a short screen: the list is longer than the menu and scrolls inside it
		await page.setViewportSize({ width: 390, height: 420 });
		await page.goto('/notifications');
		const short = await menuBox();
		expect(short.height).toBe(420);
		expect(short.overflows).toBe(true);
		expect(short.scrolled).toBe(true);
	}
);

test('the menu shows the running release', { tag: '@phone' }, async ({ page }) => {
	const { version } = JSON.parse(
		readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8')
	) as { version: string };
	await page.goto('/server');
	const nav = await openNav(page);
	await expect(nav.getByTestId('menu-version')).toHaveText(`v${version}`);
});

test('only the app launch draws the launch screen; a refresh does not', async ({ page }) => {
	const manifest = (await (await page.request.get('/manifest.webmanifest')).json()) as {
		start_url: string;
		shortcuts: { url: string }[];
	};
	expect(manifest.start_url).toBe('/?launch=pwa');
	expect(manifest.shortcuts.every((s) => /[?&]launch=pwa$/.test(s.url))).toBe(true);
	await page.goto('/server?launch=pwa');
	await hydrated(page);
	await expect(page.locator('.splash')).toHaveCount(1);
	// the mark leaves the address, so a refresh is a plain page
	await expect(page).toHaveURL(/\/server$/);
	await page.reload();
	await hydrated(page);
	await expect(page.locator('.splash')).toHaveCount(0);
});
