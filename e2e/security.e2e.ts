import { readFileSync } from 'node:fs';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { auditActions, noHorizontalOverflow } from './auth';
import { expect, ownTest } from './fixtures';

// The Security page runs on the in-process fake host (ATC_E2E_FAKE_STATS=1) that every test file and
// both Playwright projects share, seeded with: firewall installed but off with 2 rules, SSH on port 22
// with password login on, users root / atc (sudo, 1 key) / deploy, fail2ban not installed. The flows
// change it, so they run on the desktop project only, in file order; the phone project checks layout.

const isPhone = (t: TestInfo) => t.project.name === 'phone';
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOe2eTestKeyForTheSecurityPage ci@e2e';

async function expectNoOverflow(page: Page): Promise<void> {
	const o = await noHorizontalOverflow(page);
	expect(o.scroll, 'no horizontal scroll').toBeLessThanOrEqual(o.client);
}

async function userMenu(page: Page, user: string, item: string): Promise<void> {
	await page.getByRole('button', { name: `${user} için işlemler` }).click();
	await page.getByRole('menuitem', { name: item, exact: true }).click();
}

const ruleRow = (page: Page, to: string): Locator =>
	page.getByTestId('rule-row').filter({ has: page.getByText(to, { exact: true }) });

/**
 * A change that can shut somebody out waits to be kept (audit 2026-12-23: it stayed for good, also
 * when it had shut the administrator out). Kept here, so the host every suite shares does not go
 * back to its earlier settings in the middle of a later test.
 */
async function keepChange(page: Page): Promise<void> {
	const waiting = page.getByTestId('undo-waiting');
	await expect(waiting).toBeVisible();
	await waiting.getByRole('button', { name: 'Değişikliği koru' }).click();
	await expect(page.getByText('Değişiklik korundu').last()).toBeVisible();
	await expect(waiting).toHaveCount(0);
}

ownTest.describe.configure({ mode: 'serial' });

ownTest('the security page open right after sign-in without a second code', async ({ own }) => {
	await own.page.goto('/security');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
});

ownTest(
	'the overview lists the findings, jumps to the fix and warns on the home page',
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'shared fake host state');
		const { page } = own;

		await page.goto('/');
		const warning = page.getByTestId('home-security');
		// the test panel is opened over plain http, which is the first thing it says
		await expect(warning).toContainText('4 güvenlik uyarısı');
		// warnings come before the figures
		const tile = (await page.getByText('Çalışma süresi', { exact: true }).boundingBox())!;
		expect((await warning.boundingBox())!.y).toBeLessThan(tile.y);
		await warning.getByRole('link', { name: 'Güvenlik sayfasını aç' }).click();
		await expect(page).toHaveURL(/\/security$/);

		await expect(page.locator('h1')).toHaveText('Güvenlik');
		await expect(page.locator('h1')).toHaveCount(1);
		const codes = await page
			.getByTestId('finding')
			.evaluateAll((els) => els.map((e) => e.dataset.code));
		expect(codes).toEqual([
			'panel_plain_http',
			'firewall_off',
			'ssh_password_on',
			'fail2ban_missing'
		]);
		// regression (audit 2026-12-23): a panel over plain http was nowhere among the warnings
		const plain = page.getByTestId('finding').first();
		await expect(plain).toContainText('Panel düz http ile çalışıyor');
		await expect(plain).toContainText('Yüksek');
		await expect(
			plain.getByRole('link', { name: 'Siteler › Panel adresi sayfasını aç' })
		).toHaveAttribute('href', /\/sites\?tab=panel$/);
		await expect(page.getByTestId('finding').nth(1)).toContainText('Güvenlik duvarı kapalı');
		await expect(page.getByText('Her şey yolunda')).toHaveCount(0);
		await expect(page.getByText('Port 22')).toBeVisible();
		await expect(page.getByText('Parola girişi: Açık · Root: Yalnızca anahtar')).toBeVisible();
		await expectNoOverflow(page);

		await page
			.getByTestId('finding')
			.filter({ hasText: 'fail2ban kurulu değil' })
			.getByRole('link', { name: 'fail2ban sekmesine git' })
			.click();
		await expect(page).toHaveURL(/tab=fail2ban/);
		await expect(page.getByRole('heading', { name: 'fail2ban kurulu değil' })).toBeVisible();
	}
);

ownTest('turns the firewall on through a confirm, adds and deletes rules', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/security?tab=firewall');
	await expect(page.getByText('Rules are not listed')).toHaveCount(0);
	await expect(
		page.getByText('Güvenlik duvarı kapalı olduğu için kurallar listelenmiyor')
	).toBeVisible();
	await expectNoOverflow(page);

	await page.getByRole('switch', { name: 'Güvenlik duvarı' }).click();
	const enable = page.getByRole('dialog');
	await expect(enable).toContainText(
		'22 numaralı SSH portuna ve panelin kullandığı 80/443 web portlarına otomatik izin verilir'
	);
	await expect(enable).toContainText('diğer tüm gelen portlar kapanır');
	// turning it on can shut the administrator out: said before, and it waits to be kept after
	await expect(enable.getByTestId('undo-note')).toContainText('5 dakika deneme süresinde kalır');
	await enable.getByRole('button', { name: 'Duvarı aç' }).click();
	await expect(page.getByText('Güvenlik duvarı açıldı')).toBeVisible();
	const waiting = page.getByTestId('undo-waiting');
	await expect(waiting).toContainText('Güvenlik duvarındaki değişiklik deneme süresinde');
	await expect(waiting).toContainText('korunmazsa güvenlik duvarı önceki durumuna döner');
	await expect(page.getByTestId('undo-left')).toContainText(/Kalan süre: [34] dk \d+ sn/);
	await expectNoOverflow(page);
	// the overview and the home page say that something waits
	await page.goto('/security');
	await expect(
		page.getByTestId('finding').filter({ hasText: 'Güvenlik duvarındaki değişiklik onay bekliyor' })
	).toBeVisible();
	await page.goto('/security?tab=firewall');
	await keepChange(page);
	await page.goto('/security');
	await expect(page.getByTestId('finding').filter({ hasText: 'onay bekliyor' })).toHaveCount(0);
	await page.goto('/security?tab=firewall');
	await expect(page.getByTestId('rule-row')).toHaveCount(2);
	// regression: enabling must open the panel's web ports, not only SSH (the first enable locked the browser out)
	await expect(ruleRow(page, '22/tcp')).toContainText('İzin ver');
	await expect(ruleRow(page, '80,443/tcp')).toContainText('İzin ver');
	await expect(page.getByRole('switch', { name: 'Güvenlik duvarı' })).toBeChecked();

	await page.getByRole('button', { name: 'Kural ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Port', { exact: true }).fill('80;ls');
	await dialog.getByRole('button', { name: 'Kuralı ekle' }).click();
	await expect(dialog.getByText('Geçerli bir port girin')).toBeVisible();
	await expect(dialog.getByLabel('Port', { exact: true })).toHaveValue('80;ls');
	await dialog.getByLabel('Port', { exact: true }).fill('8080');
	await dialog.getByLabel('Kaynak adres').fill('203.0.113.0/24');
	await dialog.getByLabel('Not').fill('dev');
	// a rule that lets in shuts nobody out: nothing about a trial, before or after
	await expect(dialog.getByTestId('undo-note')).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Kuralı ekle' }).click();
	await expect(page.getByText('8080 portu için kural eklendi')).toBeVisible();
	await expect(ruleRow(page, '8080/tcp')).toContainText('203.0.113.0/24');
	await expect(ruleRow(page, '8080/tcp')).toContainText('dev');
	await expect(waiting).toHaveCount(0);

	// one that refuses is on trial; so is taking away one that lets in
	await page.getByRole('button', { name: 'Kural ekle…' }).click();
	await dialog.getByRole('combobox', { name: 'İşlem' }).click();
	await page.getByRole('option', { name: 'Engelle', exact: true }).click();
	await expect(dialog.getByTestId('undo-note')).toBeVisible();
	await dialog.getByLabel('Port', { exact: true }).fill('9000');
	await dialog.getByRole('button', { name: 'Kuralı ekle' }).click();
	await expect(ruleRow(page, '9000/tcp')).toHaveCount(1);
	await expect(waiting).toBeVisible();

	await page.getByRole('button', { name: '8080/tcp kuralını sil' }).click();
	const del = page.getByRole('alertdialog');
	await expect(del).toContainText('8080/tcp');
	await expect(del.getByTestId('undo-note')).toBeVisible();
	await del.getByRole('button', { name: 'Kuralı sil' }).click();
	await expect(page.getByText('8080/tcp kuralı silindi')).toBeVisible();
	await expect(ruleRow(page, '8080/tcp')).toHaveCount(0);

	// not kept: both changes go back together, to the firewall as it was kept last
	await waiting.getByRole('button', { name: 'Önceki ayarlara dön…' }).click();
	const back = page.getByRole('alertdialog');
	await expect(back).toContainText('Güvenlik duvarı önceki durumuna dönsün mü?');
	await expect(back).toContainText('bu değişikliklerden önceki kurallarıyla');
	await back.getByRole('button', { name: 'Önceki ayarlara dön', exact: true }).click();
	await expect(page.getByText('Önceki ayarlara dönüldü')).toBeVisible();
	await expect(ruleRow(page, '8080/tcp')).toHaveCount(1);
	await expect(ruleRow(page, '9000/tcp')).toHaveCount(0);
	await expect(waiting).toHaveCount(0);
	await expect(page.getByTestId('undo-undone')).toContainText(
		'Güvenlik duvarı önceki durumuna döndü'
	);

	// taken away again, and kept this time
	await page.getByRole('button', { name: '8080/tcp kuralını sil' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Kuralı sil' }).click();
	await expect(ruleRow(page, '8080/tcp')).toHaveCount(0);
	await expect(page.getByTestId('undo-undone')).toHaveCount(0);
	await keepChange(page);

	// deleting the only rule for the SSH port warns first, then the page flags the closed port
	await page.getByRole('button', { name: '22/tcp kuralını sil' }).click();
	const sshDel = page.getByRole('alertdialog');
	await expect(sshDel).toContainText('22 numaralı SSH portuna izin veriyor');
	await sshDel.getByRole('button', { name: 'Kuralı sil' }).click();
	await expect(page.getByTestId('ssh-closed')).toContainText('22 numaralı SSH portuna izin veren');
	await page.getByRole('button', { name: 'Kural ekle…' }).click();
	await page.getByRole('dialog').getByLabel('Port', { exact: true }).fill('22');
	await page.getByRole('dialog').getByRole('button', { name: 'Kuralı ekle' }).click();
	await expect(page.getByTestId('ssh-closed')).toHaveCount(0);
	await keepChange(page);

	// turning it off states the exposure; cancel keeps it on
	await page.getByRole('switch', { name: 'Güvenlik duvarı' }).click();
	const disable = page.getByRole('alertdialog');
	await expect(disable).toContainText('tamamen açıkta kalır');
	await disable.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(page.getByRole('switch', { name: 'Güvenlik duvarı' })).toBeChecked();
	expect(auditActions()).toEqual(
		expect.arrayContaining([
			'security.firewall.enable',
			'security.firewall.rule.add',
			'security.firewall.rule.delete',
			'security.undo.keep',
			'security.undo.now'
		])
	);
});

ownTest('refuses to turn password login off without a key, then allows it', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;

	// atc is the only sudo user with a key: remove it through the keys dialog
	await page.goto('/security?tab=users');
	await userMenu(page, 'atc', 'SSH anahtarları…');
	const keys = page.getByTestId('keys-dialog');
	await expect(keys.locator('code')).toContainText('SHA256:fakeFingerprintAtcLaptop');
	await expect(keys).toContainText('atc@laptop');
	await keys.getByRole('button', { name: /anahtarını kaldır$/ }).click();
	const remove = page.getByRole('alertdialog');
	await expect(remove).toContainText('SHA256:fakeFingerprintAtcLaptop');
	await remove.getByRole('button', { name: 'Anahtarı kaldır' }).click();
	await expect(page.getByText('atc için anahtar kaldırıldı')).toBeVisible();
	await expect(keys.getByTestId('keys-empty')).toBeVisible();
	await keys.getByRole('button', { name: 'Kapat' }).first().click();
	await expect(page.getByTestId('user-row').filter({ hasText: 'atc' })).toContainText('0 anahtar');

	await page.goto('/security?tab=ssh');
	await expect(page.getByText('Anahtarı olan bir sudo kullanıcısı yok')).toBeVisible();
	await page.getByRole('switch', { name: 'Parola ile giriş' }).click();
	const confirm = page.getByRole('dialog');
	await expect(confirm).toContainText('anahtarınızın olduğundan emin olun');
	await expect(confirm).toContainText('SSH servisi yeniden yüklenir');
	await confirm.getByRole('button', { name: 'Kaydet ve yeniden yükle' }).click();
	await expect(confirm.getByRole('alert')).toContainText('anahtarı olan bir sudo kullanıcısı yok');
	await confirm.getByRole('button', { name: 'Vazgeç' }).click();
	await expect(page.getByRole('switch', { name: 'Parola ile giriş' })).toBeChecked();

	// add the key back (an invalid line is rejected inside the dialog)
	await page.goto('/security?tab=users');
	await userMenu(page, 'atc', 'SSH anahtarları…');
	await page.getByRole('button', { name: 'Anahtar ekle…' }).click();
	const add = page.getByRole('dialog').last();
	// how to make the key on one's own computer, each command with a copy button
	const howto = add.getByTestId('key-howto');
	await expect(howto).toContainText('ssh-keygen -t ed25519');
	await expect(howto).toContainText('cat ~/.ssh/id_ed25519.pub');
	await expect(howto).toContainText('Get-Content $env:USERPROFILE\\.ssh\\id_ed25519.pub');
	await expect(howto).toContainText(`atc@${new URL(page.url()).hostname}`);
	await expect(howto.getByRole('button', { name: /kopyala/i })).toHaveCount(4);
	// opens at the medium size, the steps start at the dialog's edge
	await expect(add).toHaveAttribute('data-size', 'md');
	expect(await howto.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe('0px');
	await expectNoOverflow(page);
	await add.getByLabel('Açık anahtar', { exact: true }).fill('this is not a key, not even close');
	await add.getByRole('button', { name: 'Anahtarı ekle' }).click();
	await expect(add.getByText('Geçerli bir açık anahtar girin')).toBeVisible();
	await add.getByLabel('Açık anahtar', { exact: true }).fill(KEY);
	await add.getByRole('button', { name: 'Anahtarı ekle' }).click();
	await expect(page.getByText('atc için anahtar eklendi')).toBeVisible();
	await expect(page.getByTestId('keys-dialog')).toContainText('ci@e2e');

	// automatic: the server makes the pair, adds the public half, the private half is downloaded once
	await page.getByRole('button', { name: 'Anahtar ekle…' }).click();
	const auto = page.getByRole('dialog').last();
	await auto.getByRole('tab', { name: 'Otomatik' }).click();
	await expect(auto).toContainText('gizli anahtarı bir kez indirirsiniz');
	await auto.getByRole('button', { name: 'Anahtar üret' }).click();
	await expect(page.getByText('atc için anahtar üretildi ve eklendi')).toBeVisible();
	const made = auto.getByTestId('key-generated');
	await expect(made).toContainText('Gizli anahtarı şimdi indirin');
	const host = new URL(page.url()).hostname;
	await expect(made).toContainText(`ssh -i ~/.ssh/id_ed25519_${host}_atc`);
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		made.getByRole('button', { name: 'Gizli anahtarı indir' }).click()
	]);
	expect(download.suggestedFilename()).toBe(`id_ed25519_${host}_atc`);
	const file = await download.path();
	expect(readFileSync(file, 'utf8')).toMatch(/^-----BEGIN OPENSSH PRIVATE KEY-----\n/);
	// the made key stays on screen: no second key, no switching tabs until the dialog closes
	await expect(auto.getByRole('button', { name: 'Anahtar üret' })).toBeDisabled();
	await expect(auto.getByRole('tab')).toHaveCount(0);
	await auto.getByRole('button', { name: 'Kapat' }).last().click();
	await expect(page.getByTestId('keys-dialog')).toContainText(`atc@${host}`);
	expect(auditActions()).toContain('security.ssh.key.generate');
	// removed again: the lockout check below needs atc down to one key
	await page
		.getByTestId('keys-dialog')
		.getByRole('row')
		.filter({ hasText: `atc@${host}` })
		.getByRole('button', { name: /anahtarını kaldır$/ })
		.click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Anahtarı kaldır' }).click();
	await expect(page.getByTestId('keys-dialog')).not.toContainText(`atc@${host}`);
	await page.getByTestId('keys-dialog').getByRole('button', { name: 'Kapat' }).first().click();

	await page.goto('/security?tab=ssh');
	await expect(page.getByText('Anahtarı olan sudo kullanıcıları: atc.')).toBeVisible();
	await page.getByRole('switch', { name: 'Parola ile giriş' }).click();
	// no password any more can shut somebody out: on trial
	await expect(page.getByRole('dialog').getByTestId('undo-note')).toContainText(
		'10 dakika deneme süresinde kalır'
	);
	await page.getByRole('dialog').getByRole('button', { name: 'Kaydet ve yeniden yükle' }).click();
	await expect(page.getByText('SSH ayarları kaydedildi')).toBeVisible();
	await expect(page.getByRole('switch', { name: 'Parola ile giriş' })).not.toBeChecked();
	await expect(page.getByTestId('undo-waiting')).toContainText(
		'SSH ayarlarındaki değişiklik deneme süresinde'
	);
	await expect(page.getByTestId('undo-waiting')).toContainText(
		'yeni bir SSH oturumu açabildiğinizi görün'
	);
	await keepChange(page);

	// the last keyed sudo user keeps its key while password login is off
	await page.goto('/security?tab=users');
	await userMenu(page, 'atc', 'SSH anahtarları…');
	await page
		.getByTestId('keys-dialog')
		.getByRole('button', { name: /anahtarını kaldır$/ })
		.click();
	const guard = page.getByRole('alertdialog');
	await guard.getByRole('button', { name: 'Anahtarı kaldır' }).click();
	await expect(guard.getByRole('alert')).toContainText('erişim kaybolurdu');
	await guard.getByRole('button', { name: 'Vazgeç' }).click();
	await page.keyboard.press('Escape');

	// back on: the shared host keeps its password login for the next runs
	await page.goto('/security?tab=ssh');
	await page.getByRole('switch', { name: 'Parola ile giriş' }).click();
	// a password again shuts nobody out: nothing is on trial
	await expect(page.getByRole('dialog').getByTestId('undo-note')).toHaveCount(0);
	await page.getByRole('dialog').getByRole('button', { name: 'Kaydet ve yeniden yükle' }).click();
	await expect(page.getByRole('switch', { name: 'Parola ile giriş' })).toBeChecked();
	await expect(page.getByTestId('undo-waiting')).toHaveCount(0);
	expect(auditActions()).toEqual(
		expect.arrayContaining([
			'security.ssh.key.remove',
			'security.ssh.key.add',
			'security.ssh.config'
		])
	);
});

ownTest('changes the ssh port after a confirm that names the effects', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/security?tab=ssh');
	const save = page.getByRole('button', { name: 'Kaydet…' });
	await expect(save).toBeDisabled();
	await page.getByLabel('SSH portu').fill('2222');
	await expect(save).toBeEnabled();
	await save.click();
	const confirm = page.getByRole('dialog');
	await expect(confirm).toContainText('port 2222');
	await expect(confirm).toContainText('yeni port için güvenlik duvarı kuralı eklenir');
	await expect(confirm).toContainText('anahtarınızın olduğundan emin olun');
	await expect(confirm.getByTestId('undo-note')).toBeVisible();
	await confirm.getByRole('button', { name: 'Kaydet ve yeniden yükle' }).click();
	await expect(page.getByText('SSH ayarları kaydedildi')).toBeVisible();
	await expect(page.getByLabel('SSH portu')).toHaveValue('2222');

	// nothing left to save: the refreshed page data has arrived
	await expect(save).toBeDisabled();
	// a port nobody may reach from outside: not kept, SSH goes back to the port that worked
	const waiting = page.getByTestId('undo-waiting');
	await expect(page.getByTestId('undo-left')).toContainText(/Kalan süre: [89] dk \d+ sn/);
	await waiting.getByRole('button', { name: 'Önceki ayarlara dön…' }).click();
	const back = page.getByRole('alertdialog');
	await expect(back).toContainText('SSH önceki ayarlarına dönsün mü?');
	await back.getByRole('button', { name: 'Önceki ayarlara dön', exact: true }).click();
	await expect(page.getByText('Önceki ayarlara dönüldü')).toBeVisible();
	await expect(page.getByLabel('SSH portu')).toHaveValue('22');
	await expect(page.getByTestId('undo-undone')).toContainText('SSH önceki ayarlarına döndü');
	await expect(waiting).toHaveCount(0);
	await expectNoOverflow(page);

	// moved again and kept, then back where the other suites expect it
	for (const port of ['2222', '22']) {
		await page.getByLabel('SSH portu').fill(port);
		await save.click();
		await page.getByRole('dialog').getByRole('button', { name: 'Kaydet ve yeniden yükle' }).click();
		await expect(page.getByLabel('SSH portu')).toHaveValue(port);
		await expect(save).toBeDisabled();
		await keepChange(page);
	}
	await expect(page.getByTestId('undo-undone')).toHaveCount(0);
	expect(auditActions()).toEqual(
		expect.arrayContaining(['security.undo.now', 'security.undo.keep'])
	);
});

// regression: "Yalnızca anahtar" for root was saved without root having any key
ownTest('refuses key-only root login while root has no key, at the field', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/security?tab=ssh');
	const save = page.getByRole('button', { name: 'Kaydet…' });
	const rootLogin = page.getByRole('combobox', { name: 'Root girişi' });
	// root login off (nothing needs a key for that)
	await rootLogin.click();
	await page.getByRole('option', { name: 'Kapalı' }).click();
	await save.click();
	await page.getByRole('dialog').getByRole('button', { name: 'Kaydet ve yeniden yükle' }).click();
	await expect(page.getByText('SSH ayarları kaydedildi')).toBeVisible();
	// less for root is on trial like every change that can shut somebody out
	await keepChange(page);
	// key only: root has no key, so it is said at the field and nothing is asked or saved
	await rootLogin.click();
	await page.getByRole('option', { name: 'Yalnızca anahtar' }).click();
	await save.click();
	await expect(page.getByText('Kaydedilmedi: root kullanıcısının anahtarı yok')).toBeVisible();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.reload();
	await expect(rootLogin).toContainText('Kapalı');
});

ownTest('changes a password and a sudo right with confirms', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/security?tab=users');
	await expect(page.getByTestId('user-row')).toHaveCount(3);
	await expect(page.getByTestId('user-row').filter({ hasText: 'deploy' })).toContainText(
		'Standart'
	);
	await expectNoOverflow(page);

	await userMenu(page, 'deploy', 'Parola değiştir…');
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('eski parola hemen geçersiz olur');
	await dialog.getByLabel('Yeni parola', { exact: true }).fill('short');
	await dialog.getByLabel('Yeni parola (tekrar)').fill('short');
	await dialog.getByRole('button', { name: 'Parolayı değiştir' }).click();
	await expect(dialog.getByText('Parola en az 12 karakter olmalı.')).toBeVisible();
	await dialog.getByLabel('Yeni parola', { exact: true }).fill('a-long-password-1');
	await dialog.getByLabel('Yeni parola (tekrar)').fill('a-long-password-2');
	await dialog.getByRole('button', { name: 'Parolayı değiştir' }).click();
	await expect(dialog.getByText('Parolalar aynı değil.')).toBeVisible();
	await dialog.getByLabel('Yeni parola (tekrar)').fill('a-long-password-1');
	await dialog.getByRole('button', { name: 'Parolayı değiştir' }).click();
	await expect(page.getByText('deploy parolası değiştirildi')).toBeVisible();

	await userMenu(page, 'deploy', 'Sudo ver…');
	const grant = page.getByRole('dialog');
	await expect(grant).toContainText('root yetkisiyle komut çalıştırabilir');
	await grant.getByRole('button', { name: 'Sudo ver' }).click();
	await expect(page.getByTestId('user-row').filter({ hasText: 'deploy' })).toContainText('Sudo');
	await userMenu(page, 'deploy', 'Sudo kaldır…');
	const revoke = page.getByRole('alertdialog');
	await expect(revoke).toContainText('sudo hemen çalışmayı bırakır');
	await revoke.getByRole('button', { name: 'Sudo kaldır' }).click();
	await expect(page.getByText('deploy sudo yetkisini kaybetti')).toBeVisible();

	// root and the last sudo user cannot lose sudo
	await page.getByRole('button', { name: 'atc için işlemler' }).click();
	await expect(page.getByRole('menuitem', { name: 'Sudo kaldır…' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'root için işlemler' }).click();
	await expect(page.getByRole('menuitem', { name: 'Sudo kaldır…' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await page.keyboard.press('Escape');
	const audits = auditActions();
	expect(audits).toEqual(
		expect.arrayContaining([
			'security.user.password',
			'security.user.sudo.grant',
			'security.user.sudo.revoke'
		])
	);
});

ownTest('installs fail2ban as a job, saves its settings, bans and unbans', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/security?tab=fail2ban');
	const card = page.getByTestId('fail2ban-install');
	await expect(card).toContainText('fail2ban kurulu değil');
	await expect(card).toContainText('paket deposundan kurulur');
	await expectNoOverflow(page);

	await page.getByRole('button', { name: "fail2ban'ı kur…" }).click();
	const confirm = page.getByRole('dialog');
	await expect(confirm).toContainText('Mevcut servisler ve dosyalar değişmez');
	await confirm.getByRole('button', { name: "fail2ban'ı kur", exact: true }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Setting up fail2ban');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat' }).click();

	await expect(page.getByTestId('f2b-state')).toContainText('Çalışıyor');
	await expect(page.getByTestId('jail-row').filter({ hasText: 'sshd' })).toContainText(
		'1 şimdi · 12 toplam'
	);
	await expect(page.getByTestId('fail2ban-install')).toHaveCount(0);

	// regression: a reload that brings the same settings wiped what was being typed
	await page.getByLabel('En fazla hata').fill('7');
	const reloaded = page.waitForResponse((r) => r.url().includes('__data.json'));
	await page.getByRole('button', { name: 'Yenile' }).first().click();
	await (await reloaded).finished();
	await page.waitForTimeout(300);
	await expect(page.getByLabel('En fazla hata')).toHaveValue('7');

	await page.getByLabel('En fazla hata').fill('3');
	await page.getByLabel('Yasak süresi').fill('nope');
	await page.getByRole('button', { name: 'Kaydet…' }).click();
	const cfg = page.getByRole('dialog');
	await expect(cfg).toContainText('3 hata');
	await cfg.getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(cfg.getByRole('alert')).toContainText('Süre biçimi geçersiz');
	await cfg.getByRole('button', { name: 'Vazgeç' }).click();
	await page.getByLabel('Yasak süresi').fill('2h');
	await page.getByRole('button', { name: 'Kaydet…' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByText('fail2ban ayarları kaydedildi')).toBeVisible();
	await expect(page.getByLabel('Yasak süresi')).toHaveValue('2h');

	// addresses that are never banned: checked one by one, and the page's own address in one click
	const never = page.getByLabel("Asla yasaklanmayacak IP'ler");
	// the saved settings come back with the page's refresh: typing before it would be reset
	await expect(page.getByRole('button', { name: 'Kaydet…' })).toBeDisabled();
	await never.fill('2.57.121.112\n10.0.0.300');
	await page.getByRole('button', { name: 'Kaydet…' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByRole('dialog').getByRole('alert')).toContainText(
		'"10.0.0.300" geçerli bir IP'
	);
	await page.getByRole('dialog').getByRole('button', { name: 'Vazgeç' }).click();
	await never.fill('2.57.121.112');
	await page.getByRole('button', { name: /^Benim IP'mi ekle/ }).click();
	await expect(page.getByRole('button', { name: /^Benim IP'mi ekle/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'Kaydet…' }).click();
	await expect(page.getByRole('dialog')).toContainText('Asla yasaklanmayacak: 2.57.121.112, ');
	await page.getByRole('dialog').getByRole('button', { name: 'Kaydet', exact: true }).click();
	await expect(page.getByText('fail2ban ayarları kaydedildi').first()).toBeVisible();
	await expect(never).toHaveValue(/^2\.57\.121\.112\n\S+$/);
	await expectNoOverflow(page);

	await page.getByRole('button', { name: 'IP yasakla…' }).click();
	const ban = page.getByRole('dialog');
	await ban.getByLabel('IP adresi').fill('999.1.1.1');
	await ban.getByRole('button', { name: "IP'yi yasakla" }).click();
	await expect(ban.getByText('Geçerli bir IPv4 veya IPv6 adresi girin.')).toBeVisible();
	await ban.getByLabel('IP adresi').fill('203.0.113.9');
	await ban.getByRole('button', { name: "IP'yi yasakla" }).click();
	await expect(page.getByText('203.0.113.9 yasaklandı')).toBeVisible();
	// past the first page of a long list: found through the search
	await page.getByLabel('IP ya da jail ara').fill('203.0.113.9');
	const row = page.getByTestId('banned-row').filter({ hasText: '203.0.113.9' });
	await expect(row).toBeVisible();

	await row.getByRole('button', { name: '203.0.113.9 yasağını kaldır' }).click();
	const unban = page.getByRole('dialog');
	await expect(unban).toContainText('sshd jail');
	await unban.getByRole('button', { name: 'Yasağı kaldır', exact: true }).click();
	await expect(page.getByText('203.0.113.9 yasağı kaldırıldı')).toBeVisible();
	await expect(page.getByTestId('banned-row').filter({ hasText: '203.0.113.9' })).toHaveCount(0);

	// a long list comes a page at a time as it is scrolled, and is searched on the server
	await page.getByLabel('IP ya da jail ara').fill('');
	const rows = page.getByTestId('banned-row');
	await expect(rows).toHaveCount(100);
	await page.getByTestId('load-more').scrollIntoViewIfNeeded();
	await expect(rows).toHaveCount(150);
	await expect(page.getByTestId('load-more')).toHaveCount(0);
	await page.getByLabel('IP ya da jail ara').fill('198.51.100.15');
	await expect(rows).toHaveCount(2);
	await expect(page).toHaveURL(/[?&]q=198\.51\.100\.15/);
	await page.getByLabel('IP ya da jail ara').fill('');
	await expect(rows).toHaveCount(100);

	// each setting says what it means
	await expect(page.getByText('10 dakika içinde 5 yanlış giriş yapan IP yasaklanır')).toBeVisible();
	// regression: once on, fail2ban could not be switched off
	const onOff = page.getByRole('switch', { name: 'fail2ban açık' });
	await onOff.click();
	const off = page.getByRole('alertdialog');
	await expect(off).toContainText('Şu anki yasaklar kalkar');
	await off.getByRole('button', { name: "fail2ban'ı kapat" }).click();
	await expect(page.getByText('fail2ban kapatıldı')).toBeVisible();
	await expect(page.getByTestId('f2b-state')).toContainText('Durdu');
	await expect(onOff).not.toBeChecked();
	await onOff.click();
	await page.getByRole('dialog').getByRole('button', { name: "fail2ban'ı aç" }).click();
	await expect(page.getByText('fail2ban açıldı')).toBeVisible();
	await expect(page.getByTestId('f2b-state')).toContainText('Çalışıyor');
	expect(auditActions()).toEqual(
		expect.arrayContaining(['security.fail2ban.disable', 'security.fail2ban.enable'])
	);
	expect(auditActions()).toEqual(
		expect.arrayContaining([
			'security.fail2ban.install',
			'security.fail2ban.config',
			'security.fail2ban.ban',
			'security.fail2ban.unban'
		])
	);
});

ownTest('the overview shows what is left after the fixes', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/security');
	const codes = await page
		.getByTestId('finding')
		.evaluateAll((els) => els.map((e) => e.dataset.code));
	expect(codes).toEqual(['panel_plain_http', 'ssh_password_on']);
	await page.goto('/');
	await expect(page.getByTestId('home-security')).toContainText('2 güvenlik uyarısı');
});

ownTest(
	'every security tab fits the screen without sideways scrolling',
	{ tag: '@phone' },
	async ({ own }) => {
		const { page } = own;
		for (const tab of ['overview', 'firewall', 'ssh', 'users', 'fail2ban']) {
			await page.goto(`/security?tab=${tab}`);
			await expect(page.locator('h1')).toHaveCount(1);
			await expectNoOverflow(page);
		}
		await page.goto('/security?tab=users');
		await userMenu(page, 'atc', 'SSH anahtarları…');
		await expect(page.getByTestId('keys-dialog')).toBeVisible();
		await expectNoOverflow(page);
	}
);

ownTest('creates and deletes a shell user with confirms', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake host state');
	const { page } = own;
	await page.goto('/security?tab=users');
	await page.getByRole('button', { name: 'Kullanıcı ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Kullanıcı adı').fill('Bad Name');
	await dialog.getByLabel('Yeni parola', { exact: true }).fill('a-long-password-1');
	await dialog.getByLabel('Yeni parola (tekrar)').fill('a-long-password-1');
	await dialog.getByRole('button', { name: 'Kullanıcıyı oluştur' }).click();
	await expect(dialog.getByText('Geçerli bir kullanıcı adı girin')).toBeVisible();
	await dialog.getByLabel('Kullanıcı adı').fill('e2e-user');
	await dialog.getByLabel('Sudo yetkisi ver').check();
	await dialog.getByRole('button', { name: 'Kullanıcıyı oluştur' }).click();
	await expect(page.getByText('e2e-user kullanıcısı oluşturuldu')).toBeVisible();
	const row = page.getByTestId('user-row').filter({ hasText: 'e2e-user' });
	await expect(row).toContainText('Sudo');

	await userMenu(page, 'e2e-user', 'Kullanıcıyı sil…');
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('Ev dizini yalnızca işaretlerseniz silinir');
	await confirm.getByLabel('Ev dizinini de sil').check();
	await confirm.getByRole('button', { name: 'Kullanıcıyı sil', exact: true }).click();
	await expect(page.getByText('e2e-user kullanıcısı silindi')).toBeVisible();
	await expect(row).toHaveCount(0);
	expect(auditActions()).toEqual(
		expect.arrayContaining(['security.user.create', 'security.user.delete'])
	);
});
