import { auditActions, readAdmin, withDb } from './auth';
import { expect, expectNoOverflow, test } from './fixtures';

// The Playwright web server runs with ATC_E2E_FAKE_STATS=1 (no agent socket exists in the test env).

test('server page renders with one h1, a title and no horizontal overflow', async ({ page }) => {
	await page.goto('/server');
	await expect(page.locator('h1')).toHaveCount(1);
	await expect(page.locator('h1')).toHaveText('Sunucu');
	await expect(page).toHaveTitle('Genel bakış · Sunucu · ATC Server');
	await expect(page.getByRole('heading', { name: 'Sistem', level: 2 })).toBeVisible();
	await expect(page.getByText('atc-demo')).toBeVisible();
	// what ATC Server itself costs: panel and agent memory, loop delay, database, heavy jobs
	await expect(page.getByRole('heading', { name: 'ATC Server', level: 2 })).toBeVisible();
	await expect(page.getByText('Panel veritabanı')).toBeVisible();
	await expect(page.getByText('0 çalışıyor · 0 sırada')).toBeVisible();
	await expect(page.getByText("Gecikmelerin %99'u 22 ms altında, en fazla 34 ms")).toBeVisible();
	const overflow = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth
	}));
	expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
});

test('sidebar item Sunucu opens the page', async ({ page }) => {
	await page.goto('/');
	const nav = page.locator('[data-slot=sidebar]').first();
	if (!(await nav.isVisible()))
		await page.getByRole('button', { name: 'Menüyü aç veya kapat' }).click();
	await page
		.locator('[data-slot=sidebar]')
		.getByRole('link', { name: 'Sunucu', exact: true })
		.first()
		.click();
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
	// the four resource charts; the ATC Server card adds two once it has a history
	await expect(charts.nth(3)).toBeVisible();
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

// memory and swap, received and sent were told apart by colour alone
test('a chart with more than one line names each line', async ({ page }) => {
	await page.goto('/server');
	const memory = page
		.getByRole('heading', { name: 'Bellek kullanımı', level: 2 })
		.locator('xpath=ancestor::*[@data-slot="card"][1]');
	const legend = memory.getByTestId('chart-legend');
	await expect(legend.getByRole('listitem')).toHaveText(['Bellek', 'Takas']);
	// one line needs no legend
	const cpu = page
		.getByRole('heading', { name: 'İşlemci kullanımı', level: 2 })
		.locator('xpath=ancestor::*[@data-slot="card"][1]');
	await expect(cpu.getByTestId('chart-legend')).toHaveCount(0);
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
	const reload = page.waitForResponse((r) => r.url().includes('/server/__data.json'));
	// the disks card's own button; the remote disks card under it has one too
	await page
		.getByRole('button', { name: 'Yenile' })
		.and(page.locator(':not([data-testid="remote-disks"] *)'))
		.click();
	await reload;
	await expect(rows).toHaveCount(3);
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

test('settings tab changes the time zone, NTP and hostname', async ({ page }, t) => {
	test.skip(t.project.name === 'phone', 'shared fake host state');
	await page.goto('/server?tab=settings');
	await expect(page.getByRole('heading', { name: 'Saat, zaman dilimi ve dil' })).toBeVisible();
	await expect(page.getByTestId('server-local-time')).toContainText('UTC');
	await page.getByRole('combobox', { name: 'Zaman dilimi' }).click();
	await page.getByRole('textbox', { name: 'Zaman dilimi ara…' }).fill('istan');
	await expect(page.getByRole('option')).toHaveCount(1);
	await page.getByRole('option', { name: 'Europe/Istanbul' }).click();
	await page.getByRole('button', { name: 'Zaman dilimini kaydet' }).click();
	await expect(page.getByText('Zaman dilimi Europe/Istanbul olarak ayarlandı')).toBeVisible();
	await expect(page.getByText('Zaman dilimi: Europe/Istanbul')).toBeVisible();

	const ntp = page.getByRole('switch', { name: 'Saati ağdan eşitle' });
	await expect(ntp).toBeChecked();
	await ntp.click();
	await expect(page.getByText('Saat eşitleme kapatıldı')).toBeVisible();
	await expect(page.getByText('Kapalı', { exact: true })).toBeVisible();
	await ntp.click();
	await expect(page.getByText('Saat eşitleme açıldı')).toBeVisible();

	await page.getByRole('button', { name: 'Değiştir…', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Ana makine adı').fill('Bad Host');
	await dialog.getByRole('button', { name: 'Adı kaydet' }).click();
	await expect(dialog.getByText('Geçerli bir ana makine adı girin')).toBeVisible();
	await dialog.getByLabel('Ana makine adı').fill('demo-box');
	await dialog.getByRole('button', { name: 'Adı kaydet' }).click();
	await expect(page.getByText('Ana makine adı demo-box oldu')).toBeVisible();
	await expect(page.getByTestId('server-hostname')).toHaveText('demo-box');
	// restore the shared fake state for the other suites
	await page.getByRole('combobox', { name: 'Zaman dilimi' }).click();
	await page.getByRole('option', { name: 'Etc/UTC' }).click();
	await page.getByRole('button', { name: 'Zaman dilimini kaydet' }).click();
	await expect(page.getByText('Zaman dilimi Etc/UTC olarak ayarlandı')).toBeVisible();
});

test('settings tab changes DNS, the patch time, use of swap and the system language', async ({
	page
}, t) => {
	test.skip(t.project.name === 'phone', 'shared fake host state');
	await page.goto('/server?tab=settings');
	const dns = page.getByTestId('server-dns');
	await expect(dns).toHaveText('10.211.55.1');
	const dialog = page.getByRole('dialog');
	const setDns = async (servers: string) => {
		await page.getByRole('button', { name: "DNS'i değiştir…" }).click();
		await dialog.getByLabel('DNS sunucuları').fill(servers);
		await dialog.getByRole('button', { name: 'Dene ve kaydet' }).click();
	};
	await setDns('dns.google');
	await expect(dialog.getByText('Geçerli IP adresleri girin, en çok 4')).toBeVisible();
	// a server that does not answer changes nothing
	await dialog.getByLabel('DNS sunucuları').fill('1.1.1.1, 192.0.2.1');
	await dialog.getByRole('button', { name: 'Dene ve kaydet' }).click();
	await expect(dialog.getByText('Yanıt vermeyen DNS sunucusu: 192.0.2.1')).toBeVisible();
	await dialog.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(dns).toHaveText('10.211.55.1');
	await setDns('1.1.1.1\n8.8.8.8');
	await expect(page.getByText('DNS sunucuları kaydedildi')).toBeVisible();
	await expect(dns).toHaveText('1.1.1.1, 8.8.8.8');
	await setDns('');
	await expect(dns).toHaveText('10.211.55.1');

	const pick = async (field: string, option: string) => {
		await page.getByLabel(field, { exact: true }).click();
		await page.getByRole('option', { name: option }).click();
	};
	await page.getByRole('tab', { name: 'Güncellemeler', exact: true }).click();
	await expect(page.getByLabel('Yeniden başlatma saati')).toHaveCount(0);
	await pick('Yamaların saati', '03:30');
	await page.getByRole('switch', { name: 'Gerekirse sunucuyu yeniden başlat' }).click();
	await pick('Yeniden başlatma saati', '05:00');
	await page.getByRole('button', { name: 'Saatleri kaydet' }).click();
	await expect(page.getByText('Yama saatleri kaydedildi')).toBeVisible();
	await page.reload();
	await expect(page.getByLabel('Yamaların saati', { exact: true })).toContainText('03:30');
	await expect(page.getByLabel('Yeniden başlatma saati')).toContainText('05:00');
	// the other tests expect a server that does not restart by itself
	await page.getByRole('switch', { name: 'Gerekirse sunucuyu yeniden başlat' }).click();
	await pick('Yamaların saati', '06:00');
	await page.getByRole('button', { name: 'Saatleri kaydet' }).click();
	await expect(page.getByTestId('auto-updates')).toContainText('kendiliğinden yeniden başlamaz');

	await page.getByRole('tab', { name: 'Bellek ve güç' }).click();
	const save = page.getByRole('button', { name: 'Kullanımı kaydet' });
	await expect(save).toBeDisabled();
	await pick('Takas kullanımı', 'Az: yalnızca bellek dolmaya yaklaşınca (10)');
	await save.click();
	await expect(page.getByText('Takas kullanımı değiştirildi')).toBeVisible();

	const guard = page.getByRole('switch', { name: 'Bellek bitince koruma' });
	await expect(guard).toBeChecked();
	await guard.click();
	await expect(page.getByText('Bellek koruması kapatıldı')).toBeVisible();
	await expect(guard).not.toBeChecked();
	await guard.click();
	await expect(page.getByText('Bellek koruması açıldı')).toBeVisible();
	await expect(save).toBeDisabled();

	await page.getByRole('tab', { name: 'Genel', exact: true }).click();
	await page.getByRole('combobox', { name: 'Sistem dili' }).click();
	await page.getByRole('textbox', { name: 'Dil ara…' }).fill('türk');
	await page.getByRole('option', { name: /tr_TR/ }).click();
	await page.getByRole('button', { name: 'Dili kaydet' }).click();
	await expect(page.getByText('Sistem dili tr_TR.UTF-8 oldu')).toBeVisible();
	expect(auditActions()).toEqual(
		expect.arrayContaining([
			'server.dns',
			'server.patchTime',
			'server.swappiness',
			'server.memoryGuard',
			'server.locale'
		])
	);
});

test('settings tab shows the interfaces and changes swap, auto-updates and power', async ({
	page
}, t) => {
	test.skip(t.project.name === 'phone', 'shared fake host state');
	await page.goto('/server?tab=settings');
	const net = page.getByTestId('network-table');
	await expect(net.locator('tr[data-iface="enp0s5"]')).toContainText('10.211.55.6/24');
	await expect(net.locator('tr[data-iface="enp0s5"]')).toContainText('Etkin');
	await expect(net.locator('tr[data-iface="docker0"]')).toContainText('Pasif');

	// one category of settings per view (before: seven unrelated cards in one tab)
	await page.getByRole('tab', { name: 'Bellek ve güç' }).click();
	await expect(page).toHaveURL(/tab=settings&view=power$/);
	await expect(net).toBeHidden();
	await expect(page.getByTestId('server-swap')).toHaveText('4.0 GB');
	await page.getByRole('button', { name: 'Boyutu değiştir…' }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByLabel('Boyut', { exact: true })).toHaveValue('4');
	await dialog.getByLabel('Boyut', { exact: true }).fill('8');
	await dialog.getByRole('button', { name: 'Takas alanını ayarla' }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('new swap file');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(page.getByTestId('server-swap')).toHaveText('8.0 GB');
	await page.getByRole('button', { name: 'Kaldır…' }).click();
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('8.0 GB takas dosyası kapatılır');
	await confirm.getByRole('button', { name: 'Kaldır', exact: true }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(page.getByTestId('server-swap')).toHaveText('0 B');
	await expect(page.getByText('Takas alanı yok')).toBeVisible();

	await page.getByRole('tab', { name: 'Güncellemeler', exact: true }).click();
	const autoCard = page.getByTestId('auto-updates');
	await expect(autoCard.getByTestId('auto-next')).toContainText('2026');
	await expect(autoCard).toContainText('Sunucu kendiliğinden yeniden başlamaz');
	await expect(autoCard).toContainText('Gerekiyor');
	const auto = page.getByRole('switch', { name: 'Güvenlik yamalarını her gün kur' });
	await expect(auto).toBeChecked();
	await auto.click();
	await expect(page.getByText('Otomatik güvenlik güncellemeleri kapatıldı')).toBeVisible();
	await auto.click();
	await expect(page.getByText('Otomatik güvenlik güncellemeleri açıldı')).toBeVisible();

	// restore the shared fake swap for the other suites
	await page.getByRole('tab', { name: 'Bellek ve güç' }).click();
	await page.getByRole('button', { name: 'Boyutu değiştir…' }).click();
	await page.getByRole('dialog').getByLabel('Boyut', { exact: true }).fill('4');
	await page.getByRole('dialog').getByRole('button', { name: 'Takas alanını ayarla' }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(page.getByTestId('server-swap')).toHaveText('4.0 GB');

	await page.getByRole('button', { name: 'Yeniden başlat…' }).click();
	const power = page.getByRole('alertdialog');
	await expect(power).toContainText('1–2 dakika erişilemez');
	await power.getByRole('button', { name: 'Yeniden başlat', exact: true }).click();
	// work of another test may run beside this one: the dialog names it and asks again
	const anyway = power.getByRole('button', { name: 'İşleri kesip yeniden başlat' });
	await expect(anyway.or(page.getByTestId('powering'))).toBeVisible();
	if (await anyway.isVisible()) await anyway.click();
	await expect(page.getByTestId('powering')).toContainText('Sunucu yeniden başlıyor');
	expect(auditActions()).toEqual(
		expect.arrayContaining(['server.swap', 'server.autoUpdates', 'server.reboot'])
	);

	// powering off asks for the account password again; the field is never autofilled
	await page.getByRole('button', { name: 'Kapat…' }).click();
	const off = page.getByRole('alertdialog'); // a danger FormDialog is an alert dialog
	const pw = off.getByLabel('Hesap parolası');
	await expect(pw).toHaveAttribute('type', 'password');
	await expect(pw).toHaveAttribute('autocomplete', 'off');
	await pw.fill('not-the-password');
	await off.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(off.getByRole('alert')).toContainText('Sunucu kapatılmadı.');
	await expect(off.locator('#poweroff-password-error')).toHaveText('Parola hatalı.');
	await pw.fill(readAdmin().password);
	await off.getByRole('button', { name: 'Kapat', exact: true }).click();
	const cut = off.getByRole('checkbox', { name: 'Süren işleri yarıda kes' });
	await expect(cut.or(page.getByText('Sunucu kapanıyor'))).toBeVisible();
	if (await cut.isVisible()) {
		await cut.click();
		await off.getByRole('button', { name: 'Kapat', exact: true }).click();
	}
	await expect(page.getByTestId('powering')).toContainText('Sunucu kapanıyor');
	expect(auditActions()).toEqual(
		expect.arrayContaining(['server.poweroff.denied', 'server.poweroff'])
	);
});

test('the settings tab does not flash the agent warning while its data loads', async ({ page }) => {
	await page.goto('/server');
	await page.route('**/server/__data.json*', async (route) => {
		await new Promise((r) => setTimeout(r, 700));
		await route.continue();
	});
	await page.getByRole('tab', { name: 'Ayarlar' }).click();
	const started = Date.now();
	while (Date.now() - started < 1200) {
		expect(await page.getByTestId('agent-down').count()).toBe(0);
		await page.waitForTimeout(50);
	}
	await expect(page).toHaveURL(/tab=settings$/);
	await expect(page.getByRole('tabpanel').first()).toBeVisible();
	await page.unroute('**/server/__data.json*');
});

test('settings tab proves the security patching run by run', async ({ page }) => {
	await page.goto('/server?tab=settings&view=updates');
	const card = page.getByTestId('patch-runs');
	await expect(card).toContainText('1 yama bekliyor');
	await expect(card.getByTestId('patches-pending')).toContainText('openssl');
	// the pending patches open the Services › Updates part in a dialog, on this page
	await card.getByRole('button', { name: 'Güncellemeleri aç…' }).click();
	const updates = page.getByTestId('updates-dialog');
	await expect(updates.getByRole('button', { name: 'Tümünü yükselt…' })).toBeVisible();
	await updates.getByRole('button', { name: 'Kapat', exact: true }).last().click();
	await expect(page).toHaveURL(/\/server\?tab=settings/);
	const runs = card.getByTestId('patch-run');
	await expect(runs).toHaveCount(4);
	await expect(runs.nth(0)).toContainText('Yeni yama yoktu');
	await expect(runs.nth(0).getByRole('button')).toHaveCount(0);
	await expect(runs.nth(1)).toContainText('Yalnızca indirme');
	await expect(runs.nth(2)).toContainText('1 paket kuruldu');
	await expect(runs.nth(2)).toContainText('1 paket kurulmadı');
	await expect(runs.nth(3)).toContainText('Kurulum başarısız');

	await runs.nth(2).getByRole('button').click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByTestId('patch-packages')).toContainText('1.9.9-1ubuntu2.8');
	await expect(dialog.getByTestId('patch-kept')).toContainText('grub-common');
	await expect(dialog.getByTestId('patch-kept')).toContainText('ayar dosyası');
	await page.keyboard.press('Escape');
	await runs.nth(3).getByRole('button').click();
	await expect(dialog).toContainText('installArchives() failed');
	await expect(dialog.getByTestId('patch-kept')).toContainText('openssl');
});

test('identity card shows the system, finds the public address and keeps a note', async ({
	page
}, t) => {
	test.skip(t.project.name === 'phone', 'shared panel settings');
	// others ask for it too, and it is kept: a measurement of the mail server that ended after its
	// test had cleaned up wrote it again
	withDb((db) => db.prepare("DELETE FROM setting WHERE key = 'public_ip'").run());
	await page.goto('/server?tab=settings');
	const card = page.getByTestId('identity');
	await expect(card.getByTestId('server-os')).toHaveText('Ubuntu 22.04.5 LTS');
	await expect(card).toContainText('Ubuntu Pro aboneliğiyle');
	await expect(card.getByTestId('server-machine')).toHaveText('Sanal sunucu (kvm)');
	await expect(card).toContainText('QEMU · Standard PC');

	// nothing leaves the server before the click
	await expect(card.getByTestId('public-ip')).toHaveCount(0);
	await card.getByRole('button', { name: "Dış IP'yi öğren" }).click();
	await expect(card.getByTestId('public-ip')).toHaveText('8.8.4.4');
	await expect(card.getByRole('button', { name: 'Yeniden sor' })).toBeVisible();

	await card.getByRole('button', { name: 'Not ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Not', { exact: true }).fill('a'.repeat(501));
	await dialog.getByRole('button', { name: 'Notu kaydet' }).click();
	await expect(dialog.getByText('Not en fazla 500 karakter olabilir')).toBeVisible();
	await dialog.getByLabel('Not', { exact: true }).fill('Deneme sunucusu');
	await dialog.getByRole('button', { name: 'Notu kaydet' }).click();
	await expect(card).toContainText('Deneme sunucusu');
	await card.getByRole('button', { name: 'Düzenle…' }).click();
	await dialog.getByLabel('Not', { exact: true }).fill('');
	await dialog.getByRole('button', { name: 'Notu kaydet' }).click();
	await expect(card.getByRole('button', { name: 'Not ekle…' })).toBeVisible();
	expect(auditActions()).toEqual(expect.arrayContaining(['server.note', 'server.publicIp']));
});

// regression: the key of an SFTP server was taken unseen the first time
test('an SFTP server shows who it is before the password is sent to it', async ({ page }, t) => {
	const name = `sftp-${t.project.name}`;
	await page.goto('/server?tab=disks');
	const card = page.getByTestId('remote-disks');
	await card.getByRole('button', { name: 'Uzak disk ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('combobox', { name: 'Tür' }).click();
	await page.getByRole('option', { name: 'SFTP (SSH)' }).click();
	await dialog.getByLabel('Ad', { exact: true }).fill(name);
	await dialog.getByLabel('Sunucu adresi').fill('dosya.test');
	await dialog.getByLabel('Kullanıcı adı').fill('ali');
	await dialog.getByLabel('Parola', { exact: true }).fill('gizli');
	await dialog.getByRole('button', { name: 'Devam et' }).click();
	await expect(dialog.getByTestId('host-key')).toContainText('SHA256:e2eFingerprint');
	await expect(dialog.getByRole('button', { name: 'Dene ve ekle' })).toBeVisible();
	await expectNoOverflow(page);
	// another address is another server
	await dialog.getByLabel('Sunucu adresi').fill('baska.test');
	await expect(dialog.getByTestId('host-key')).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Devam et' }).click();
	await expect(dialog.getByTestId('host-key')).toBeVisible();
	await dialog.getByRole('button', { name: 'Dene ve ekle' }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	const row = card.locator(`[data-testid="remote-disk"][data-name="${name}"]`);
	await row.getByRole('button').click();
	await page.getByRole('menuitem', { name: /^Kaldır/ }).click();
	await page.getByRole('alertdialog').getByRole('button').last().click();
	await expect(row).toHaveCount(0);
});

test('remote disks: refused, added, edited, not answering and removed', async ({ page }, t) => {
	const name = `nas-${t.project.name}`;
	await page.goto('/server?tab=disks');
	const card = page.getByTestId('remote-disks');
	await expect(card.getByRole('heading', { name: 'Uzak diskler' })).toBeVisible();
	const add = card.getByRole('button', { name: 'Uzak disk ekle…' });
	await add.click();
	const dialog = page.getByRole('dialog');
	// the fields follow the kind
	for (const [kind, field] of [
		['NFS', 'Paylaşılan klasör'],
		['S3 uyumlu depo', 'Depo (bucket)'],
		['WebDAV', 'Adres'],
		['SFTP (SSH)', 'Giriş yöntemi'],
		['SMB (Windows, NAS)', 'Paylaşım']
	]) {
		await dialog.getByRole('combobox', { name: 'Tür' }).click();
		await page.getByRole('option', { name: kind }).click();
		await expect(dialog.getByLabel(field, { exact: true })).toBeVisible();
	}
	await dialog.getByLabel('Ad', { exact: true }).fill('Büyük Harf');
	await dialog.getByLabel('Sunucu adresi').fill('wrong.test');
	await dialog.getByLabel('Paylaşım', { exact: true }).fill('ortak');
	await dialog.getByLabel('Kullanıcı adı').fill('ali');
	await dialog.getByLabel('Parola', { exact: true }).fill('gizli');
	const submit = dialog.getByRole('button', { name: 'Dene ve ekle' });
	await submit.click();
	await expect(dialog).toContainText('Küçük harf, rakam ve tire kullanın');
	await dialog.getByLabel('Ad', { exact: true }).fill(name);
	await submit.click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Permission denied');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	const row = card.locator(`[data-testid="remote-disk"][data-name="${name}"]`);
	await expect(row).toHaveCount(0);

	// what was typed is still there after the failure
	await add.click();
	await expect(dialog.getByLabel('Paylaşım', { exact: true })).toHaveValue('ortak');
	await dialog.getByLabel('Sunucu adresi').fill('nas.test');
	await submit.click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(row).toContainText('Bağlı');
	await expect(row).toContainText('//nas.test/ortak');
	// regression: the amounts and the percentage share a line, on phones as well
	const usage = row.getByText(/ \/ 1\.8 TB/).filter({ visible: true });
	const bar = row.getByRole('progressbar').filter({ visible: true });
	const top = (await usage.boundingBox())!.y;
	expect((await bar.boundingBox())!.y - top).toBeLessThan(36);
	await expect(page.locator('body')).not.toContainText('gizli');
	const menu = async (item: string) => {
		await row.getByRole('button').click();
		await page.getByRole('menuitem', { name: item }).click();
	};
	// the folder opens in a dialog, the page stays
	// regression: until the listing arrived the dialog showed an empty folder
	let release = () => {};
	const held = new Promise<void>((r) => (release = r));
	await page.route('**/api/files/view**', async (route) => {
		await held;
		await route.continue();
	});
	await menu('Aç');
	const files = page.getByTestId('disk-files-dialog');
	await expect(files.getByRole('status', { name: 'Yükleniyor' })).toBeVisible();
	await expect(files).not.toContainText('Bu klasör boş');
	release();
	await expect(files).toContainText(`/mnt/${name}`);
	// waits for the held request, which unroute alone would answer under the handler's feet
	await page.unrouteAll({ behavior: 'wait' });
	await expect(files.getByTestId('file-manager')).toHaveAttribute('data-embedded', 'true');
	await expect(page).toHaveURL(/\/server\?tab=disks/);
	await files.getByRole('button', { name: 'Pencereyi kapat' }).click();
	await expect(files).toHaveCount(0);

	// regression: a server that answers but refuses the folder was shown as connected
	await menu('Düzenle…');
	await dialog.getByLabel('Sunucu adresi').fill('rekeyed.test');
	await dialog.getByRole('button', { name: 'Dene ve kaydet' }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(row).toContainText('Klasör okunamıyor');
	await expect(row).toContainText('knownhosts: key mismatch');

	// the password is not sent back, and a blank one keeps it
	await menu('Düzenle…');
	await expect(dialog.getByLabel('Parola', { exact: true })).toHaveValue('');
	await expect(dialog.getByTestId('rdisk-password-state')).toContainText('Ayarlı');
	await dialog.getByLabel('Sunucu adresi').fill('asleep.test');
	await dialog.getByRole('switch', { name: 'Salt okunur' }).click();
	await dialog.getByRole('button', { name: 'Dene ve kaydet' }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(row).toContainText('Sunucu yanıt vermiyor');
	await expect(row).toContainText('Salt okunur');
	await expect(row).toContainText('2 dosya yüklenmeyi bekliyor');
	await menu('Yeniden bağlan');
	await expect(page.getByText('asleep.test:445 does not answer')).toBeVisible();
	const o = await page.evaluate(() => [
		document.documentElement.scrollWidth,
		document.documentElement.clientWidth
	]);
	expect(o[0]).toBeLessThanOrEqual(o[1]);

	// a server that refuses the sign-in is not asked over and over, and the row says so
	await menu('Düzenle…');
	await dialog.getByLabel('Sunucu adresi').fill('refused.test');
	await dialog.getByRole('button', { name: 'Dene ve kaydet' }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(row).toContainText('Bağlı değil');
	await expect(row).toContainText('Kendiliğinden yeniden denenmiyor');

	await menu('Kaldır…');
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('yüklenmemiş 2 dosya kaybolur');
	await confirm.getByRole('button', { name: 'Diski kaldır' }).click();
	await expect(row).toHaveCount(0);
});
