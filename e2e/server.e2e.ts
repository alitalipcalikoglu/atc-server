import { expect, test } from './fixtures';

// The Playwright web server runs with ATC_E2E_FAKE_STATS=1 (no agent socket exists in the test env).

test('server page renders with one h1, a title and no horizontal overflow', async ({ page }) => {
	await page.goto('/server');
	await expect(page.locator('h1')).toHaveCount(1);
	await expect(page.locator('h1')).toHaveText('Sunucu');
	await expect(page).toHaveTitle('Sunucu · ATC Server');
	await expect(page.getByRole('heading', { name: 'Sistem', level: 2 })).toBeVisible();
	await expect(page.getByText('atc-demo')).toBeVisible();
	const overflow = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth
	}));
	expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
});

test('sidebar item Sunucu opens the page', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('link', { name: 'Sunucu ayrıntıları' }).click();
	await expect(page).toHaveURL(/\/server$/);
	await expect(page.locator('h1')).toHaveText('Sunucu');
});

test('tabs switch through the URL', async ({ page }) => {
	await page.goto('/server');
	await expect(page.getByRole('tab', { name: 'Genel bakış' })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	await page.getByRole('tab', { name: 'Diskler' }).click();
	await expect(page).toHaveURL(/tab=disks/);
	await expect(page.getByRole('tabpanel')).toContainText('Bağlı diskler');
	await page.goBack();
	await expect(page).not.toHaveURL(/tab=disks/);
	await expect(page.getByRole('tab', { name: 'Genel bakış' })).toHaveAttribute(
		'aria-selected',
		'true'
	);
});

test('range selector changes the URL and re-renders the charts', async ({ page }) => {
	await page.goto('/server');
	const charts = page.getByTestId('metric-chart');
	await expect(charts).toHaveCount(4);
	await expect(charts.first().locator('svg.lc-layout-svg')).toBeVisible();
	const before = await charts.first().getAttribute('data-points');
	expect(Number(before)).toBeGreaterThan(0);

	const group = page.getByRole('group', { name: 'Zaman aralığı' });
	await group.getByRole('radio', { name: '7 gün' }).click();
	await expect(page).toHaveURL(/range=7d/);
	await expect(group.getByRole('radio', { name: '7 gün' })).toHaveAttribute('aria-checked', 'true');
	// the 7 d history has a fixed 60 points while the 1 h view keeps growing with live samples
	await expect(charts.first()).toHaveAttribute('data-points', '60');
	await expect(charts.first().locator('svg.lc-layout-svg')).toBeVisible();
});

test('live tiles update from the stream within 10 seconds', async ({ page }) => {
	await page.goto('/server');
	const uptime = page.getByText('Çalışma süresi').locator('xpath=following-sibling::div[1]');
	const cpu = page
		.getByText('İşlemci', { exact: true })
		.first()
		.locator('xpath=following-sibling::div[1]');
	await expect(page.getByText('Canlı', { exact: true })).toBeVisible();
	const first = await cpu.innerText();
	const processes = page
		.getByText('Süreçler', { exact: true })
		.locator('xpath=following-sibling::div[1]');
	const firstProcesses = await processes.innerText();
	await expect
		.poll(async () => `${await cpu.innerText()}|${await processes.innerText()}`, {
			timeout: 10_000
		})
		.not.toBe(`${first}|${firstProcesses}`);
	await expect(uptime).not.toHaveText('—');
});

test('disks tab lists the disks with usage and a phone-friendly layout', async ({ page }) => {
	await page.goto('/server?tab=disks');
	const rows = page.getByTestId('disk-row');
	await expect(rows).toHaveCount(3);
	await expect(rows.first()).toContainText('/');
	await expect(rows.nth(2)).toContainText('/srv/data');
	await expect(rows.nth(2)).toContainText('93%');
	await expect(page.getByRole('progressbar')).toHaveCount(3);
	const overflow = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth
	}));
	expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
});

test('home shows the agent as connected and no agent alert', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByText('Bağlı', { exact: true })).toBeVisible();
	await expect(page.getByTestId('agent-down')).toHaveCount(0);
});

test('history endpoint validates the range', async ({ request }) => {
	const ok = await request.get('/api/stats/history?range=24h');
	expect(ok.status()).toBe(200);
	expect(((await ok.json()) as { points: unknown[] }).points.length).toBeGreaterThan(0);
	expect((await request.get('/api/stats/history?range=bogus')).status()).toBe(400);
});
