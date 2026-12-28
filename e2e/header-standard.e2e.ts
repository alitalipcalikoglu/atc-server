import { expect, test } from './fixtures';

// The page standard: the page header carries the title and its badges only; every list or
// overview card puts its actions at the end of its title row as buttons of one height in one order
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
		// every header control is an icon button of one size; the one that adds also says what
		const [first = []] = await page.locator('[data-slot=card-action]').evaluateAll((cards) =>
			cards.map((card) =>
				[...card.querySelectorAll('button, a')].map((el) => {
					const { width, height } = el.getBoundingClientRect();
					return {
						label: el.getAttribute('aria-label'),
						text: (el as HTMLElement).innerText.trim(),
						width: Math.round(width),
						height: Math.round(height)
					};
				})
			)
		);
		expect(new Set(first.map((b) => b.height)).size).toBe(1);
		// (by width too on a phone, where its text has no room)
		expect(new Set(first.filter((b) => b.label !== add).map((b) => b.width)).size).toBe(1);
		expect(first.find((b) => b.label === add)?.text).toBe(
			page.viewportSize()!.width < 768 ? '' : add
		);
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
test.describe('pages left while they still load their parts', () => {
	test.use({ requestsFail: true });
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
		// before the title, not at the far end of the line
		expect(link.x + link.width, url).toBeLessThanOrEqual(title.x);
		expect(title.x - link.x - link.width, url).toBeLessThan(24);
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

// regression: "Siteler · Siteler", a tab with the name of its page
test('the title of a page says each name once', async ({ page }) => {
	for (const url of ['/sites', '/apps', '/sites?tab=certificates']) {
		await page.goto(url);
		const parts = (await page.title()).split(' · ');
		expect(new Set(parts).size, parts.join(' · ')).toBe(parts.length);
	}
});

// regression: the edge of a field was as faint as the line of a card (1.2:1)
test('a field can be told from what is around it in both themes', async ({ page, baseURL }) => {
	for (const theme of ['dark', 'light']) {
		await page.context().addCookies([{ name: 'theme', value: theme, url: baseURL! }]);
		await page.goto('/settings');
		for (const field of ['input[data-slot=input]', '[role=combobox]']) {
			const ratio = await page
				.locator(`[data-slot=card] ${field}`)
				.first()
				.evaluate((input) => {
					const canvas = document.createElement('canvas').getContext('2d', {
						willReadFrequently: true
					})!;
					const luminance = (color: string): number => {
						canvas.fillStyle = color;
						canvas.fillRect(0, 0, 1, 1);
						const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => {
							const c = v / 255;
							return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
						}) as [number, number, number];
						return 0.2126 * r + 0.7152 * g + 0.0722 * b;
					};
					const card = input.closest('[data-slot=card]')!;
					const [low, high] = [
						luminance(getComputedStyle(card).backgroundColor),
						luminance(getComputedStyle(input).borderTopColor)
					].sort((a, b) => a - b) as [number, number];
					return (high + 0.05) / (low + 0.05);
				});
			expect(ratio, `${theme} ${field}`).toBeGreaterThanOrEqual(3);
		}
	}
});

// regression: an image named by its digest ran under the button at the end of the row
test(
	'the name of an image wraps before the menu of its row',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.goto('/docker');
		const cell = page.getByTestId('container-row').first().locator('td').first();
		await cell
			.locator('div.wrap-anywhere')
			.first()
			.evaluate(
				(el) => (el.textContent = `registry.example.com/web/nginx@sha256:${'25a0ee'.repeat(11)}`)
			);
		expect(await cell.evaluate((td) => td.scrollWidth - td.clientWidth)).toBeLessThanOrEqual(0);
	}
);
