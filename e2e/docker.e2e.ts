import type { Locator, Page } from '@playwright/test';
import { auditActions, sideBySide, tabListOverflow, withDb } from './auth';
import {
	expect,
	ownTest,
	whenStill,
	expectNoOverflow,
	rowMenu,
	isPhone,
	openPage,
	plainGit
} from './fixtures';

// The Docker pages run on the in-process fake engine (ATC_E2E_FAKE_STATS=1) that every test file and
// both Playwright projects share. Flows that change it (stop, delete, prune, pull) therefore run on
// the desktop project only, in file order; the phone project reads and checks the layout.

const row = (page: Page, testid: string, name: string) =>
	page.locator(`[data-testid="${testid}"][data-name="${name}"]`);

/**
 * Puts a compose document into the YAML editor through its form field (the editor mirrors the
 * value); Chromium's own contenteditable text insertion wraps pasted text in styled spans the CSP
 * reports, which is browser noise and not what the test is about.
 */
async function setCompose(dialog: Locator, text: string): Promise<void> {
	await dialog.locator('[data-testid=code-editor][data-ready=true]').waitFor();
	await dialog.locator('textarea[name=compose]').evaluate((el, v) => {
		(el as HTMLTextAreaElement).value = v;
		el.dispatchEvent(new Event('input', { bubbles: true }));
	}, text);
	await expect(dialog.getByLabel('Compose dosyası')).toContainText(text.trim().split('\n')[0]);
}

// One after another: they share one stand-in of the server (or one row of the database), and a later
// test starts from what the one before it left.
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
	await expect(card).toContainText('resmi paket deposu');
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
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();

	// the closed job stays reachable from the background-job tray in the corner
	const tray = page.getByTestId('job-tray');
	await expect(tray).toBeVisible();
	await tray.getByRole('button', { name: 'Arka plan işleri' }).click();
	const row = page.getByTestId('job-row').filter({ hasText: 'Docker kurulumu' });
	await expect(row).toContainText('Tamamlandı');
	await row.click();
	const jobs = page.getByTestId('jobs-window');
	await expect(jobs.getByTestId('job-detail')).toContainText('docker 29.10.2 installed');
	// large on a desktop, the whole screen on a phone
	const [box, view] = [(await jobs.boundingBox())!, page.viewportSize()!];
	expect(box.width).toBeGreaterThanOrEqual(view.width < 640 ? view.width : view.width * 0.9);
	expect(box.height).toBeGreaterThan(view.height * (view.width < 640 ? 0.99 : 0.6));
	await jobs.getByRole('button', { name: 'Pencereyi kapat' }).click();

	// the reload after the job shows the tabs
	await expect(page.getByRole('tab', { name: 'Kapsayıcılar' })).toBeVisible();
	expect(await tabListOverflow(page)).toEqual({ fits: true, scrollbar: false });
	await expect(page.getByTestId('docker-install')).toHaveCount(0);
	expect(auditActions()).toContain('docker.install');
});

// found on a new server 2026-12-25: the store offered its apps without a word about Docker, and an
// install ended in "the server cannot be reached"
ownTest('the store says that Docker is missing and sets it up', async ({ own, baseURL }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	await page.goto('/store');
	const install = page.getByTestId('store-install').first();
	await expect(install).toBeEnabled();
	await page.context().addCookies([{ name: 'atc_e2e_docker', value: 'off', url: baseURL! }]);
	await page.goto('/store');
	await expect(page.getByTestId('docker-missing')).toContainText('Docker hazır değil');
	await expect(page.getByRole('button', { name: "Docker'ı kur…" })).toBeVisible();
	await expect(install).toBeDisabled();
});

ownTest(
	'the databases page installs docker with the docker page part',
	async ({ own, baseURL }, t) => {
		ownTest.skip(isPhone(t), 'shared fake engine state');
		const { page } = own;
		await page.context().addCookies([{ name: 'atc_e2e_docker', value: 'off', url: baseURL! }]);
		await page.goto('/databases');
		await expect(page.getByTestId('docker-missing')).toContainText('Docker hazır değil');
		await expect(page.getByTestId('docker-install')).toContainText('Docker kurulu değil');
		await page.getByRole('button', { name: "Docker'ı kur…" }).click();
		await page
			.getByRole('dialog')
			.getByRole('button', { name: "Docker'ı kur", exact: true })
			.click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('docker 29.10.2 installed');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(page).toHaveURL(/\/databases$/);
	}
);

ownTest(
	'lists containers with state, ports and the managed label',
	{ tag: '@phone' },
	async ({ own }) => {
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
		expect(
			await sideBySide(pg.getByRole('link', { name: 'atc-pg' }), pg.getByTestId('container-state'))
		).toBe(true);
		await expectNoOverflow(page);

		// the header search narrows the list by name or image
		const search = page.getByRole('searchbox', { name: 'Kapsayıcı ara' });
		await search.fill('legacy');
		await expect(page.getByTestId('container-row')).toHaveCount(1);
		await search.fill('no-such-container');
		await expect(page.getByText('Eşleşen kayıt yok')).toBeVisible();
		await search.fill('');
		await expect(pg).toBeVisible();

		// a managed database container is managed from the Databases page, never deleted here
		await pg.getByRole('button', { name: /için işlemler$/ }).click();
		await expect(page.getByRole('menuitem', { name: 'Veritabanlarında yönet' })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: 'Sil…', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
	}
);

ownTest('stops and starts a container through a confirm', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	await page.goto('/docker');
	const web = row(page, 'container-row', 'e2e-web');
	await expect(web.getByTestId('container-state')).toHaveAttribute('data-state', 'running');
	// a second tab on the same list follows the change without a reload
	const other = await openPage(page.context());
	await other.goto('/docker');
	const otherWeb = row(other, 'container-row', 'e2e-web');
	await expect(otherWeb.getByTestId('container-state')).toHaveAttribute('data-state', 'running');

	await rowMenu(web, 'Durdur…');
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('hiçbir isteğe yanıt vermez');
	await confirm.getByRole('button', { name: 'Durdur', exact: true }).click();
	await expect(page.getByText('e2e-web durduruldu')).toBeVisible();
	await expect(web.getByTestId('container-state')).toHaveAttribute('data-state', 'exited');
	await expect(otherWeb.getByTestId('container-state')).toHaveAttribute('data-state', 'exited');
	await other.close();

	await rowMenu(web, 'Başlat…');
	await page.getByRole('dialog').getByRole('button', { name: 'Başlat', exact: true }).click();
	await expect(web.getByTestId('container-state')).toHaveAttribute('data-state', 'running');
	expect(auditActions()).toEqual(
		expect.arrayContaining(['docker.container.stop', 'docker.container.start'])
	);
});

ownTest(
	'shows a container, its overview and its logs with a live stream',
	{ tag: '@phone' },
	async ({ own }) => {
		const { page } = own;
		await page.goto('/docker');
		await row(page, 'container-row', 'atc-pg').getByRole('link', { name: 'atc-pg' }).click();
		await expect(page).toHaveURL(/\/docker\/c0ffee000001$/);
		await expect(page.locator('h1')).toHaveText('atc-pg');
		await expect(page.getByText('unless-stopped')).toBeVisible();
		await expect(page.getByText('atc-pg-data → /var/lib/postgresql')).toBeVisible();
		// environment variables are listed, secret-looking values stay hidden
		const env = page.getByTestId('env-table');
		await expect(env).toContainText('POSTGRES_PASSWORD');
		await expect(env).not.toContainText('***');
		// the resource history, kept under the container's name
		const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 120_000).toISOString();
		withDb((db) =>
			db
				.prepare(
					"insert into usage_sample (kind, target, bucket, at, cpu_pct, mem_bytes) values ('container', 'atc-pg', '1m', ?, 3, 200000000)"
				)
				.run(at)
		);
		await page.reload();
		const usage = page.getByTestId('usage-history');
		await expect(page.getByText('geçmişi adıyla sürer')).toBeVisible();
		await expect(usage.getByRole('img', { name: 'İşlemci grafiği' })).toBeVisible();
		await page.getByRole('radio', { name: '1 saat', exact: true }).click();
		await expect(usage.getByRole('img', { name: 'Bellek grafiği' })).toBeVisible();
		const api = await page.request.get('/api/docker/containers/atc-pg/usage?range=1h');
		expect(((await api.json()) as { points: unknown[] }).points.length).toBeGreaterThan(0);
		expect((await page.request.get('/api/docker/containers/..%2Fx/usage')).status()).toBe(400);
		await expectNoOverflow(page);

		await page.getByRole('tab', { name: 'Günlükler' }).click();
		await expect(page).toHaveURL(/tab=logs/);
		await expect(page.getByTestId('log-view')).toContainText('database system is ready');
		await expect(page.getByTestId('log-view')).toContainText('checkpoint starting');
		await expectNoOverflow(page);

		await page.getByRole('switch', { name: 'Canlı akış' }).click();
		await expect(page.getByTestId('log-view')).toContainText('tick 1');
		await expectNoOverflow(page);
	}
);

ownTest('the list opens a container log live in a dialog', async ({ own }) => {
	const { page } = own;
	await page.goto('/docker');
	const db = row(page, 'container-row', 'atc-pg');
	await db.getByRole('button', { name: /için işlemler$/ }).click();
	await page.getByRole('menuitem', { name: 'Günlükler…' }).click();
	// the container page's own log part: it starts live with the recent tail
	const dialog = page.getByTestId('container-logs-dialog');
	await expect(dialog).toContainText('atc-pg günlükleri');
	await expect(dialog.getByRole('switch', { name: 'Canlı akış' })).toBeChecked();
	await expect(dialog.getByTestId('log-view')).toContainText('tick 1');
	await expect(dialog.getByRole('button', { name: 'Günlükleri temizle…' })).toBeVisible();
	// regression: rows that came before the scroll event was told of paused the
	// pane, though nobody had scrolled; only scrolling up does
	const pane = dialog.getByTestId('log-view');
	const paused = dialog.getByText('Kaydırma duraklatıldı');
	await pane.evaluate((el) => {
		const rows = document.createElement('div');
		rows.style.height = '3000px';
		el.append(rows);
		el.dispatchEvent(new Event('scroll'));
	});
	await expect
		.poll(() => pane.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
		.toBeLessThan(24);
	await expect(paused).toHaveCount(0);
	await pane.hover();
	await page.mouse.wheel(0, -900);
	await expect(paused).toBeVisible();
	await dialog.getByRole('button', { name: 'Sona git' }).click();
	await expect(paused).toHaveCount(0);
	await expect(page).toHaveURL(/\/docker$/);
	await dialog.getByRole('button', { name: 'Kapat', exact: true }).last().click();
	await expect(dialog).toHaveCount(0);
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
	const pull = page.getByRole('dialog', { name: 'İmaj çek' });
	await pull.getByRole('button', { name: 'İmajı çek' }).click();
	await expect(pull.getByText('Geçerli bir imaj adı girin.')).toBeVisible();
	// the same read-only field as in the container form: a click opens the picker
	await pull.getByLabel('İmaj adı').click();
	const dialog = page.getByRole('dialog', { name: 'İmaj seç' });
	await dialog.getByLabel('İmaj adı').fill('not a valid;image');
	await expect(dialog.getByRole('button', { name: 'Seç', exact: true })).toBeDisabled();
	// typing alone does not query Docker Hub; Enter (or "İmaj bul") does, and a hit fills the field
	await dialog.getByLabel('İmaj adı').fill('redis');
	await expect(dialog.getByTestId('image-search')).toHaveCount(0);
	await dialog.getByLabel('İmaj adı').press('Enter');
	await expect(dialog.getByTestId('image-search')).toBeVisible();
	await expect(dialog.getByTestId('image-hit')).toHaveCount(1);
	await expect(dialog.getByTestId('image-hit').first()).toContainText('redis');
	await dialog.getByTestId('image-hit').first().click();
	await expect(dialog.getByLabel('İmaj adı')).toHaveValue('redis');
	// a picked hit lists its Docker Hub versions, newest first, "latest" preselected
	const version = dialog.getByRole('combobox', { name: 'Sürüm' });
	await expect(version).toContainText('latest');
	await expect(dialog.getByText('3 sürüm, en yeni önce.')).toBeVisible();
	await expect(dialog.locator('input[name="pickedImage"]')).toHaveValue('redis:latest');
	await version.click();
	await page.getByRole('option', { name: '7.4' }).click();
	await expect(dialog.locator('input[name="pickedImage"]')).toHaveValue('redis:7.4');
	// editing the name again drops the version
	await dialog.getByLabel('İmaj adı').fill('nginx');
	await expect(dialog.getByTestId('image-tags')).toHaveCount(0);
	await expect(dialog.locator('input[name="pickedImage"]')).toHaveValue('nginx');
	await dialog.getByRole('button', { name: 'İmaj bul' }).click();
	await expect(dialog.getByTestId('image-hit')).toHaveCount(2);
	await expect(dialog.getByTestId('image-hit').last()).toContainText('nginx/unit');
	await dialog.getByLabel('İmaj adı').fill('alpine:3.22');
	await dialog.getByRole('button', { name: 'Seç', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(pull.getByLabel('İmaj adı')).toHaveValue('alpine:3.22');
	await pull.getByRole('button', { name: 'İmajı çek' }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Pulling alpine:3.22');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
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
	await rowMenu(row(page, 'container-row', 'e2e-trash'), 'Sil…');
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
		await expect(page.getByText('1.57', { exact: true })).toBeVisible();
		await expectNoOverflow(page);

		// the page header carries no prune button; the settings card does
		await expect(page.getByRole('button', { name: 'Temizle…' })).toHaveCount(1);
		await page.getByRole('button', { name: 'Temizle…' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('Etiketsiz 1 imaj silinir');
		await confirm.getByRole('combobox').click();
		await page.getByRole('option', { name: 'Tümü' }).click();
		await expect(confirm).toContainText(/Durmuş 1 kapsayıcı, kullanılmayan [2-9] imaj/);
		// regression: a count did not tell whose data goes
		await expect(confirm.getByTestId('prune-volumes')).toContainText('orphan');
		await expect(confirm).toContainText('derleme önbelleği (yaklaşık 401 MB)');
		// regression: the agent could clean the build cache, and nothing in the panel asked it to
		await confirm.getByRole('combobox').click();
		await page.getByRole('option', { name: 'Derleme önbelleği' }).click();
		await expect(confirm).toContainText('yaklaşık 401 MB yer açılır');
		await confirm.getByRole('combobox').click();
		await page.getByRole('option', { name: 'Kullanılmayan imajlar' }).click();
		await expect(confirm).toContainText(/Hiçbir kapsayıcının kullanmadığı [2-9] imaj/);
		await confirm.getByRole('combobox').click();
		await page.getByRole('option', { name: 'Durmuş kapsayıcılar' }).click();
		await expect(confirm).toContainText('Panelin veritabanı kapsayıcıları');
		await confirm.getByRole('combobox').click();
		await page.getByRole('option', { name: 'Etiketsiz imajlar' }).click();
		await confirm.getByRole('button', { name: 'Temizle', exact: true }).click();
		await expect(page.getByText(/Temizlendi: 1 öğe silindi, 86 MB yer açıldı/)).toBeVisible();
		expect(auditActions()).toContain('docker.prune');
	}
);

// regression: a volume that came to be unused after the window opened went with the rest, and one the
// engine did not delete was not mentioned
ownTest('cleans up only what was shown, and names what stayed', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	await page.goto('/docker?tab=settings');
	await page.getByRole('button', { name: 'Temizle…' }).click();
	const confirm = page.getByRole('alertdialog');
	await confirm.getByRole('combobox').click();
	await page.getByRole('option', { name: 'Kullanılmayan birimler' }).click();
	await expect(confirm.getByTestId('prune-volumes')).toBeVisible();

	const other = await openPage(page.context());
	await other.goto('/docker?tab=volumes');
	await other.getByRole('button', { name: 'Birim oluştur…' }).click();
	const create = other.getByRole('dialog');
	await create.getByLabel('Birim adı').fill('stuck-data');
	await create.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(row(other, 'volume-row', 'stuck-data')).toBeVisible();

	await confirm.getByRole('button', { name: 'Temizle', exact: true }).click();
	await expect(confirm).toContainText('hiçbir şey silinmedi');
	await expect(confirm.getByTestId('prune-volumes')).toContainText('stuck-data');
	await confirm.getByRole('button', { name: 'Temizle', exact: true }).click();
	await expect(page.getByText(/Temizlik eksik bitti: .* 1 öğe silinemedi/)).toBeVisible();
	const stayed = page.getByTestId('prune-failed');
	await expect(stayed).toContainText('stuck-data');
	await expect(stayed).toContainText('device or resource busy');
	await expectNoOverflow(page);
	await stayed.getByRole('button', { name: 'Kapat' }).last().click();
	await expect(stayed).toHaveCount(0);

	await other.reload();
	await expect(row(other, 'volume-row', 'orphan')).toHaveCount(0);
	await row(other, 'volume-row', 'stuck-data')
		.getByRole('button', { name: /birimini sil$/ })
		.click();
	await other.getByRole('alertdialog').getByRole('button', { name: 'Birimi sil' }).click();
	await expect(row(other, 'volume-row', 'stuck-data')).toHaveCount(0);
});

ownTest(
	'every docker tab fits the screen without sideways scrolling',
	{ tag: '@phone' },
	async ({ own }) => {
		const { page } = own;
		for (const tab of ['containers', 'images', 'volumes', 'settings']) {
			await page.goto(`/docker?tab=${tab}`);
			await expect(page.locator('h1')).toHaveCount(1);
			await expectNoOverflow(page);
		}
		await page.goto('/docker/c0ffee000001?tab=logs');
		await expect(page.locator('h1')).toHaveCount(1);
		await expectNoOverflow(page);
		// the container log can be emptied from the header
		await page.getByRole('button', { name: 'Günlükleri temizle…' }).click();
		const clear = page.getByRole('alertdialog');
		await expect(clear).toContainText('günlükleri temizlensin mi?');
		await clear.getByRole('button', { name: 'Temizle', exact: true }).click();
		await expect(clear).toHaveCount(0);
		await expect(page.getByText('Kapsayıcı günlüğü temizlendi, 1.0 MB boşaltıldı')).toBeVisible();
		expect(auditActions()).toContain('docker.logs.clear');
	}
);

ownTest('creates a container from an image with ports, env and a volume', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	await page.goto('/docker');
	await page.getByRole('button', { name: 'Kapsayıcı oluştur…' }).click();
	const dialog = page.getByRole('dialog', { name: 'Kapsayıcı oluştur' });
	await dialog.getByLabel('Kapsayıcı adı').fill('bad name');
	// the image field is read-only: the picker beside it searches Docker Hub or takes a full reference
	await expect(dialog.getByLabel('İmaj adı')).toHaveAttribute('readonly', '');
	await dialog.getByRole('button', { name: 'İmaj seç…' }).click();
	const picker = page.getByRole('dialog', { name: 'İmaj seç' });
	await expect(picker.getByRole('button', { name: 'Seç', exact: true })).toBeDisabled();
	await picker.getByLabel('İmaj adı').fill('portainer/portainer-ce:latest');
	await picker.getByRole('button', { name: 'Seç', exact: true }).click();
	await expect(picker).toHaveCount(0);
	await expect(dialog.getByLabel('İmaj adı')).toHaveValue('portainer/portainer-ce:latest');
	await dialog.getByLabel('Portlar').fill('9000:9000\nnot-a-port');
	await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(dialog.getByText('Geçerli bir kapsayıcı adı girin.')).toBeVisible();
	await expect(dialog.getByText('Her satır sunucu:kapsayıcı biçiminde olmalı')).toBeVisible();
	await dialog.getByLabel('Kapsayıcı adı').fill('portainer');
	await dialog.getByLabel('Portlar').fill('9000:9000');
	await dialog.getByLabel('Ortam değişkenleri').fill('TZ=Europe/Istanbul');
	// the volume picker lists the named volumes, creates one on the spot and appends name:/path
	await dialog.getByRole('button', { name: 'Birim seç…' }).click();
	const volumes = page.getByRole('dialog', { name: 'Birim seç' });
	await expect(volumes.getByTestId('volume-option').first()).toBeVisible();
	await expect(volumes.getByRole('button', { name: 'Ekle', exact: true })).toBeDisabled();
	// the button sits in the input's row, not beside the help text under it
	await whenStill(volumes);
	const field = (await volumes.getByLabel('Yeni birim adı').boundingBox())!;
	const button = (await volumes
		.getByRole('button', { name: 'Oluştur', exact: true })
		.boundingBox())!;
	expect(Math.abs(field.y + field.height / 2 - (button.y + button.height / 2))).toBeLessThan(2);
	await volumes.getByLabel('Yeni birim adı').fill('portainer_data');
	await volumes.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(
		volumes.locator('[data-testid="volume-option"][data-name="portainer_data"]')
	).toHaveAttribute('aria-pressed', 'true');
	await volumes.getByLabel('Kapsayıcı yolu').fill('/data');
	await volumes.getByRole('button', { name: 'Ekle', exact: true }).click();
	await expect(volumes).toHaveCount(0);
	await expect(dialog.getByLabel('Birimler')).toHaveValue('portainer_data:/data');
	// networks are a checkbox list: all ticked ones are joined, host stands alone, none is refused
	const net = (n: string) => dialog.getByRole('checkbox', { name: n, exact: true });
	await expect(net('atc')).toBeChecked();
	await net('atc').click();
	await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(dialog.getByText('En az bir geçerli ağ seçin.')).toBeVisible();
	await net('atc').click();
	await net('bridge').click();
	// limits: the field refuses too little memory itself; more cores than the server has are
	// refused by the server
	await dialog.getByLabel('Bellek sınırı').fill('8');
	expect(
		await dialog
			.getByLabel('Bellek sınırı')
			.evaluate((e) => (e as HTMLInputElement).validity.rangeUnderflow)
	).toBe(true);
	await dialog.getByLabel('Bellek sınırı').fill('256');
	await dialog.getByLabel('İşlemci sınırı').fill('1000');
	await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(dialog.getByText('0,1 ile')).toBeVisible();
	await dialog.getByLabel('Bellek sınırı').fill('256');
	await dialog.getByLabel('İşlemci sınırı').fill('0.5');
	await expect(net('atc')).toBeChecked();
	await expect(net('bridge')).toBeChecked();
	await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Creating portainer');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	const created = row(page, 'container-row', 'portainer');
	await expect(created).toBeVisible();
	await expect(created).toContainText('9000');
	expect(auditActions()).toEqual(
		expect.arrayContaining(['docker.volume.create', 'docker.container.create'])
	);
	await created.getByRole('link').first().click();
	await expect(page.getByText('atc, bridge')).toBeVisible();
	await expect(page.getByText('256 MB · 0,5 çekirdek')).toBeVisible();
	await page.goto('/docker');
	// a container the panel created on request is a plain container: it can be edited and removed
	await created.getByRole('button', { name: /için işlemler$/ }).click();
	await expect(page.getByRole('menuitem', { name: 'Sil…', exact: true })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Düzenle…', exact: true })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Veritabanlarında yönet' })).toHaveCount(0);
	await page.keyboard.press('Escape');
});

ownTest(
	'a picked image suggests name, ports and volumes; taken ports are refused',
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'shared fake engine state');
		const { page } = own;
		await page.goto('/docker');
		await page.getByRole('button', { name: 'Kapsayıcı oluştur…' }).click();
		const dialog = page.getByRole('dialog', { name: 'Kapsayıcı oluştur' });
		const picker = page.getByRole('dialog', { name: 'İmaj seç' });
		const pick = async (ref: string) => {
			await dialog.getByLabel('İmaj adı').click();
			await picker.getByLabel('İmaj adı').fill(ref);
			await picker.getByRole('button', { name: 'Seç', exact: true }).click();
			await expect(picker).toHaveCount(0);
		};

		// the read-only field itself opens the picker, by mouse and by keyboard
		await dialog.getByLabel('İmaj adı').press('Enter');
		await expect(picker).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(picker).toHaveCount(0);

		await pick('acme/amd64-only:1');
		await expect(dialog.getByTestId('image-info')).toContainText('işlemcisi için sürümü yok');
		await pick('acme/unknown:1');
		await expect(dialog.getByTestId('image-info')).toContainText('imaj deposunda bulunamadı');

		// a shell image ends at once: say so until a command is given
		await pick('alpine:3.22');
		await expect(dialog.getByTestId('image-info')).toContainText('kapsayıcı hemen kapanır');
		await dialog.getByLabel('Komut').fill('sleep infinity');
		await expect(dialog.getByTestId('image-info')).not.toContainText('kapsayıcı hemen kapanır');

		await pick('postgres:18');
		await expect(dialog.getByLabel('Kapsayıcı adı')).toHaveValue('postgres');
		// variables are the user's to write: nothing is filled in
		await expect(dialog.getByLabel('Ortam değişkenleri')).toHaveValue('');
		await expect(dialog.getByLabel('Portlar')).toHaveValue(/^\d+:5432$/);
		await expect(dialog.getByLabel('Birimler')).toHaveValue('postgres-data:/var/lib/postgresql');
		await dialog.getByLabel('Portlar').fill('9443:5432\n9443:5433');
		await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
		await expect(dialog.getByText('iki kez yazılmış: 9443')).toBeVisible();

		// another image takes the untouched suggestions with it and keeps the edited port
		await pick('redis:8');
		await expect(dialog.getByLabel('Kapsayıcı adı')).toHaveValue('redis');
		await expect(dialog.getByLabel('Birimler')).toHaveValue('redis-data:/data');
		await expect(dialog.getByLabel('Portlar')).toHaveValue('9443:5432\n9443:5433');
	}
);

ownTest('edits a container from its page and recreates it as a job', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	// one that was started by hand has settings the form does not show: no editing
	await page.goto('/docker/c0ffee000002');
	await expect(page.getByRole('heading', { level: 1 })).toContainText('legacy-web');
	await expect(page.getByRole('button', { name: 'Düzenle…' })).toHaveCount(0);
	await page.goto('/docker');
	await rowMenu(row(page, 'container-row', 'e2e-web'), 'Düzenle…');
	await expect(page).toHaveURL(/\/docker\/c0ffee000003\?edit=1/);
	const dialog = page.getByRole('dialog', { name: /düzenle/ });
	await expect(dialog.getByLabel('İmaj adı')).toHaveValue('nginx:1.27');
	await expect(dialog.getByLabel('Portlar')).toHaveValue('8080:80');
	await dialog.getByLabel('Portlar').fill('8081:80');
	await dialog.getByRole('combobox', { name: 'Yeniden başlatma kuralı' }).click();
	await page.getByRole('option', { name: 'Her zaman yeniden başlat' }).click();
	await dialog.getByRole('button', { name: 'Yeniden oluştur' }).click();
	// the container gets a new id, so the list page follows the job
	await expect(page).toHaveURL(/\/docker(\?|$)/);
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Removing the previous e2e-web');
	await expect(job).toContainText('Creating e2e-web');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	// the environment card lists the variables; secret-looking values stay hidden until revealed
	await page.goto('/docker/atc-pg');
	const env = page.getByTestId('env-table');
	await expect(env).toContainText('POSTGRES_PASSWORD');
	await expect(env).toContainText('••••');
	await expect(env).not.toContainText('***');
	await page.getByRole('switch', { name: 'Gizli değerleri göster' }).click();
	await expect(env).toContainText('***');
	await page.goto('/docker');
	await expect(row(page, 'container-row', 'e2e-web')).toContainText('8081');
	expect(auditActions()).toEqual(expect.arrayContaining(['docker.container.edit']));
});

ownTest('creates a volume and a network and removes the network again', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	await page.goto('/docker?tab=volumes');
	await page.getByRole('button', { name: 'Birim oluştur…' }).click();
	let dialog = page.getByRole('dialog');
	await dialog.getByLabel('Birim adı').fill('atc-pg-data');
	await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(dialog.getByText('Bu adda bir birim zaten var.')).toBeVisible();
	await dialog.getByLabel('Birim adı').fill('e2e-fresh');
	await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(page.getByText('e2e-fresh birimi oluşturuldu.')).toBeVisible();
	await expect(row(page, 'volume-row', 'e2e-fresh')).toContainText('Kullanılmıyor');

	await page.getByRole('tab', { name: 'Ağlar' }).click();
	await expect(page).toHaveURL(/tab=networks/);
	await expect(row(page, 'network-row', 'bridge')).toContainText('Yerleşik');
	// a long container list must not squeeze the name column: its badge stays inside the cell
	const spill = await page.getByTestId('network-row').evaluateAll((rows) =>
		rows.map((r) => {
			const cell = r.querySelector('td');
			const badge = cell?.querySelector('[data-slot=badge]');
			if (!cell || !badge) return 0;
			return badge.getBoundingClientRect().right - cell.getBoundingClientRect().right;
		})
	);
	expect(Math.max(...spill)).toBeLessThanOrEqual(0);
	// built-in and the panel's own network have no remove button at all
	await expect(row(page, 'network-row', 'bridge').getByRole('button')).toHaveCount(0);
	await expect(row(page, 'network-row', 'atc').getByRole('button')).toHaveCount(0);
	await page.getByRole('button', { name: 'Ağ oluştur…' }).click();
	dialog = page.getByRole('dialog');
	await dialog.getByLabel('Ağ adı').fill('e2e-net');
	await dialog.getByLabel('İç ağ').check();
	await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(page.getByText('e2e-net ağı oluşturuldu.')).toBeVisible();
	const net = row(page, 'network-row', 'e2e-net');
	await expect(net).toContainText('İç ağ');
	// editing recreates the network with the new setting
	await net.getByRole('button', { name: 'e2e-net ağını düzenle' }).click();
	dialog = page.getByRole('dialog');
	await expect(dialog.getByLabel('İç ağ')).toBeChecked();
	await expect(dialog.getByLabel('Ağ adı')).toHaveValue('e2e-net');
	// a taken name is refused inline; a new name recreates the network under it
	await dialog.getByLabel('Ağ adı').fill('atc');
	await dialog.getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(dialog.getByText('Bu adda bir ağ zaten var.')).toBeVisible();
	await dialog.getByLabel('Ağ adı').fill('e2e-net2');
	await dialog.getByLabel('İç ağ').uncheck();
	await dialog.getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByText('e2e-net2 ağı güncellendi.')).toBeVisible();
	await expect(row(page, 'network-row', 'e2e-net')).toHaveCount(0);
	const renamed = row(page, 'network-row', 'e2e-net2');
	await expect(renamed).not.toContainText('İç ağ');
	await renamed.getByRole('button', { name: 'e2e-net2 ağını sil' }).click();
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('hiçbir kapsayıcı bağlı değil');
	await confirm.getByRole('button', { name: 'Ağı sil', exact: true }).click();
	await expect(row(page, 'network-row', 'e2e-net')).toHaveCount(0);
	expect(auditActions()).toEqual(
		expect.arrayContaining([
			'docker.volume.create',
			'docker.network.create',
			'docker.network.update',
			'docker.network.remove'
		])
	);
});

ownTest('creates, edits, stops and deletes a compose stack through jobs', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	await page.goto('/docker?tab=stacks');
	await expect(page.getByText('Yığın yok')).toBeVisible();
	await page.getByRole('button', { name: 'Yığın oluştur…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Yığın adı').fill('E2E Stack');
	await setCompose(dialog, 'version: "3"\n');
	await dialog.getByRole('button', { name: 'Oluştur ve başlat' }).click();
	await expect(dialog.getByText('Geçerli bir yığın adı girin.')).toBeVisible();
	await dialog.getByLabel('Yığın adı').fill('e2e-stack');
	await dialog.getByRole('button', { name: 'Oluştur ve başlat' }).click();
	await expect(dialog.getByText(/Compose dosyası kabul edilmedi/)).toBeVisible();
	await setCompose(dialog, 'services:\n  web:\n    image: nginx\n    privileged: true\n');
	await dialog.getByRole('button', { name: 'Oluştur ve başlat' }).click();
	// the field error under the editor, not the highlighted token inside it
	await expect(dialog.locator('#docker-stack-compose-error')).toContainText('privileged');
	await setCompose(dialog, 'services:\n  web:\n    image: nginx\n  db:\n    image: postgres');
	// typing in the editor itself reaches the form field: a comment on a new line
	await dialog.getByLabel('Compose dosyası').click();
	await dialog.page().keyboard.press('Control+End');
	await dialog.page().keyboard.press('Enter');
	await dialog.page().keyboard.type('# typed');
	await expect(dialog.locator('textarea[name=compose]')).toHaveValue(/# typed$/);
	await dialog.getByRole('button', { name: 'Oluştur ve başlat' }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('docker compose -p e2e-stack up');
	await expect(job).toContainText('e2e-stack-db-1 Started');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	const stackRow = row(page, 'stack-row', 'e2e-stack');
	await expect(stackRow).toContainText('2/2 çalışıyor');
	await expect(stackRow).toContainText('web, db');
	// the containers tab shows them under the stack
	await page.getByRole('tab', { name: 'Kapsayıcılar' }).click();
	await expect(row(page, 'container-row', 'e2e-stack-web-1')).toContainText('Yığın: e2e-stack');
	// editing adds a service
	await page.getByRole('tab', { name: 'Yığınlar' }).click();
	await rowMenu(row(page, 'stack-row', 'e2e-stack'), 'Düzenle…');
	const edit = page.getByRole('dialog');
	await expect(edit.getByLabel('Compose dosyası')).toContainText('image: postgres');
	await setCompose(
		edit,
		'services:\n  web:\n    image: nginx\n  db:\n    image: postgres\n  cache:\n    image: redis\n'
	);
	await edit.getByRole('button', { name: 'Kaydet ve uygula' }).click();
	await expect(job).toContainText('e2e-stack-cache-1 Started');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(row(page, 'stack-row', 'e2e-stack')).toContainText('3/3 çalışıyor');
	// where its containers may connect to
	await rowMenu(row(page, 'stack-row', 'e2e-stack'), 'Ağ erişimi…');
	const limits = page.getByRole('dialog', { name: 'e2e-stack yığınının ağ erişimi' });
	// a new stack reaches only what it is given
	await expect(
		limits.getByRole('switch', { name: 'Yalnız seçtiğim servislere bağlansın' })
	).toBeChecked();
	// regression: in a low window the cards were cut and their buttons with them
	await page.setViewportSize({ width: 390, height: 700 });
	const applies = limits.getByRole('button', { name: 'Uygula', exact: true });
	// the window takes its new size in an animation: scrolled again until the end is there
	await expect(async () => {
		await applies.last().evaluate((el) => el.scrollIntoView({ block: 'end' }));
		await expect(applies.last()).toBeInViewport({ ratio: 1, timeout: 200 });
	}).toPass({ timeout: 5000 });
	await page.setViewportSize({ width: 1440, height: 900 });
	const egress = limits.getByTestId('egress');
	await egress.getByRole('switch', { name: 'Yalnız yazdığım adreslere bağlansın' }).click();
	await egress.getByLabel('İzin verilen adresler').fill('registry.example.test:443');
	await egress.getByRole('button', { name: 'Uygula', exact: true }).click();
	await expect(page.getByText('Çıkış trafiği sınırlandı')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(limits).toBeHidden();
	await expect(row(page, 'stack-row', 'e2e-stack')).toContainText('Çıkış sınırlı');
	// stopping names the count and keeps the stack
	await rowMenu(row(page, 'stack-row', 'e2e-stack'), 'Durdur…');
	const down = page.getByRole('alertdialog');
	await expect(down).toContainText('3 kapsayıcı durdurulup silinir');
	await down.getByRole('button', { name: 'Durdur', exact: true }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(row(page, 'stack-row', 'e2e-stack')).toContainText('Durduruldu');
	// deleting removes the row
	await rowMenu(row(page, 'stack-row', 'e2e-stack'), 'Sil…');
	const del = page.getByRole('alertdialog');
	await expect(del).toContainText('0 kapsayıcı');
	await del.getByLabel('Verileri de sil').check();
	await del.getByRole('button', { name: 'Yığını sil', exact: true }).click();
	await expect(job).toContainText('Removed e2e-stack');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(row(page, 'stack-row', 'e2e-stack')).toHaveCount(0);
	expect(auditActions()).toEqual(
		expect.arrayContaining([
			'docker.stack.create',
			'docker.stack.update',
			'docker.stack.down',
			'docker.stack.delete'
		])
	);
});

ownTest('builds an app from the Dockerfile of a repository', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	const dialog = page.getByRole('dialog');
	const job = page.getByTestId('job-dialog');
	const closeJob = async () => {
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	};
	const deployAgain = async () => {
		await page.getByRole('tab', { name: 'Dağıtım' }).click();
		await page.getByRole('button', { name: "Git'ten dağıt…" }).click();
		await expect(dialog).toContainText('önceki imaja dönülür');
		await dialog.getByRole('button', { name: 'Dağıt', exact: true }).click();
		await closeJob();
	};
	await page.goto('/docker?tab=stacks');
	await page.getByRole('button', { name: 'Depodan oluştur…' }).click();
	await dialog.getByLabel('Yığın adı').fill('Depo App');
	await plainGit(dialog);
	await dialog.getByLabel('Depo adresi').fill('https://github.com/acme/depo.git');
	await dialog.getByLabel('Uygulamanın portu').fill('8080');
	await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(dialog.getByText('Geçerli ve kullanılmayan bir ad girin')).toBeVisible();
	await dialog.getByLabel('Yığın adı').fill('depo-app');
	await dialog.getByRole('button', { name: 'Oluştur', exact: true }).click();
	// its own page opens and follows the first deploy
	await expect(page).toHaveURL(/\/docker\/apps\/depo-app/);
	await expect(job).toContainText('localhost/atc-build/depo-app:');
	await closeJob();
	await expect(page.locator('h1')).toHaveText('depo-app');
	await expect(page.getByText('Çalışıyor', { exact: true })).toBeVisible();
	await expectNoOverflow(page);

	// settings: what is wrong is said beside its field, what is right is kept
	await page.getByRole('tab', { name: 'Ayarlar' }).click();
	const save = page.getByRole('button', { name: 'Kaydet', exact: true });
	await page.getByLabel('Ortam değişkenleri').fill('GIZLI=a$b');
	await page.getByLabel('Kalıcı klasörler').fill('data');
	await save.click();
	await expect(page.getByText('Her satıra kapsayıcının içindeki bir klasörün')).toBeVisible();
	await page.getByLabel('Kalıcı klasörler').fill('/app/data');
	await page.getByRole('switch', { name: 'İmajı da yedeğe koy' }).click();
	await save.click();
	await expect(page.getByText('Ayarlar kaydedildi. Sonraki dağıtımda geçerli olur.')).toBeVisible();
	await page.reload();
	await expect(page.getByLabel('Ortam değişkenleri')).toHaveValue('GIZLI=a$b');
	await expect(page.getByLabel('Kalıcı klasörler')).toHaveValue('/app/data');
	await expect(page.getByRole('switch', { name: 'İmajı da yedeğe koy' })).toBeChecked();

	// a second release, and back to the first
	await deployAgain();
	await page.getByRole('tab', { name: 'Sürümler' }).click();
	const releases = page.getByTestId('release-row');
	await expect(releases).toHaveCount(2);
	await rowMenu(releases.nth(1), 'Geri al…');
	const confirm = page.getByRole('alertdialog').or(dialog);
	await expect(confirm).toContainText('o sürümün ayarlarıyla yeniden oluşturulur');
	await confirm.getByRole('button', { name: 'Geri al', exact: true }).click();
	await closeJob();
	await expect(releases).toHaveCount(3);

	// in the list it leads to its page, and has neither an editor nor an update of its own
	await page.goto('/docker?tab=stacks');
	const inList = row(page, 'stack-row', 'depo-app');
	await expect(inList).toContainText('1/1 çalışıyor');
	await inList.getByRole('button').last().click();
	await expect(page.getByRole('menuitem', { name: 'Durdur…' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Düzenle…' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await rowMenu(inList, 'Sil…');
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Yığını sil', exact: true })
		.click();
	await closeJob();
	await expect(inList).toHaveCount(0);
	await page.goto('/docker/apps/depo-app');
	await expect(page).toHaveURL(/\/docker\?tab=stacks/);
	expect(auditActions()).toEqual(
		expect.arrayContaining([
			'image.createImage',
			'image.deploy',
			'image.settings',
			'image.rollback'
		])
	);
});

ownTest('opens a shell inside a running container from the console tab', async ({ own }) => {
	const { page } = own;
	await page.goto('/docker');
	await row(page, 'container-row', 'atc-pg').getByRole('link', { name: 'atc-pg' }).click();
	await page.getByRole('tab', { name: 'Konsol' }).click();
	await expect(page).toHaveURL(/tab=console/);
	const term = page.getByTestId('container-console');
	await expect(term).toContainText('fake shell');
	await expect(term).toContainText('in ');
	await expect(page.getByText('Bağlı', { exact: true })).toBeVisible();
	await term.click();
	await page.keyboard.type('echo icerden');
	await page.keyboard.press('Enter');
	await expect(term.locator('.xterm-rows')).toContainText(/icerden[\s\S]*icerden/);
});

ownTest('binds sites to the services of a stack and follows them', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	const stack = () => row(page, 'stack-row', 'site-stack');
	const dialog = page.getByRole('dialog');
	const confirm = page.getByRole('alertdialog');
	const job = page.getByTestId('job-dialog');
	const closeJob = async () => {
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	};
	await page.goto('/docker?tab=stacks');
	await page.getByRole('button', { name: 'Yığın oluştur…' }).click();
	await dialog.getByLabel('Yığın adı').fill('site-stack');
	await setCompose(
		dialog,
		'services:\n  web:\n    image: nginx\n  outdated:\n    image: caddy\n  db:\n    image: mariadb\n'
	);
	await dialog.getByRole('button', { name: 'Oluştur ve başlat' }).click();
	await expect(job).toContainText('site-stack-db-1 Started');
	await closeJob();

	// the database is not offered; the port of the image is filled in
	await rowMenu(stack(), 'Site ekle…');
	await expect(dialog.getByLabel('Tür')).toHaveCount(0);
	await dialog.getByRole('combobox', { name: 'Kapsayıcı' }).click();
	await expect(page.getByRole('option')).toHaveText(['site-stack/web', 'site-stack/outdated']);
	await page.getByRole('option', { name: 'site-stack/web' }).click();
	await expect(dialog.getByLabel('Kapsayıcının portu')).toHaveValue('80');
	await dialog.getByLabel('Ad', { exact: true }).fill('Moved');
	await dialog.getByLabel('Alan adları', { exact: true }).fill('moved-shop.example.test');
	await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(dialog).toBeHidden();
	// the program sends visitors elsewhere: said at once, with what to set
	const warning = page.locator('[data-sonner-toast]', { hasText: 'http://localhost:8090' });
	await expect(warning).toContainText('https://moved-shop.example.test');
	await warning.getByRole('button', { name: /close/i }).click();
	await expect(stack().getByTestId('linked-site')).toHaveAttribute(
		'href',
		'https://moved-shop.example.test'
	);

	// updating pulls and recreates, and the badge goes
	await expect(stack()).toContainText('Güncelleme hazır');
	await rowMenu(stack(), 'Güncellemeleri indir ve uygula…');
	await expect(dialog).toContainText('Yalnızca imajı değişen');
	await dialog.getByRole('button', { name: 'Güncelle', exact: true }).click();
	await expect(job).toContainText('docker compose -p site-stack pull');
	await expect(job).toContainText('docker compose -p site-stack up');
	await closeJob();
	await expect(stack()).not.toContainText('Güncelleme hazır');

	// the container shows its site, the database offers none
	await page.goto('/docker');
	const web = row(page, 'container-row', 'site-stack-web-1');
	await expect(web.getByTestId('linked-site')).toBeVisible();
	await row(page, 'container-row', 'site-stack-db-1')
		.getByRole('button', { name: /için işlemler$/ })
		.click();
	await expect(page.getByRole('menuitem', { name: 'Günlükler…' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Site ekle…' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await web.getByRole('link', { name: 'site-stack-web-1' }).click();
	await expect(page.getByTestId('container-sites')).toContainText('moved-shop.example.test');
	await expectNoOverflow(page);

	// stopping names the site; the sites page says why it does not answer
	await page.goto('/docker?tab=stacks');
	await rowMenu(stack(), 'Durdur…');
	await expect(confirm.getByTestId('sites-down')).toContainText('moved-shop.example.test');
	await confirm.getByRole('button', { name: 'Durdur', exact: true }).click();
	await expect(job).toContainText('site-stack-web-1 Removed');
	await closeJob();
	await page.goto('/sites?q=Moved');
	const site = row(page, 'site-row', 'Moved');
	await expect(site).toContainText('site-stack/web:80');
	await expect(site).toContainText('Kapsayıcı çalışmıyor');
	// a container that is gone stays chosen while something else is edited
	await rowMenu(site, 'Düzenle…');
	await expect(dialog.getByRole('combobox', { name: 'Kapsayıcı' })).toContainText('site-stack/web');
	await dialog.getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.locator('[data-sonner-toast]', { hasText: 'şu an çalışmıyor' })).toBeVisible();
	await expect(dialog).toBeHidden();
	await rowMenu(site, 'Siteyi sil…');
	await confirm.getByRole('button', { name: 'Siteyi sil' }).click();
	await expect(site).toHaveCount(0);
	await page.goto('/docker?tab=stacks');
	await rowMenu(stack(), 'Sil…');
	await confirm.getByRole('button', { name: 'Yığını sil' }).click();
	await expect(job).toContainText('Removed site-stack');
});

ownTest(
	'a private registry account is checked, listed without its password and removed',
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'one list for the whole panel');
		const { page } = own;
		await page.goto('/docker?tab=settings');
		const card = page.getByTestId('registries');
		await expect(page.getByText('Henüz depo hesabı yok')).toBeVisible();
		await page.getByRole('button', { name: 'Hesap ekle…' }).click();
		const dialog = page.getByRole('dialog', { name: 'Depo hesabı ekle' });
		await expect(dialog.getByLabel('Depo adresi')).toHaveValue('docker.io');
		await dialog.getByLabel('Depo adresi').fill('https://registry.example.com:5000/');
		await dialog.getByRole('textbox', { name: 'Kullanıcı adı' }).fill('ci');
		await dialog.getByLabel('Parola ya da erişim anahtarı').fill('wrong-password');
		await dialog.getByRole('button', { name: 'Hesabı ekle' }).click();
		await expect(dialog).toContainText('Depoya giriş yapılamadı');
		await dialog.getByLabel('Parola ya da erişim anahtarı').fill('right-password');
		await dialog.getByRole('button', { name: 'Hesabı ekle' }).click();
		await expect(dialog).toBeHidden();
		const line = card.locator('[data-host="registry.example.com:5000"]');
		await expect(line).toContainText('ci');
		expect(await page.content()).not.toContain('right-password');
		await expectNoOverflow(page);
		await line.getByRole('button', { name: /hesabını kaldır/ }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('Çalışan kapsayıcılar etkilenmez');
		await confirm.getByRole('button', { name: 'Hesabı kaldır' }).click();
		await expect(page.getByText('Henüz depo hesabı yok')).toBeVisible();
		expect(auditActions()).toEqual(
			expect.arrayContaining(['docker.registry.add', 'docker.registry.remove'])
		);
	}
);
