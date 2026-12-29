import {
	auditActions,
	deleteSessionRow,
	injectSession,
	noHorizontalOverflow,
	stackedHeaderActions,
	withDb
} from './auth';
import { expect, test } from './fixtures';

test('settings tabs switch through the URL', { tag: '@phone' }, async ({ page }) => {
	await page.goto('/settings');
	await expect(page.locator('h1')).toHaveCount(1);
	await expect(page.locator('h1')).toHaveText('Ayarlar');
	await expect(page.getByRole('tab', { name: 'Genel' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('tabpanel')).toContainText('Uygulama adı');

	// theme, language and the date format live on the first tab
	for (const title of ['Uygulama', 'Görünüm', 'Tarih ve saat'])
		await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
	await expect(page.getByRole('tab', { name: 'Görünüm' })).toHaveCount(0);
	const width = await noHorizontalOverflow(page);
	expect(width.scroll).toBeLessThanOrEqual(width.client);

	await page.getByRole('tab', { name: 'Hesap' }).click();
	await expect(page).toHaveURL(/\/settings\?tab=account$/);
	await expect(page.getByRole('tab', { name: 'Hesap' })).toHaveAttribute('aria-selected', 'true');
	await expect(page).toHaveTitle(/^Ayarlar · Hesap · .+$/);

	await page.goto('/settings?tab=general');
	await expect(page.getByRole('tab', { name: 'Genel' })).toHaveAttribute('aria-selected', 'true');
	await page.goto('/settings?tab=bogus');
	await expect(page.getByRole('tab', { name: 'Genel' })).toHaveAttribute('aria-selected', 'true');
});

test('saving the app name updates the brand and keeps the tab', async ({ page }, testInfo) => {
	const name = `Atc ${testInfo.project.name}`;
	await page.goto('/settings?tab=general');
	const input = page.getByLabel('Uygulama adı');
	await input.fill(name);
	await page.locator('form[action*="saveName"]').getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.getByRole('status')).toContainText('Uygulama adı kaydedildi.');
	await expect(page.locator('[data-testid="brand"]:visible')).toHaveText(name);
	await expect(page).toHaveURL(/tab=general/);
	await page.reload();
	await expect(input).toHaveValue(name);
	await expect(page).toHaveTitle(new RegExp(`· ${name}$`));

	// Restore the default so other tests see the stock brand.
	await input.fill('ATC Server');
	await page.locator('form[action*="saveName"]').getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.locator('[data-testid="brand"]:visible')).toHaveText('ATC Server');
});

test('the date and time preference changes how every page shows dates', async ({ page }, t) => {
	test.skip(t.project.name === 'phone', 'the preference is shared by both projects');
	const save = async (zone: string, style: RegExp, clock: RegExp) => {
		await page.goto('/settings');
		await page.getByRole('combobox', { name: 'Zaman dilimi' }).click();
		await page.getByRole('textbox', { name: 'Zaman dilimi ara…' }).fill(zone);
		await page.getByRole('option', { name: zone, exact: true }).click();
		await page.getByRole('combobox', { name: 'Tarih biçimi' }).click();
		await page.getByRole('option', { name: style }).click();
		await page.getByRole('combobox', { name: 'Saat biçimi' }).click();
		await page.getByRole('option', { name: clock }).click();
		await page
			.locator('form[action*="saveDateTime"]')
			.getByRole('button', { name: 'Kaydet' })
			.click();
		await expect(page.getByText('Tarih ve saat biçimi kaydedildi.')).toBeVisible();
	};
	try {
		await save('Europe/Istanbul', /Gün\.ay\.yıl/, /12 saat/);
		// the sessions list is rendered on the server with the saved preference
		await page.goto('/settings?tab=security');
		await expect(page.getByRole('tabpanel')).toContainText(
			/\d{2}\.\d{2}\.\d{4} \d{1,2}:\d{2} [AP]M GMT\+3/
		);
	} finally {
		await save('UTC', /Yıl-ay-gün/, /24 saat/);
	}
	await page.goto('/settings?tab=security');
	await expect(page.getByRole('tabpanel')).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
});

test('the sessions card keeps refresh and revoke side by side', async ({ page }) => {
	// a second session makes the "revoke others" button appear beside "refresh"
	const other = injectSession();
	try {
		await page.goto('/settings?tab=security');
		await expect(
			page.getByRole('button', { name: 'Diğer tüm oturumları sonlandır…' })
		).toBeVisible();
		expect(await stackedHeaderActions(page)).toEqual([]);
	} finally {
		deleteSessionRow(other.id);
	}
});

// regression: on a phone the device name and its badge ran over the date next to them
test('the device of a session stays inside its column @phone', async ({ page }, t) => {
	await page.goto('/settings?tab=security');
	const cells = page.getByRole('cell').filter({ hasText: 'Chrome' });
	await expect(cells.filter({ hasText: 'Bu oturum' }).first()).toBeVisible();
	expect(
		await cells.evaluateAll((all) => Math.max(...all.map((e) => e.scrollWidth - e.clientWidth)))
	).toBeLessThanOrEqual(0);
	// nor does the table scroll: the button that closes a session stays in view
	const box = page.getByRole('table', { name: 'Açık oturumlar' }).locator('..');
	for (const width of t.project.name === 'phone' ? [390] : [768, 1024, 1280, 1536]) {
		await page.setViewportSize({ width, height: 900 });
		await expect
			.poll(() => box.evaluate((e) => e.scrollWidth - e.clientWidth), `at ${width} px`)
			.toBeLessThanOrEqual(0);
	}
});

test('the maintenance tab saves retention limits and prunes expired records', async ({ page }) => {
	const old = new Date(Date.now() - 200 * 86_400_000).toISOString();
	withDb((db) =>
		db
			.prepare(
				`insert into notification_event (kind, key, severity, title, body, data, state, count, fired_at)
				 values ('disk.high', '/stale-e2e', 'warning', 'Stale event', '', '{}', 'resolved', 1, ?)`
			)
			.run(old)
	);
	await page.goto('/settings?tab=maintenance');
	await expect(page.getByRole('tab', { name: 'Bakım' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('tabpanel')).toContainText('Kayıt saklama süreleri');
	expect(await stackedHeaderActions(page)).toEqual([]);

	// a value under the minimum is held back by the field itself (min/max on the input)
	const events = page.getByLabel('Bildirim olayları', { exact: true });
	await events.fill('5');
	await page.getByRole('button', { name: 'Kaydet' }).click();
	expect(await events.evaluate((e) => (e as HTMLInputElement).validity.rangeUnderflow)).toBe(true);
	await expect(events).toHaveValue('5');
	await events.fill('120');
	await page.getByLabel('İzleme geçmişi', { exact: true }).fill('365');
	await page.getByLabel('Saklanan sürüm', { exact: true }).fill('8');
	await page.getByLabel('Gece bakımı', { exact: true }).fill('25:00');
	await page.getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.getByText('SS:DD biçiminde bir saat girin')).toBeVisible();
	await page.getByLabel('Gece bakımı', { exact: true }).fill('03:15');
	await page.getByRole('button', { name: 'Kaydet' }).click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Saklama süreleri kaydedildi' })
	).toBeVisible();
	await page.reload();
	await expect(page.getByLabel('Bildirim olayları', { exact: true })).toHaveValue('120');
	await expect(page.getByLabel('Saklanan sürüm', { exact: true })).toHaveValue('8');
	await expect(page.getByLabel('Gece bakımı', { exact: true })).toHaveValue('03:15');
	await expect(page.getByRole('tabpanel')).toContainText('her gün saat 03:15 olunca');
	expect(auditActions()).toContain('settings.maintenance.update');

	// the stale event shows as expired and goes with one prune
	const eventsRow = page.locator('[data-testid="record-row"][data-kind="events"]');
	expect(Number(await eventsRow.getAttribute('data-stale'))).toBeGreaterThanOrEqual(1);
	await eventsRow.getByRole('button', { name: 'Temizle…' }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('Bildirim olayları temizlensin mi?');
	await expect(dialog).toContainText('Son 120 gün tutulur');
	await dialog.getByRole('button', { name: 'Temizle', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByText(/\d+ kayıt silindi/)).toBeVisible();
	await expect(eventsRow).toHaveAttribute('data-stale', '0');
	expect(auditActions()).toContain('settings.maintenance.prune');
	// log files: sizes from the agent, a limit per row and a clear with the size in the confirm
	const logs = page.getByTestId('maintenance-logs');
	await expect(logs.locator('[data-testid="log-row"]')).toHaveCount(3);
	await expect(logs.getByTestId('restores-row')).toContainText('Yedek geri yükleme dizinleri');
	const journal = logs.locator('[data-testid="log-row"][data-kind="journal"]');
	await expect(journal).toContainText('48 MB');
	await expect(journal).toContainText('30 gün, en çok 1024 MB');
	await journal.getByRole('button', { name: 'Temizle…' }).click();
	const clear = page.getByRole('alertdialog');
	await expect(clear).toContainText('48 MB');
	await clear.getByRole('button', { name: 'Temizle', exact: true }).click();
	await expect(clear).toHaveCount(0);
	await expect(page.getByText('Günlük temizlendi, 1.0 MB boşaltıldı')).toBeVisible();
	expect(auditActions()).toContain('settings.logs.clear');
	await page.getByLabel('Sistem günlüğü süresi').fill('14');
	await events.fill('90');
	await page.getByRole('button', { name: 'Kaydet' }).click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Saklama süreleri kaydedildi' })
	).toBeVisible();
	await expect(journal).toContainText('14 gün, en çok 1024 MB');
	await page.getByLabel('Sistem günlüğü süresi').fill('30');
	await page.getByRole('button', { name: 'Kaydet' }).click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Saklama süreleri kaydedildi' })
	).toBeVisible();
});

test(
	'the dependencies tab lists versions and upgrades a package through a job',
	{ tag: '@phone' },
	async ({ page }, t) => {
		await page.goto('/settings?tab=dependencies');
		const rows = page.getByTestId('dependencies').first().getByTestId('dependency-row');
		await expect(rows).toHaveCount(10);
		// everything the installer adds is listed too
		const system = page.getByTestId('system-packages');
		await expect(system.getByTestId('dependency-row')).toHaveCount(15);
		await expect(system).toContainText('build-essential');
		await expect(system).toContainText('gpgv');
		// regression: a record whose name is a link had a taller row than one without
		const height = async (id: string) =>
			(await page.locator(`[data-testid="dependency-row"][data-id="${id}"]`).boundingBox())!.height;
		if (t.project.name === 'desktop') expect(await height('firewall')).toBe(await height('git'));
		const caddyRow = page.locator('[data-testid="dependency-row"][data-id="caddy"]');
		await expect(caddyRow.getByTestId('dependency-state')).toContainText('Çalışıyor');
		await expect(
			page.locator('[data-testid="dependency-row"][data-id="fail2ban"]')
		).toHaveAttribute('data-state', 'stopped');
		await expect(page.locator('[data-testid="dependency-row"][data-id="restic"]')).toContainText(
			'Kurulu değil'
		);
		// panel pieces point at the Updates tab instead of a row upgrade
		await expect(
			page.locator('[data-testid="dependency-row"][data-id="pm2"]').getByRole('button')
		).toHaveCount(0);
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
		expect(await stackedHeaderActions(page)).toEqual([]);
		// the upgrade changes the shared fake state: one project walks it
		if (t.project.name === 'phone') return;

		// a check refreshes the package lists (and lets the fake find the caddy update again)
		await page.getByRole('button', { name: 'Güncellemeleri denetle' }).click();
		await expect(page.getByText('Paket listesi güncellendi')).toBeVisible();
		expect(auditActions()).toContain('settings.deps.check');
		await expect(caddyRow).toContainText('2.10.0');
		await expect(caddyRow).toContainText('Güncel değil');

		// regression: the action knew the pieces of the panel only, and refused every system package
		const curlRow = page.locator('[data-testid="dependency-row"][data-id="curl"]');
		for (const [row, from, to] of [
			[caddyRow, 'caddy paketi 2.10.0', '2.10.2'],
			[curlRow, 'curl paketi 1.0-1', '1.0-1ubuntu1']
		] as const) {
			await row.getByRole('button', { name: 'Güncelle…' }).click();
			const confirm = page.getByRole('alertdialog');
			await expect(confirm).toContainText(`${from} sürümünden ${to}`);
			await confirm.getByRole('button', { name: 'Güncelle', exact: true }).click();
			const job = page.getByTestId('job-dialog');
			await expect(job).toContainText('Tamamlandı');
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();
			await expect(row).toContainText(to);
			await expect(row.getByRole('button', { name: 'Güncelle…' })).toHaveCount(0);
			await expect(row).not.toContainText('Güncelleme var');
		}
		expect(auditActions()).toContain('settings.deps.upgrade');
	}
);
