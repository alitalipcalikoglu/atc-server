import { rmSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { noHorizontalOverflow } from './auth';
import { CADDY_DOWN_FILE } from './fake-agent';
import { expect, openNav, ownTest, test, openPage } from './fixtures';

// The web server runs with ATC_E2E_FAKE_STATS=1: services, processes, journal and apt are the
// deterministic fakes of src/lib/server/host/system-fake.ts (shared by both projects, so tests that
// mutate fake state run on the desktop project only and restore what they changed).

const row = (page: Page, unit: string) => page.locator(`[data-unit="${unit}"]`);

async function pick(page: Page, unit: string, item: string): Promise<void> {
	await row(page, unit)
		.getByRole('button', { name: `${unit} için işlemler` })
		.click();
	await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test(
	'services table renders and the filter and scope narrow it',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.goto('/server?tab=services');
		await expect(page.locator('h1')).toHaveText('Sunucu');
		await expect(page).toHaveTitle('Servisler · Sunucu · ATC Server');
		// not the mail program: the mail test, running beside this one, switches it off
		const rows = page.locator('[data-testid="service-row"]:not([data-unit="postfix.service"])');
		await expect(rows).toHaveCount(8);
		await expect(row(page, 'caddy.service')).toContainText('Çalışıyor');
		await expect(row(page, 'backup-nightly.service')).toContainText('Başarısız');

		await page.getByRole('searchbox', { name: 'Servis ara' }).fill('caddy');
		await expect(rows).toHaveCount(1);
		await page.getByRole('searchbox', { name: 'Servis ara' }).fill('');
		await page.getByRole('radio', { name: 'Çalışanlar' }).click();
		await expect(rows).toHaveCount(5);
		await expect(row(page, 'rsync.service')).toHaveCount(0);
		await page.getByRole('radio', { name: 'Çalışmayanlar' }).click();
		await expect(rows).toHaveCount(3);
		await expect(row(page, 'backup-nightly.service')).toContainText('Başarısız');
		await expect(row(page, 'rsync.service')).toBeVisible();
		await expect(row(page, 'caddy.service')).toHaveCount(0);
		await page.getByRole('radio', { name: 'Tümü' }).click();
		await expect(rows).toHaveCount(8);

		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
	}
);

test('protected units offer no stop or disable action', async ({ page }) => {
	await page.goto('/server?tab=services');
	await row(page, 'atc-agent.service')
		.getByRole('button', { name: 'atc-agent.service için işlemler' })
		.click();
	await expect(page.getByRole('menuitem', { name: 'Yeniden başlat…' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Durdur…' })).toHaveCount(0);
	await expect(page.getByRole('menuitem', { name: 'Açılışta başlatma…' })).toHaveCount(0);
});

ownTest('restart asks for confirmation, then shows a toast', async ({ own }) => {
	const { page } = own;
	await page.goto('/server?tab=services');
	await pick(page, 'caddy.service', 'Yeniden başlat…');
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('caddy.service yeniden başlatılsın mı?');
	await dialog.getByRole('button', { name: 'Yeniden başlat' }).click();
	await expect(page.getByText('caddy.service yeniden başlatıldı')).toBeVisible();
});

ownTest('stop and start flip the service state', { tag: '@phone' }, async ({ own }, testInfo) => {
	ownTest.skip(testInfo.project.name !== 'desktop', 'mutates shared fake state');
	const { page } = own;
	await page.goto('/server?tab=services');
	await pick(page, 'cron.service', 'Durdur…');
	await page.getByRole('alertdialog').getByRole('button', { name: 'Durdur' }).click();
	await expect(row(page, 'cron.service')).toContainText('Durdu');
	await pick(page, 'cron.service', 'Başlat');
	await expect(row(page, 'cron.service')).toContainText('Çalışıyor');
});

test(
	'service detail shows the fields and the unit journal',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.goto('/server?tab=services');
		await page.getByRole('link', { name: 'caddy.service' }).click();
		await expect(page).toHaveURL(/\/services\/caddy\.service$/);
		await expect(page.locator('h1')).toHaveText('caddy.service');
		await expect(page.getByText('Ana süreç (PID)')).toBeVisible();
		await expect(page.getByText('/etc/systemd/system/caddy.service')).toBeVisible();
		// Restart stands beside the menu; the menu holds the rest.
		await expect(page.getByRole('button', { name: 'Yeniden başlat…' })).toBeVisible();
		await page.getByRole('button', { name: 'caddy.service için işlemler' }).click();
		await expect(page.getByRole('menuitem', { name: 'Yeniden başlat…' })).toHaveCount(0);
		await expect(page.getByRole('menuitem', { name: 'Durdur…' })).toBeVisible();
		await page.keyboard.press('Escape');
		const rows = page.getByTestId('log-row');
		const before = await rows.count();
		expect(before).toBeGreaterThan(10);
		// regression: every line of a long log was laid out and painted; lines out of
		// view are skipped by the browser now
		expect(await rows.first().evaluate((el) => getComputedStyle(el).contentVisibility)).toBe(
			'auto'
		);
		// the unit's journal follows live here, with the Services › Journal part itself
		await page.getByRole('switch', { name: 'Canlı akış' }).click();
		await expect(page.getByText('Canlı', { exact: true })).toBeVisible();
		await expect.poll(() => rows.count(), { timeout: 10_000 }).toBeGreaterThan(before);
		await expect(rows.last()).toContainText('live entry');
		await page.getByRole('switch', { name: 'Canlı akış' }).click();
		await page.getByRole('link', { name: 'Günlükte aç' }).click();
		await expect(page).toHaveURL(/tab=journal&unit=caddy\.service/);
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
	}
);

test(
	'an unknown unit is a 404 that keeps the navigation, in the panel language',
	{ tag: '@phone' },
	async ({ page }) => {
		const res = await page.goto('/server/services/nope.service');
		expect(res?.status()).toBe(404);
		const error = page.getByTestId('error-page');
		await expect(error.getByRole('heading', { name: 'Sayfa bulunamadı' })).toBeVisible();
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
		await error.getByRole('link', { name: 'Panele dön' }).click();
		await expect(page).toHaveURL(/\/$/);
		// an address no page has: the same text
		expect((await page.goto('/no-such-page'))?.status()).toBe(404);
		await expect(page.getByRole('heading', { name: 'Sayfa bulunamadı' })).toBeVisible();
	}
);

test(
	'processes tab sorts by any column through the URL and shows the full command on request',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.goto('/server?tab=services&view=processes');
		const rows = page.getByTestId('process-row');
		await expect(rows).toHaveCount(8);
		await expect(rows.first()).toHaveAttribute('data-command', 'ffmpeg');
		await expect(page.locator('th[aria-sort="descending"]')).toContainText('İşlemci');
		// the active column flips its order; another column starts with its natural order
		await page.getByRole('link', { name: 'İşlemci' }).click();
		await expect(page).toHaveURL(/sort=cpu&order=asc/);
		await expect(rows.first()).toHaveAttribute('data-command', 'cron');
		await expect(page.locator('th[aria-sort="ascending"]')).toContainText('İşlemci');
		await page.getByRole('link', { name: 'PID' }).click();
		await expect(page).toHaveURL(/sort=pid&order=asc/);
		const pids = (await rows.locator('td:first-child').allInnerTexts()).map(Number);
		expect(pids).toEqual([...pids].sort((a, b) => a - b));

		// long commands are cut to ten characters; the cell opens the full line in a dialog
		const row = page.locator('[data-testid="process-row"][data-command="atc-agent-worker"]');
		await expect(row).toHaveCount(1);
		const cell = row.getByTestId('process-command-cell');
		await expect(cell).toHaveText('atc-agent-…');
		await cell.click();
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByTestId('process-command')).toContainText(
			'atc-agent-worker node /opt/atc/agent/index.js'
		);
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);

		// the header search narrows by command, user or pid
		await page.getByRole('searchbox', { name: 'Süreç ara' }).fill('atc-agent-worker');
		await expect(rows).toHaveCount(1);
		await page.getByRole('searchbox', { name: 'Süreç ara' }).fill('');
		await page.getByRole('button', { name: 'Yenile' }).click();
		await expect(rows).toHaveCount(8);
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
	}
);

test('terminate opens a confirm dialog that can be cancelled', async ({ page }) => {
	await page.goto('/server?tab=services&view=processes');
	await page.getByRole('button', { name: '3012 için işlemler' }).click();
	await page.getByRole('menuitem', { name: 'Sonlandır…', exact: true }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('ffmpeg (3012) sonlandırılsın mı?');
	await dialog.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByTestId('process-row')).toHaveCount(8);
});

test(
	'journal tab filters by unit and priority and tints errors',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.goto('/server?tab=journal');
		const rows = page.getByTestId('log-row');
		await expect(rows).toHaveCount(100);
		// user request: the journal is a tab of the Server page, after Services and before Settings,
		// and no longer a part of Services
		const tabs = page.getByRole('tablist').first().getByRole('tab');
		await expect(tabs).toHaveText([
			'Genel bakış',
			'Diskler',
			'Zamanlanmış görevler',
			'VPN',
			'Servisler',
			'Günlük',
			'Ayarlar'
		]);
		await expect(page.getByRole('tab', { name: 'Günlük' })).toHaveAttribute(
			'aria-selected',
			'true'
		);
		await page.getByRole('textbox', { name: 'Servis' }).fill('ssh.service');
		await page.getByRole('button', { name: 'Uygula', exact: true }).click();
		await expect(page).toHaveURL(/unit=ssh\.service/);
		await expect(rows).toHaveCount(75);

		// the whole journal can be cleared from the header; the confirm names its size
		await page.getByRole('button', { name: 'Günlüğü temizle…' }).click();
		const clear = page.getByRole('alertdialog');
		await expect(clear).toContainText('48 MB');
		await clear.getByRole('button', { name: 'Temizle', exact: true }).click();
		await expect(clear).toHaveCount(0);
		await expect(page.getByText('Günlük temizlendi, 1.0 MB boşaltıldı')).toBeVisible();

		await page.goto('/server?tab=journal&priority=3&lines=2000');
		await expect(rows.first()).toBeVisible();
		const errors = await rows.count();
		expect(errors).toBeGreaterThan(0);
		expect(errors).toBeLessThan(40);
		await expect(rows.first().locator('strong')).toHaveText('Hata');
		await expect(rows.first()).toHaveClass(/text-destructive/);
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
	}
);

test('journal live toggle appends new entries', async ({ page }) => {
	await page.goto('/server?tab=journal&unit=cron.service');
	const rows = page.getByTestId('log-row');
	const before = await rows.count();
	await page.getByRole('switch', { name: 'Canlı akış' }).click();
	await expect(page.getByText('Canlı', { exact: true })).toBeVisible();
	await expect.poll(() => rows.count(), { timeout: 10_000 }).toBeGreaterThan(before);
	await expect(rows.last()).toContainText('live entry');
	await page.getByRole('switch', { name: 'Canlı akış' }).click();
	await expect(page.getByText('Canlı', { exact: true })).toBeHidden();
	// a line that had come before the click may still be drawn
	await page.waitForTimeout(300);
	const stopped = await rows.count();
	await page.waitForTimeout(2200);
	expect(await rows.count()).toBe(stopped);
});

test('updates tab lists the packages with the security badge', async ({ page }) => {
	await page.goto('/server?tab=services&view=updates');
	await expect(page.getByTestId('package-row')).toHaveCount(4);
	await expect(page.getByTestId('package-row').first()).toContainText('openssl');
	await expect(page.getByTestId('package-row').first()).toContainText('Güvenlik');
	await expect(page.getByTestId('package-row').getByText('Güvenlik')).toHaveCount(1);
	await expect(page.getByTestId('reboot-required')).toBeVisible();
});

ownTest(
	'upgrade runs as a job and streams its output to completion',
	{ tag: '@phone' },
	async ({ own }, testInfo) => {
		ownTest.skip(testInfo.project.name !== 'desktop', 'one apt job at a time on shared fake state');
		const { page } = own;
		await page.goto('/server?tab=services&view=updates');
		await page.getByRole('button', { name: 'Tümünü yükselt…' }).click();
		const dialog = page.getByRole('alertdialog');
		await expect(dialog).toContainText('4 paket yükseltilir');
		await dialog.getByRole('button', { name: 'Yükselt' }).click();
		const job = page.getByTestId('upgrade-job');
		await expect(job).toBeVisible();
		await expect(
			job.getByTestId('log-row').filter({ hasText: 'Setting up openssl' })
		).toBeVisible();
		await expect(job.getByText('Tamamlandı', { exact: true })).toBeVisible();
		await expect(job).toContainText('Yükseltme tamamlandı: 4 paket yükseltildi.');
		expect(await job.getByTestId('log-row').count()).toBeGreaterThanOrEqual(5);
		// the output sits above the pending updates
		const outputTop = (await job.boundingBox())!.y;
		const listTop = (await page
			.getByRole('heading', { name: 'Bekleyen güncellemeler' })
			.boundingBox())!.y;
		expect(outputTop).toBeLessThan(listTop);
	}
);

test('reboot confirm opens and cancels without rebooting', async ({ page }) => {
	await page.goto('/server?tab=services&view=updates');
	await page.getByRole('button', { name: 'Sunucuyu yeniden başlat…' }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('Sunucu yeniden başlatılsın mı?');
	await dialog.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByTestId('rebooting')).toHaveCount(0);
});

test('home shows the pending updates and opens the updates part in a dialog', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByTestId('home-updates')).toContainText(
		'Güncellemeler: 4 paket (1 güvenlik)'
	);
	// regression: the card said the system was up to date while the server waited for a restart
	await expect(page.getByTestId('home-updates')).toContainText('Yeniden başlatma gerekli');
	await page.getByRole('button', { name: 'Güncellemeleri aç…' }).click();
	// the Services › Updates part itself: its package list and its upgrade button
	const dialog = page.getByTestId('updates-dialog');
	await expect(dialog.getByRole('heading', { name: 'Bekleyen güncellemeler' })).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Tümünü yükselt…' })).toBeVisible();
	await expect(page).toHaveURL(/\/$/);
});

test(
	'the services are a tab of the server page, with their own tabs',
	{
		tag: '@phone'
	},
	async ({ page }) => {
		await page.goto('/');
		const nav = await openNav(page);
		await expect(nav.getByRole('link', { name: 'Servisler', exact: true })).toHaveCount(0);
		await nav.getByRole('link', { name: 'Sunucu', exact: true }).click();
		const tabs = page.getByRole('tablist').first();
		await expect(tabs.getByRole('tab', { name: 'Ayarlar', exact: true })).toBeVisible();
		expect((await tabs.getByRole('tab').allTextContents()).map((s) => s.trim()).slice(-3)).toEqual([
			'Servisler',
			'Günlük',
			'Ayarlar'
		]);
		await tabs.getByRole('tab', { name: 'Servisler', exact: true }).click();
		const views = page.getByRole('tablist').nth(1);
		// the journal is a tab of the server page, not a view of the services
		await expect(views.getByRole('tab')).toHaveText([
			'Servisler',
			'Süreçler',
			'Paket güncellemeleri'
		]);
		await views.getByRole('tab', { name: 'Süreçler' }).click();
		await expect(page).toHaveURL(/\/server\?tab=services&view=processes$/);
		await expect(page.getByTestId('process-row').first()).toBeVisible();
		await expect(page).toHaveTitle('Süreçler · Servisler · Sunucu · ATC Server');
	}
);

test('stream endpoints validate their input', async ({ request }) => {
	expect((await request.get('/api/journal/stream?priority=9')).status()).toBe(400);
	expect((await request.get('/api/journal/stream?unit=bad%20unit')).status()).toBe(400);
	expect((await request.get('/api/jobs/not-a-job/stream')).status()).toBe(400);
});

test('the hidden action form of the services list takes no space', async ({ page }) => {
	await page.goto('/server?tab=services');
	const form = page.locator('form[action$="/action"]');
	await expect(form).toHaveCount(1);
	await expect(form).toBeHidden();
	expect(await form.evaluate((el) => getComputedStyle(el).display)).toBe('none');
});

test("the panel home starts a stopped Caddy in a dialog with the service page's parts", async ({
	page
}, t) => {
	test.skip(t.project.name === 'phone', 'shared fake host state');
	writeFileSync(CADDY_DOWN_FILE, '');
	try {
		await page.goto('/');
		// the home caches Caddy's state: the setup card's refresh asks again
		await page.getByTestId('home-footprint').getByRole('button', { name: 'Yenile' }).click();
		const row = page.locator('[data-testid="setup-check"][data-id="caddy"]');
		await expect(row).toHaveAttribute('data-state', 'error');
		await row.getByRole('button', { name: 'Ayarla: Web sunucusu (Caddy)' }).click();
		const dialog = page.getByTestId('service-dialog');
		await expect(dialog.getByRole('heading', { name: 'caddy.service' })).toBeVisible();
		await expect(dialog).toContainText('Caddy web server');
		await expect(dialog.getByRole('link', { name: 'Servis sayfasını aç' })).toHaveAttribute(
			'href',
			'/server/services/caddy.service'
		);
		// the same verbs as the service page: restart asks first
		await dialog.getByRole('button', { name: 'Yeniden başlat…' }).click();
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Yeniden başlat', exact: true })
			.click();
		await expect(page.getByText('caddy.service yeniden başlatıldı')).toBeVisible();
		await expect(page).toHaveURL(/\/$/);
	} finally {
		rmSync(CADDY_DOWN_FILE, { force: true });
	}
});

// regression: a unit that started and failed a moment later kept "Çalışıyor" until a reload
ownTest(
	'a unit that fails after its start shows it at once, without reloading the page data',
	async ({ own }, testInfo) => {
		ownTest.skip(testInfo.project.name !== 'desktop', 'mutates shared fake state');
		const { page } = own;
		await page.goto('/server/services/flaky.service');
		const header = page.getByTestId('page-header');
		await expect(header).toContainText('Durdu');
		const reads: string[] = [];
		page.on('request', (r) => {
			if (r.url().includes('__data.json')) reads.push(r.url());
		});
		// the start action refreshes the page once itself; the live status can show before it returns
		const ownRefresh = page.waitForResponse((r) => r.url().includes('__data.json'));
		const menu = page.getByRole('button', { name: 'flaky.service için işlemler' });
		const start = page.getByRole('button', { name: 'Başlat', exact: true });
		if (await start.count()) await start.first().click();
		else {
			await menu.click();
			await page.getByRole('menuitem', { name: 'Başlat', exact: true }).click();
		}
		await expect(header).toContainText('Çalışıyor');
		await ownRefresh;
		const afterStart = reads.length;
		// the failure comes from the server's own stream: no request, no reload
		await expect(header).toContainText('Başarısız', { timeout: 10_000 });
		expect(reads.length).toBe(afterStart);
	}
);

ownTest(
	"another tab's change shows on an open list without a reload",
	async ({ own }, testInfo) => {
		ownTest.skip(testInfo.project.name !== 'desktop', 'mutates shared fake state');
		const { page } = own;
		const other = await openPage(page.context());
		await other.goto('/server?tab=services');
		await expect(row(other, 'rsync.service')).toContainText('Durdu');
		await page.goto('/server?tab=services');
		await pick(page, 'rsync.service', 'Başlat');
		await expect(row(page, 'rsync.service')).toContainText('Çalışıyor');
		await expect(row(other, 'rsync.service')).toContainText('Çalışıyor');
		await pick(page, 'rsync.service', 'Durdur…');
		await page.getByRole('alertdialog').getByRole('button', { name: 'Durdur' }).click();
		await expect(row(other, 'rsync.service')).toContainText('Durdu');
		await other.close();
	}
);
