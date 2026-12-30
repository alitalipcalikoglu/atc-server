import type { Page } from '@playwright/test';
import { auditActions, withDb } from './auth';
import { closeToasts, expect, ownTest, expectNoOverflow } from './fixtures';

// Server › VPN runs on the in-process fake WireGuard (ATC_E2E_FAKE_STATS=1): installing only flips
// a flag, the first device reads as connected. The VPN is shared state: each project starts
// without one.
const SITE = 'vpn-e2e';

/** VPN-only rules need the firewall: turns the fake one on unless an earlier suite did. */
async function firewallOn(page: Page): Promise<void> {
	await page.goto('/security?tab=firewall');
	const sw = page.getByRole('switch', { name: 'Güvenlik duvarı' });
	if (await sw.isChecked()) return;
	await sw.click();
	await page.getByRole('dialog').getByRole('button', { name: 'Duvarı aç' }).click();
	await expect(sw).toBeChecked();
	// turning it on is on trial: kept, or it would be off again in the middle of a later test
	await page.getByTestId('undo-waiting').getByRole('button', { name: 'Değişikliği koru' }).click();
	await expect(page.getByTestId('undo-waiting')).toHaveCount(0);
}

function forgetVpn(): void {
	withDb((db) => {
		db.prepare(`delete from vpn_rule`).run();
		db.prepare(`delete from vpn_device`).run();
		db.prepare(`delete from setting where key = 'vpn'`).run();
		db.prepare(`delete from site where id = ?`).run(SITE);
	});
}

// One after another: they share one stand-in of the server (or one row of the database), and a later
// test starts from what the one before it left.
ownTest.describe.configure({ mode: 'serial' });

ownTest('the VPN is installed, set up and hands a device its file once', async ({ own }) => {
	const { page } = own;
	forgetVpn();
	await page.goto('/server?tab=vpn');
	await expect(page.locator('h1')).toHaveCount(1);
	await expect(page).toHaveTitle(/VPN/);
	await expect(page.getByRole('tab', { name: 'VPN' })).toHaveAttribute('aria-selected', 'true');
	await expectNoOverflow(page);

	const install = page.getByTestId('vpn-install');
	if (await install.isVisible()) {
		await install.getByRole('button', { name: "WireGuard'ı kur…" }).click();
		const confirm = page.getByRole('dialog');
		await expect(confirm).toContainText('wireguard-tools ve dnsmasq-base');
		await confirm.getByRole('button', { name: 'Kur', exact: true }).click();
		await expect(page.getByText('WireGuard tools and dnsmasq installed')).toBeVisible();
		await page
			.getByRole('dialog')
			.getByRole('button', { name: 'Kapat', exact: true })
			.last()
			.click();
	}

	await page.getByTestId('vpn-setup').getByRole('button', { name: "VPN'i kur…" }).click();
	const setup = page.getByRole('dialog');
	await expect(setup.getByLabel('UDP portu')).toHaveValue('51820');
	await expect(setup.getByLabel('Alt ağ')).toHaveValue('10.88.0.0/24');
	// the server's public IP is offered, never the panel's domain (it may sit behind a proxy)
	await expect(setup.getByLabel('Bağlantı adresi')).toHaveValue('8.8.4.4');
	// regression: an address behind Cloudflare's proxy is refused, devices could never connect
	await setup.getByLabel('Bağlantı adresi').fill('172.67.172.159');
	await setup.getByRole('button', { name: 'Kur', exact: true }).click();
	await expect(setup.getByText("Bu adres Cloudflare proxy'sine çıkıyor").first()).toBeVisible();
	await setup.getByLabel('Alt ağ').fill('8.8.8.0/24');
	await setup.getByLabel('Bağlantı adresi').fill('vpn.example.test');
	await setup.getByRole('button', { name: 'Kur', exact: true }).click();
	await expect(setup.getByText('Özel bir IPv4 ağı girin').first()).toBeVisible();
	await expect(setup.getByLabel('Bağlantı adresi')).toHaveValue('vpn.example.test');
	await setup.getByLabel('Alt ağ').fill('10.88.0.0/24');
	await setup.getByRole('button', { name: 'Kur', exact: true }).click();
	await expect(page.getByText('VPN kuruldu')).toBeVisible();

	const server = page.getByTestId('vpn-server');
	await expect(server).toContainText('Çalışıyor');
	await expect(server).toContainText('10.88.0.1');
	await expect(server).toContainText('vpn.example.test:51820');
	await expect(page.getByRole('switch', { name: 'VPN açık' })).toBeChecked();

	// a device: its file and QR code are shown once, the private key is never stored
	await page.getByTestId('vpn-device-add').click();
	const add = page.getByRole('dialog');
	await add.getByLabel('Ad').fill('Dizüstü');
	await add.getByRole('button', { name: 'Ekle', exact: true }).click();
	const file = page.getByTestId('vpn-device-file');
	await expect(file).toContainText('Bu dosya bir daha gösterilmez');
	await expect(page.getByTestId('vpn-qr').locator('svg')).toBeVisible();
	const conf = (await page.getByTestId('vpn-conf').textContent()) ?? '';
	expect(conf).toContain('Address = 10.88.0.2/32');
	expect(conf).toContain('Endpoint = vpn.example.test:51820');
	expect(conf).toContain('AllowedIPs = 10.88.0.0/24');
	expect(conf).toContain('DNS = 10.88.0.1');
	const privateKey = /PrivateKey = (\S+)/.exec(conf)?.[1] ?? '';
	expect(privateKey).toHaveLength(44);
	const download = page.waitForEvent('download');
	await page.getByRole('button', { name: 'Dizustu.conf dosyasını indir' }).click();
	expect((await download).suggestedFilename()).toBe('Dizustu.conf');
	await page.getByRole('button', { name: 'Dosyayı aldım, kapat' }).click();
	const stored = withDb((db) => JSON.stringify(db.prepare(`select * from vpn_device`).all()));
	expect(stored).not.toContain(privateKey);
	expect(JSON.stringify(auditActions())).not.toContain(privateKey);

	const row = page.locator('[data-testid="vpn-device-row"][data-name="Dizüstü"]');
	await expect(row).toContainText('10.88.0.2');
	await expect(row.getByTestId('vpn-device-state')).toContainText('Bağlı');
	await expect(row.getByTestId('vpn-device-state')).toContainText('Son el sıkışma');

	// regression: on a phone the state column took the whole width, the name
	// beside it broke letter by letter and the card scrolled sideways
	const desktop = page.viewportSize();
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(row.getByTestId('vpn-device-state')).toBeHidden();
	await expect(row.getByTestId('vpn-device-state-phone')).toContainText('Son el sıkışma');
	const name = await row.getByText('Dizüstü', { exact: true }).boundingBox();
	expect(name?.height ?? 99).toBeLessThan(32);
	const fits = await row.evaluate((r) => {
		const box = r.closest('[data-slot="table-container"]');
		return box ? box.scrollWidth <= box.clientWidth : false;
	});
	expect(fits).toBe(true);
	if (desktop) await page.setViewportSize(desktop);

	// a second device takes the next address; a taken name is refused
	await page.getByTestId('vpn-device-add').click();
	await page.getByRole('dialog').getByLabel('Ad').fill('Dizüstü');
	await page.getByRole('dialog').getByRole('button', { name: 'Ekle', exact: true }).click();
	await expect(page.getByRole('dialog').getByText('Bu adda bir cihaz var').first()).toBeVisible();
	await page.getByRole('dialog').getByLabel('Ad').fill('Telefon');
	await page.getByRole('dialog').getByRole('button', { name: 'Ekle', exact: true }).click();
	await expect(page.getByTestId('vpn-conf')).toContainText('Address = 10.88.0.3/32');
	await page.getByRole('button', { name: 'Dosyayı aldım, kapat' }).click();
	const phone = page.locator('[data-testid="vpn-device-row"][data-name="Telefon"]');
	await expect(phone.getByTestId('vpn-device-state')).toContainText('Hiç bağlanmadı');
	// packets reach the port (the laptop connected): the phone's configuration is to blame
	await expect(page.getByText('Bağlanamayan cihazlar')).toBeVisible();
	await expect(
		page.getByText(/Telefon hiç bağlanmadı, ama sunucuya VPN portundan paket ulaşıyor/)
	).toBeVisible();

	// disabling a device asks first and says what happens
	await phone.getByRole('button', { name: 'Telefon için işlemler' }).click();
	await page.getByRole('menuitem', { name: 'Devre dışı bırak…' }).click();
	const off = page.getByRole('alertdialog');
	await expect(off).toContainText('bağlantısı kesilir');
	await off.getByRole('button', { name: 'Devre dışı bırak' }).click();
	await expect(page.getByText('Telefon devre dışı bırakıldı')).toBeVisible();
	await expect(phone.getByTestId('vpn-device-state')).toContainText('Devre dışı');

	// new keys make a new file with the same address
	await row.getByRole('button', { name: 'Dizüstü için işlemler' }).click();
	await page.getByRole('menuitem', { name: 'Yeni anahtar ver…' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Yeni anahtar ver' }).click();
	await expect(page.getByTestId('vpn-conf')).toContainText('Address = 10.88.0.2/32');
	expect(await page.getByTestId('vpn-conf').textContent()).not.toContain(privateKey);
	await page.getByRole('button', { name: 'Dosyayı aldım, kapat' }).click();

	expect(auditActions()).toEqual(
		expect.arrayContaining([
			'vpn.setup',
			'vpn.device.add',
			'vpn.device.disable',
			'vpn.device.renew'
		])
	);
});

ownTest('VPN-only rules close a site and refuse to lock the panel out', async ({ own }) => {
	const { page } = own;
	await firewallOn(page);
	const now = new Date().toISOString();
	withDb((db) =>
		db
			.prepare(
				`insert or replace into site (id, name, domains, kind, upstream, tls, spa, enabled, created_at, updated_at)
				 values (?, ?, ?, 'proxy', '127.0.0.1:9', 'none', 0, 1, ?, ?)`
			)
			.run(SITE, 'VPN deneme', JSON.stringify(['vpn-e2e.example.test']), now, now)
	);

	// the panel rule would cut off this browser, which is not on the VPN
	await page.goto('/server?tab=vpn');
	await page.getByTestId('vpn-rule-add').click();
	const dialog = page.getByRole('dialog');
	await pick(page, 'Hedef türü', 'Panel');
	await expect(dialog).toContainText('kendinizi dışarıda bırakırsınız');
	await dialog.getByRole('button', { name: 'Kaydet' }).click();
	await expect(dialog.getByText('panele erişiminiz kesilirdi')).toBeVisible();
	await dialog.getByRole('button', { name: 'Vazgeç' }).click();

	// the site's own card: on for one device
	await page.goto(`/sites/${SITE}?tab=access`);
	const card = page.getByTestId('vpn-access');
	await expectNoOverflow(page);
	await card.getByRole('switch', { name: 'Yalnız VPN üzerinden erişim' }).click();
	const on = page.getByRole('dialog');
	await on.getByRole('switch', { name: 'Tüm cihazlar' }).click();
	await on.getByRole('button', { name: 'Kaydet' }).click();
	await expect(on.getByText('En az bir cihaz seçin').first()).toBeVisible();
	await on.getByLabel('Dizüstü (10.88.0.2)').check();
	await on.getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.getByText('Erişim kuralı kaydedildi')).toBeVisible();
	await expect(card.getByRole('switch', { name: 'Yalnız VPN üzerinden erişim' })).toBeChecked();
	await expect(card).toContainText('Dizüstü');

	// Server › VPN lists it; the site is closed to everyone but that device
	await page.goto('/server?tab=vpn');
	const rule = page.locator('[data-testid="vpn-rule-row"][data-kind="site"]');
	await expect(rule).toContainText('Site: VPN deneme');
	await expect(rule).toContainText('Dizüstü');

	// off again from the site page, through a confirm
	await page.goto(`/sites/${SITE}?tab=access`);
	await card.getByRole('switch', { name: 'Yalnız VPN üzerinden erişim' }).click();
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText('yeniden herkese açılır');
	await confirm.getByRole('button', { name: 'Kaldır' }).click();
	await expect(page.getByText('VPN deneme yeniden herkese açık')).toBeVisible();
	await expect(card.getByRole('switch', { name: 'Yalnız VPN üzerinden erişim' })).not.toBeChecked();

	// regression: a port the server could not close on Docker's side was a line in its log.
	// regression: nor did the page say that a device is shut out, or that nobody could tell,
	// and the change ended with "saved". The stand-in answers so for these three ports; the warning
	// comes with the save, and the page keeps it until the rule goes
	await page.goto('/server?tab=vpn');
	for (const [port, notice, said, text] of [
		['64999', 'vpn-unguarded', 'koruma kuralı etkin değil: 64999/tcp', '64999/tcp'],
		['64998', 'vpn-shut', 'ulaşamıyor: 64998/tcp', '64998/tcp'],
		['64997', 'vpn-guards-unread', 'kurulu olup olmadığı okunamadı', 'şu an bilinmiyor']
	] as const) {
		await page.getByTestId('vpn-rule-add').click();
		await pick(page, 'Hedef türü', 'Port');
		await page.locator('#vpn-rule-port').fill(port);
		await page.getByRole('dialog').getByRole('button', { name: 'Kaydet' }).click();
		const warning = page.getByText(new RegExp(`Değişiklik uygulandı, ama.*${said}`));
		await expect(warning).toBeVisible();
		await expect(page.getByTestId(notice)).toContainText(text);
		await expectNoOverflow(page);
		await closeToasts(page);
		if (port === '64999') {
			// regression: turning the firewall off opened the port to everyone
			await page.goto('/security?tab=firewall');
			await page.getByRole('switch', { name: 'Güvenlik duvarı' }).click();
			const off = page.getByRole('alertdialog');
			await off.getByRole('button', { name: 'Duvarı kapat' }).click();
			await expect(off).toContainText(`yalnız VPN'e açık şu portlar internete açılırdı`);
			await expect(off).toContainText('64999/tcp');
			await off.getByRole('button', { name: 'Vazgeç' }).click();
			await page.goto('/server?tab=vpn');
		}
		await page.getByRole('button', { name: `Port: ${port}/tcp için işlemler` }).click();
		await page.getByRole('menuitem', { name: 'Kaldır…' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Kaldır' }).click();
		await expect(page.getByText(`Port: ${port}/tcp yeniden herkese açık`)).toBeVisible();
		await expect(page.getByTestId(notice)).toHaveCount(0);
	}

	// turning the VPN off and removing it state what they do
	await page.goto('/server?tab=vpn');
	await page.getByRole('switch', { name: 'VPN açık' }).click();
	const vpnOff = page.getByRole('alertdialog');
	await expect(vpnOff).toContainText('2 cihazın bağlantısı kesilir');
	await vpnOff.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(page.getByText('VPN kapatıldı')).toBeVisible();
	await expect(page.getByTestId('vpn-server')).toContainText('Durdu');

	await page.getByRole('button', { name: "VPN'i kaldır…" }).click();
	const remove = page.getByRole('alertdialog');
	await expect(remove).toContainText('2 cihaz');
	await remove.getByRole('button', { name: "VPN'i kaldır" }).click();
	await expect(page.getByText('VPN kaldırıldı')).toBeVisible();
	await expect(page.getByTestId('vpn-setup')).toBeVisible();
	expect(auditActions()).toEqual(
		expect.arrayContaining(['vpn.rule.save', 'vpn.rule.remove', 'vpn.disable', 'vpn.remove'])
	);
	forgetVpn();
});

/** Chooses an option of one of the panel's Select fields. */
async function pick(page: Page, label: string, option: string): Promise<void> {
	await page.getByRole('dialog').getByLabel(label).click();
	await page.getByRole('option', { name: option, exact: true }).click();
}
