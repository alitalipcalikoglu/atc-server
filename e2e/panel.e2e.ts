import { expect, openNav, test } from './fixtures';

test('home renders with one h1, no horizontal overflow and a strict CSP', async ({ page }) => {
	const response = await page.goto('/');
	await expect(page.locator('h1')).toHaveCount(1);
	await expect(page.locator('h1')).toHaveText('Panel');
	await expect(page).toHaveTitle(/^Panel · .+$/);

	const overflow = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth
	}));
	expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);

	const headers = response?.headers() ?? {};
	expect(headers['content-security-policy']).toContain("default-src 'self'");
	expect(headers['content-security-policy']).toMatch(/script-src 'self' 'sha256-/);
	expect(headers['content-security-policy']).not.toContain('unsafe-inline');
	expect(headers['x-content-type-options']).toBe('nosniff');
	expect(headers['x-frame-options']).toBe('DENY');
	expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
	expect(headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
	// regression: no search engine lists the panel, no cache keeps a page somebody signed in to see
	expect(headers['x-robots-tag']).toBe('noindex, nofollow');
	expect(headers['cache-control']).toBe('private, no-store');
	const robots = await page.request.get('/robots.txt');
	expect(await robots.text()).toContain('Disallow: /');
});

test('home shows stat tiles and the setup status card', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByText('Çalışma süresi')).toBeVisible();
	await expect(page.getByText('Yük (1 dk)')).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Kurulum durumu', level: 2 })).toBeVisible();
	await expect(page.getByText('Veritabanı şeması')).toBeVisible();
	await expect(page.getByText('Hazır')).toBeVisible();
	// the panel's own footprint: units from their cgroups, disk of the installation
	// the setup card names what is open and leads to the page that changes it
	const check = (id: string) => page.locator(`[data-testid="setup-check"][data-id="${id}"]`);
	await expect(page.getByTestId('setup-check')).toHaveCount(8);
	await expect(check('database')).toHaveAttribute('data-state', 'ok');
	await expect(check('domain')).toHaveAttribute('data-state', 'todo');
	await expect(check('https')).toContainText('HTTPS kapalı');
	await expect(check('domain').getByRole('link')).toHaveAttribute('href', '/sites?tab=panel');

	const footprint = page.getByTestId('home-footprint');
	await expect(footprint.getByRole('heading', { name: 'ATC Server yükü', level: 2 })).toBeVisible();
	await expect(footprint).toContainText('62 MB bellek');
	await expect(footprint).toContainText('1.5 GB');
	// the card's refresh drops the home caches (findings, updates, footprint disk) before reloading
	const busted: string[] = [];
	page.on('request', (r) => {
		if (new URL(r.url()).pathname === '/api/refresh') busted.push(r.postData() ?? '');
	});
	await footprint.getByRole('button', { name: 'Yenile' }).click();
	await expect.poll(() => busted).toEqual(['{"scope":"home"}']);
});

// the home page said nothing about the user's own apps, watched addresses and backups
test('home says how the hosted things are and leads to each of them', async ({ page }) => {
	await page.goto('/');
	const card = page.getByTestId('home-hosted');
	await expect(card.getByRole('heading', { name: 'Barındırılanlar', level: 2 })).toBeVisible();
	for (const [name, to] of [
		['Uygulamalara git', '/apps'],
		['İzlemeye git', '/uptime'],
		['Yedeklere git', '/backups']
	])
		await expect(card.getByRole('link', { name })).toHaveAttribute('href', to);
});

test('health endpoint reports ok', async ({ request }) => {
	const res = await request.get('/api/health');
	expect(res.status()).toBe(200);
	const body = (await res.json()) as { ok: boolean; version: string; db: string; uptime: number };
	expect(body.ok).toBe(true);
	expect(body.db).toBe('ok');
	expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
	expect(body.uptime).toBeGreaterThanOrEqual(0);
});

test(
	'navigation: only Panel, Server, Sites, Uptime, Apps, Docker, App store, Databases, Mail, Security, Backups, Notifications and Settings are links, none is disabled',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.goto('/');
		const nav = await openNav(page);
		await expect(nav.locator('[data-sidebar="content"]').getByRole('link')).toHaveText([
			'Panel',
			'Sunucu',
			'Siteler',
			'İzleme',
			'Uygulamalar',
			'Docker',
			'Uygulama mağazası',
			'Veritabanları',
			'Posta',
			'Güvenlik',
			'Yedekler',
			'Bildirimler',
			'Ayarlar'
		]);
		await expect(nav.getByRole('button', { disabled: true })).toHaveCount(0);
		await expect(page.getByRole('navigation', { name: 'Ana menü' })).toBeVisible();
	}
);

test(
	'interactive elements are at least 36 px tall and fields are 16 px on phones',
	{ tag: '@phone' },
	async ({ page }, testInfo) => {
		await page.goto('/settings');
		const nav = await openNav(page);
		const targets = [
			...(await nav.getByRole('link').all()),
			...(await nav.getByRole('button').all()),
			...(await page.getByRole('main').getByRole('tab').all()),
			...(await page.getByRole('main').getByRole('button').all())
		];
		for (const t of targets) {
			const box = await t.boundingBox();
			if (box) expect(box.height, await t.innerText()).toBeGreaterThanOrEqual(35.5);
		}
		if (testInfo.project.name === 'phone') {
			const size = await page
				.getByLabel('Uygulama adı')
				.evaluate((el) => getComputedStyle(el).fontSize);
			expect(size).toBe('16px');
		}
	}
);

test(
	'the page under the open phone menu stays still and scrolls again once it closes',
	{ tag: '@phone' },
	async ({ page, browserName }, testInfo) => {
		test.skip(testInfo.project.name !== 'phone', 'the menu covers the page on phones only');
		// a short screen (landscape, small phones): the menu's list is longer than the screen
		await page.setViewportSize({ width: 390, height: 480 });
		await page.goto('/settings?tab=audit');
		const scrollY = () => page.evaluate(() => window.scrollY);
		const menu = await openNav(page);
		const before = await scrollY();
		expect(await page.evaluate(() => getComputedStyle(document.body).position)).toBe('fixed');
		// a swipe over the menu moves the menu's list, never the page behind it
		const list = menu.locator('[data-sidebar="content"]');
		await list.hover();
		// (WebKit as a phone has no wheel: the list is moved as a finger would leave it)
		if (browserName === 'webkit') await list.evaluate((el) => el.scrollBy(0, 2000));
		else await page.mouse.wheel(0, 2000);
		await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
		expect(await scrollY()).toBe(before);
		await page.keyboard.press('Escape');
		await expect(menu).toBeHidden();
		await expect
			.poll(() => page.evaluate(() => getComputedStyle(document.body).position))
			.not.toBe('fixed');
		expect(await scrollY()).toBe(before);
		if (browserName === 'webkit') await page.evaluate(() => window.scrollBy(0, 400));
		else await page.mouse.wheel(0, 400);
		await expect.poll(scrollY).toBeGreaterThan(before);
	}
);

test(
	'the page loader is under the safe area and thicker on touch screens',
	{ tag: '@phone' },
	async ({ page }, testInfo) => {
		await page.goto('/');
		const loader = page.getByTestId('global-loader');
		// in a tab the inset is 0; the class keeps it clear of the notch in the installed app
		await expect(loader).toHaveClass(/top-\[env\(safe-area-inset-top\)\]/);
		const height = await loader.evaluate((el) => el.getBoundingClientRect().height);
		expect(height).toBe(testInfo.project.name === 'phone' ? 3 : 2);
	}
);

test('moving on before a page loaded gives up its data request', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('/');
	// the server page answers slowly: the user goes on to Docker before it arrives
	await page.route('**/server/__data.json*', async (route) => {
		await new Promise((r) => setTimeout(r, 3000));
		await route.continue().catch(() => undefined);
	});
	const given = page.waitForEvent('requestfailed', (r) => r.url().includes('/server/__data.json'));
	const nav = await openNav(page);
	await nav.getByRole('link', { name: 'Sunucu', exact: true }).click();
	await expect.poll(() => page.evaluate(() => performance.now())).toBeGreaterThan(0);
	await (await openNav(page)).getByRole('link', { name: 'Docker', exact: true }).click();
	expect((await given).failure()?.errorText).toMatch(/ABORT|cancel/i);
	await expect(page).toHaveURL(/\/docker/);
	await expect(page.locator('h1')).toHaveText('Docker');
	expect(errors).toEqual([]);
});

// found by CI 2026-12-25: the page was reading itself anew when a link was clicked. That request was
// given up, SvelteKit took it for a failure and loaded the page that had been left once more
test('a link clicked while the page refreshes leads where it says', async ({ page }) => {
	await page.goto('/server?tab=services');
	await page.route('**/server/__data.json*', async (route) => {
		await new Promise((r) => setTimeout(r, 2000));
		await route.continue().catch(() => undefined);
	});
	const loads: string[] = [];
	page.on('request', (r) => {
		if (r.isNavigationRequest()) loads.push(r.url());
	});
	const asked = page.waitForRequest('**/server/__data.json*');
	await page.locator('main').getByRole('button', { name: 'Yenile', exact: true }).first().click();
	await asked;
	const nav = await openNav(page);
	await nav.getByRole('link', { name: 'Docker', exact: true }).click();
	await expect(page.locator('h1')).toHaveText('Docker');
	// the old page came back within the time its data takes
	await page.waitForTimeout(1000);
	expect(loads).toEqual([]);
	await expect(page.locator('h1')).toHaveText('Docker');
});

// found 2026-12-25 in backups.e2e.ts: a refresh that started after the click was given up once the
// new page was there, and its answer led back to the page left
test('a refresh that starts after a click does not lead back', async ({ page }) => {
	await page.goto('/server?tab=services');
	// only the first request for each is slow: the page led back to would show at once
	for (const [path, ms] of [
		['/docker', 1500],
		['/server', 4000]
	] as const) {
		let wait: number = ms;
		await page.route(`**${path}/__data.json*`, async (route) => {
			const now = wait;
			wait = 0;
			await new Promise((r) => setTimeout(r, now));
			await route.continue().catch(() => undefined);
		});
	}
	const opening = page.waitForRequest('**/docker/__data.json*');
	const nav = await openNav(page);
	await nav.getByRole('link', { name: 'Docker', exact: true }).click();
	await opening;
	const asked = page.waitForRequest('**/server/__data.json*');
	await page.locator('main').getByRole('button', { name: 'Yenile', exact: true }).first().click();
	await asked;
	await expect(page.locator('h1')).toHaveText('Docker');
	await page.waitForTimeout(1500);
	await expect(page.locator('h1')).toHaveText('Docker');
	expect(new URL(page.url()).pathname).toBe('/docker');
});

// found 2026-12-25 in WebKit: a refresh cut by a reload was an error, and loaded the old page
test('a page loaded anew while it refreshes is no error @phone', async ({ page }) => {
	await page.goto('/server?tab=services');
	await page.route('**/server/__data.json*', async (route) => {
		await new Promise((r) => setTimeout(r, 2000));
		await route.continue().catch(() => undefined);
	});
	const asked = page.waitForRequest('**/server/__data.json*');
	await page.locator('main').getByRole('button', { name: 'Yenile', exact: true }).first().click();
	await asked;
	await page.goto('/docker');
	await expect(page.locator('h1')).toHaveText('Docker');
});

// a full disk said only "93 %": nothing led to what filled it
test('the disk tile opens what takes the disk, each part with its page @phone', async ({
	page
}) => {
	await page.goto('/');
	await page.getByTestId('disk-use').click();
	const dialog = page.getByTestId('disk-use-dialog');
	await expect(dialog.getByText('Sistem ve diğer dosyalar', { exact: true })).toBeVisible();
	const part = dialog.locator('[data-part="docker"]');
	// the stand-in says that something in it could not be read
	await expect(part).toContainText(/en az .*GB/);
	await expect(dialog.getByText('okunamayan dosyalar var')).toBeVisible();
	for (const link of await dialog.getByRole('link').all())
		expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(36);
	const box = (await dialog.boundingBox())!;
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
	await part.getByRole('link').click();
	await expect(page).toHaveURL(/\/docker\?tab=settings$/);
	await expect(dialog).toHaveCount(0);
});

test('a record that is not there is said on its list, once', async ({ page }) => {
	for (const list of ['apps', 'sites', 'databases', 'docker']) {
		await page.goto(`/${list}/no-such-record`);
		await expect(page.getByText('Açmak istediğiniz kayıt artık yok')).toBeVisible();
		await expect(page).toHaveURL(new RegExp(`/${list}$`));
	}
});

test('the search gives the focus back where it was opened', async ({ page }) => {
	await page.goto('/sites');
	const from = page.getByRole('searchbox').or(page.getByRole('main').getByRole('link')).first();
	await from.focus();
	await page.keyboard.press('Control+k');
	await expect(page.getByTestId('search-dialog')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByTestId('search-dialog')).toHaveCount(0);
	await expect(from).toBeFocused();
});
