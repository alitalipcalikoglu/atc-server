import { expect, test } from './fixtures';

// The page standard: the page header carries the title and its badges only; every list or
// overview card puts its actions at the end of its title row as icon buttons in one order
// (search, refresh, add, then the record's verbs). Refresh fetches the page data only.

const PAGES = [
	{ url: '/apps', add: 'Yeni uygulama…' },
	{ url: '/apps?tab=accounts', add: 'Hesap ekle…' },
	{ url: '/sites', add: 'Yeni site…' },
	{ url: '/docker?tab=images', add: 'İmaj çek…' },
	{ url: '/security?tab=users', add: 'Kullanıcı ekle…' }
];

async function headerActionOrder(page: import('@playwright/test').Page): Promise<string[]> {
	return page.evaluate(() => {
		const slot = document.querySelector<HTMLElement>('[data-slot=card-action]');
		if (!slot) return [];
		return [...slot.querySelectorAll<HTMLElement>('input[type=search], button, a')].map(
			(el) => el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? el.tagName
		);
	});
}

for (const { url, add } of PAGES) {
	test(`${url}: no header buttons, card actions ordered search, refresh, add`, async ({ page }) => {
		await page.goto(url);
		await expect(page.locator('h1')).toHaveCount(1);
		// the page header holds no buttons or links besides "back"
		const header = page.getByTestId('page-header');
		await expect(header.getByRole('button')).toHaveCount(0);
		const order = await headerActionOrder(page);
		const refreshAt = order.indexOf('Yenile');
		const addAt = order.indexOf(add);
		expect(refreshAt, `refresh present in ${order.join(' | ')}`).toBeGreaterThanOrEqual(0);
		expect(addAt, `add present in ${order.join(' | ')}`).toBeGreaterThan(refreshAt);
		const searchAt = order.findIndex((o) => o.startsWith('Ara'));
		if (searchAt >= 0) expect(searchAt).toBeLessThan(refreshAt);
		// every header control is an icon button of one size
		const sizes = await page
			.locator('[data-slot=card-action] button, [data-slot=card-action] a')
			.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
		expect(new Set(sizes).size).toBe(1);
	});
}

test('refresh fetches only the page data, never the layout', async ({ page }) => {
	await page.goto('/apps');
	const invalidated: string[] = [];
	const busted: string[] = [];
	page.on('request', (r) => {
		const u = new URL(r.url());
		if (u.pathname.endsWith('__data.json'))
			invalidated.push(u.searchParams.get('x-sveltekit-invalidated') ?? '');
		if (u.pathname === '/api/refresh' && r.method() === 'POST') busted.push(r.postData() ?? '');
	});
	await page.getByRole('button', { name: 'Yenile' }).first().click();
	await expect.poll(() => invalidated.length).toBeGreaterThan(0);
	// one bit per load in the route tree: the layouts stay 0, only the page is 1
	expect(invalidated[0]).toMatch(/^0+1$/);
	// the server caches of the card's scope were dropped before the data was fetched again
	expect(busted).toEqual(['{"scope":"apps"}']);
});

test('detail page verbs sit in the overview card header', async ({ page }) => {
	await page.goto('/docker');
	// the fixture has containers: a list without one is a broken fixture, not a reason to pass
	// without checking anything
	const link = page.getByTestId('container-row').first().getByRole('link').first();
	await expect(link).toBeVisible();
	await link.click();
	await expect(page.locator('h1')).toHaveCount(1);
	await expect(page.getByTestId('page-header').getByRole('button')).toHaveCount(0);
	const card = page.locator('[data-slot=card]').first();
	await expect(card.getByRole('button', { name: 'Yenile' })).toBeVisible();
	await expect(card.getByRole('button', { name: 'Yeniden başlat' })).toBeVisible();
});

// regression: the panel and the settings had no line under their title, unlike the other pages
test('every page of the menu says in a line under its title what it holds', async ({ page }) => {
	for (const url of [
		'/',
		'/server',
		'/sites',
		'/uptime',
		'/mail',
		'/apps',
		'/docker',
		'/store',
		'/databases',
		'/security',
		'/backups',
		'/notifications',
		'/settings'
	]) {
		await page.goto(url);
		await expect(page.getByTestId('page-meta'), url).not.toBeEmpty();
	}
});

// regression: on a phone the link to the document stood on a line of its own under the title, and
// the header was half as high again
test('the link to the document stays beside the title', async ({ page }) => {
	for (const url of [
		'/',
		'/server',
		'/sites',
		'/uptime',
		'/apps',
		'/docker',
		'/store',
		'/databases',
		'/mail',
		'/security',
		'/backups',
		'/notifications',
		'/settings'
	]) {
		await page.goto(url);
		const title = (await page.locator('h1').boundingBox())!;
		const link = (await page.getByTestId('docs-link').boundingBox())!;
		expect(link.y, url).toBeLessThan(title.y + title.height);
		expect(link.x, url).toBeGreaterThan(title.x + title.width);
	}
});

// regression: the scheduled tasks of the server opened the document of the Monitoring page
test('the link opens the document at the tab that is open', async ({ page }) => {
	const link = page.getByTestId('docs-link');
	await page.goto('/server?tab=tasks');
	await expect(link).toHaveAttribute('href', /\/docs\/sunucu\.md#zamanlanmış-görevler$/);
	await page.getByRole('tab', { name: 'VPN' }).click();
	await expect(link).toHaveAttribute('href', /\/docs\/vpn\.md$/);
	await page.goto('/settings?tab=audit');
	await expect(link).toHaveAttribute('href', /\/docs\/ayarlar\.md#denetim-günlüğü$/);
});
