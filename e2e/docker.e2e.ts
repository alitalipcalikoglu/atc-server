import type { Locator, Page, TestInfo } from '@playwright/test';
import { auditActions, noHorizontalOverflow, tabListOverflow } from './auth';
import { expect, ownTest } from './fixtures';

// The Docker pages run on the in-process fake engine (ATC_E2E_FAKE_STATS=1) that every test file and
// both Playwright projects share. Flows that change it (stop, delete, prune, pull) therefore run on
// the desktop project only, in file order; the phone project reads and checks the layout.

const isPhone = (t: TestInfo) => t.project.name === 'phone';
const row = (page: Page, testid: string, name: string) =>
	page.locator(`[data-testid="${testid}"][data-name="${name}"]`);

async function expectNoOverflow(page: Page): Promise<void> {
	const o = await noHorizontalOverflow(page);
	expect(o.scroll, 'no horizontal scroll').toBeLessThanOrEqual(o.client);
}

async function rowMenu(r: Locator, item: string): Promise<void> {
	await r.getByRole('button', { name: /için işlemler$/ }).click();
	await r.page().getByRole('menuitem', { name: item, exact: true }).click();
}

ownTest.describe.configure({ mode: 'serial' });

ownTest('the docker pages open right after sign-in without a second code', async ({ own }) => {
	await own.page.goto('/docker');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
	await own.page.goto('/docker/anything');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
});

ownTest('installs docker from the empty state through a job', async ({ own, baseURL }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	// the cookie hides the engine for this browser only
	await page.context().addCookies([{ name: 'atc_e2e_docker', value: 'off', url: baseURL! }]);
	await page.goto('/docker');
	await expect(page.locator('h1')).toHaveText('Docker');
	const card = page.getByTestId('docker-install');
	await expect(card).toContainText('Docker kurulu değil');
	await expect(card).toContainText('resmi apt deposu');
	await expect(card).toContainText('127.0.0.1');
	await expect(card).toContainText('atc adlı köprü ağı');
	await expectNoOverflow(page);

	await page.getByRole('button', { name: "Docker'ı kur…" }).click();
	const confirm = page.getByRole('dialog');
	await expect(confirm).toContainText('Mevcut servisler ve dosyalar değişmez');
	await confirm.getByRole('button', { name: "Docker'ı kur", exact: true }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('docker 29.10.2 installed');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat' }).click();

	// the closed job stays reachable from the background-job tray in the corner
	const tray = page.getByTestId('job-tray');
	await expect(tray).toBeVisible();
	await tray.getByRole('button', { name: 'Arka plan işleri' }).click();
	const row = page.getByTestId('job-row').filter({ hasText: 'Docker kurulumu' });
	await expect(row).toContainText('Tamamlandı');
	await row.getByRole('button', { name: 'Günlük…' }).click();
	await expect(page.getByTestId('job-dialog')).toContainText('docker 29.10.2 installed');
	await page.getByTestId('job-dialog').getByRole('button', { name: 'Kapat' }).click();

	// the reload after the job shows the tabs
	await expect(page.getByRole('tab', { name: 'Kapsayıcılar' })).toBeVisible();
	expect(await tabListOverflow(page)).toEqual({ fits: true, scrollbar: false });
	await expect(page.getByTestId('docker-install')).toHaveCount(0);
	expect(auditActions()).toContain('docker.install');
});

ownTest('lists containers with state, ports and the managed label', async ({ own }) => {
	const { page } = own;
	await page.goto('/docker');
	await expect(page.locator('h1')).toHaveText('Docker');
	await expect(page.locator('h1')).toHaveCount(1);
	const pg = row(page, 'container-row', 'atc-pg');
	await expect(pg).toContainText('postgres:18');
	await expect(pg).toContainText('5432→5432');
	await expect(pg).toContainText('Panel yönetiyor');
	await expect(pg.getByTestId('container-state')).toHaveAttribute('data-state', 'running');
	await expect(row(page, 'container-row', 'legacy-web')).toBeVisible();
	await expectNoOverflow(page);

	// a managed database container is managed from the Databases page, never deleted here
	await pg.getByRole('button', { name: /için işlemler$/ }).click();
	await expect(page.getByRole('menuitem', { name: 'Veritabanlarında yönet' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Sil', exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
});

ownTest('stops and starts a container through a confirm', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	await page.goto('/docker');
	const web = row(page, 'container-row', 'e2e-web');
	await expect(web.getByTestId('container-state')).toHaveAttribute('data-state', 'running');

	await rowMenu(web, 'Durdur…');
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('hiçbir isteğe yanıt vermez');
	await confirm.getByRole('button', { name: 'Durdur', exact: true }).click();
	await expect(page.getByText('e2e-web durduruldu')).toBeVisible();
	await expect(web.getByTestId('container-state')).toHaveAttribute('data-state', 'exited');

	await rowMenu(web, 'Başlat…');
	await page.getByRole('dialog').getByRole('button', { name: 'Başlat', exact: true }).click();
	await expect(web.getByTestId('container-state')).toHaveAttribute('data-state', 'running');
	expect(auditActions()).toEqual(
		expect.arrayContaining(['docker.container.stop', 'docker.container.start'])
	);
});

ownTest('shows a container, its overview and its logs with a live stream', async ({ own }) => {
	const { page } = own;
	await page.goto('/docker');
	await row(page, 'container-row', 'atc-pg').getByRole('link', { name: 'atc-pg' }).click();
	await expect(page).toHaveURL(/\/docker\/c0ffee000001$/);
	await expect(page.locator('h1')).toHaveText('atc-pg');
	await expect(page.getByText('unless-stopped')).toBeVisible();
	await expect(page.getByText('atc-pg-data → /var/lib/postgresql')).toBeVisible();
	// environment values never reach the page
	await expect(page.getByText('POSTGRES_PASSWORD')).toHaveCount(0);
	await expectNoOverflow(page);

	await page.getByRole('tab', { name: 'Günlükler' }).click();
	await expect(page).toHaveURL(/tab=logs/);
	await expect(page.getByTestId('log-view')).toContainText('database system is ready');
	await expect(page.getByTestId('log-view')).toContainText('checkpoint starting');
	await expectNoOverflow(page);

	await page.getByRole('switch', { name: 'Canlı akış' }).click();
	await expect(page.getByTestId('log-view')).toContainText('tick 1');
	await expectNoOverflow(page);
});

ownTest('pulls an image as a job and deletes an unused one', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	await page.goto('/docker?tab=images');
	await expect(page.locator('h1')).toHaveText('Docker');
	await expect(row(page, 'image-row', 'postgres:18')).toContainText('Kullanımda');
	await expect(
		row(page, 'image-row', 'postgres:18').getByRole('button', { name: /imajını sil$/ })
	).toBeDisabled();

	await page.getByRole('button', { name: 'İmaj çek…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('İmaj adı').fill('not a valid;image');
	await dialog.getByRole('button', { name: 'İmajı çek' }).click();
	await expect(dialog.getByText('Geçerli bir imaj adı girin.')).toBeVisible();
	await expect(dialog.getByLabel('İmaj adı')).toHaveValue('not a valid;image');
	await dialog.getByLabel('İmaj adı').fill('alpine:3.22');
	await dialog.getByRole('button', { name: 'İmajı çek' }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Pulling alpine:3.22');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat' }).click();
	await expect(row(page, 'image-row', 'alpine:3.22')).toBeVisible();

	await row(page, 'image-row', 'busybox:1.37')
		.getByRole('button', { name: /imajını sil$/ })
		.click();
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('hiçbir kapsayıcı bu imajı kullanmıyor');
	await confirm.getByRole('button', { name: 'İmajı sil' }).click();
	await expect(page.getByText('busybox:1.37 silindi')).toBeVisible();
	await expect(row(page, 'image-row', 'busybox:1.37')).toHaveCount(0);
});

ownTest('deletes an unused volume and a stopped container with a confirm', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	await page.goto('/docker?tab=volumes');
	await expect(row(page, 'volume-row', 'atc-pg-data')).toContainText('Kullanımda');
	await row(page, 'volume-row', 'e2e-unused')
		.getByRole('button', { name: /birimini sil$/ })
		.click();
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('kalıcı olarak silinir');
	await confirm.getByRole('button', { name: 'Birimi sil' }).click();
	await expect(page.getByText('e2e-unused silindi')).toBeVisible();
	await expect(row(page, 'volume-row', 'e2e-unused')).toHaveCount(0);

	await page.goto('/docker');
	await rowMenu(row(page, 'container-row', 'e2e-trash'), 'Sil');
	const remove = page.getByRole('alertdialog');
	await expect(remove).toContainText('nginx:1.27 imajı ve adlandırılmış birimler korunur');
	await remove.getByRole('button', { name: 'Kapsayıcıyı sil' }).click();
	await expect(page.getByText('e2e-trash silindi')).toBeVisible();
	await expect(row(page, 'container-row', 'e2e-trash')).toHaveCount(0);
});

ownTest(
	'shows the daemon and cleans up with an impact confirm and a result toast',
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'shared fake engine state');
		const { page } = own;
		await page.goto('/docker?tab=settings');
		await expect(page.getByTestId('daemon-status')).toContainText('Çalışıyor');
		await expect(page.getByText('29.10.2')).toBeVisible();
		await expect(page.getByText('1.57')).toBeVisible();
		await expectNoOverflow(page);

		await page.getByRole('button', { name: 'Temizle…' }).first().click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('Etiketsiz 1 imaj silinir');
		await confirm.getByRole('combobox').click();
		await page.getByRole('option', { name: 'Durmuş kapsayıcılar' }).click();
		await expect(confirm).toContainText('panelin yönettiği veritabanı kapsayıcısı');
		await confirm.getByRole('combobox').click();
		await page.getByRole('option', { name: 'Etiketsiz imajlar' }).click();
		await confirm.getByRole('button', { name: 'Temizle', exact: true }).click();
		await expect(page.getByText(/Temizlendi: 1 öğe silindi, 86 MB yer açıldı/)).toBeVisible();
		expect(auditActions()).toContain('docker.prune');
	}
);

ownTest('every docker tab fits the screen without sideways scrolling', async ({ own }) => {
	const { page } = own;
	for (const tab of ['containers', 'images', 'volumes', 'settings']) {
		await page.goto(`/docker?tab=${tab}`);
		await expect(page.locator('h1')).toHaveCount(1);
		await expectNoOverflow(page);
	}
	await page.goto('/docker/c0ffee000001?tab=logs');
	await expect(page.locator('h1')).toHaveCount(1);
	await expectNoOverflow(page);
});
