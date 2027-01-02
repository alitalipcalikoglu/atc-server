import { connectDns, dnsRow, forgetDns } from './dns-account';
import { auditActions, noHorizontalOverflow, withDb } from './auth';
import { expect, ownTest, isPhone } from './fixtures';

// Settings › DNS runs on the fake DNS provider (ATC_E2E_FAKE_STATS=1): one zone, example.test; the
// token `bad` is refused like an invalid Cloudflare token. The provider is shared state, so the flow
// runs on the desktop project only; the phone project checks the layout.
const SECRET = 'cf_e2e_dns_token_value';

ownTest(
	'settings DNS connects several accounts, each checked, and changes and removes them',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await page.goto('/settings?tab=dns');
		await expect(page).toHaveTitle(/DNS/);
		const card = page.getByTestId('dns-accounts');
		const dialog = page.getByRole('dialog');
		await page.getByRole('button', { name: 'Hesap ekle…' }).first().click();
		await expect(dialog).toContainText('Zone › DNS › Edit');
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
		if (isPhone(t)) return;

		const token = dialog.getByLabel('Cloudflare API token');
		await expect(token).toHaveAttribute('type', 'password');
		await token.fill('bad');
		await dialog.getByRole('button', { name: 'Hesabı bağla' }).click();
		await expect(dialog).toContainText('Invalid API Token');
		await expect(token).toHaveAttribute('aria-invalid', 'true');
		await dialog.getByRole('button', { name: 'Vazgeç' }).click();
		await expect(page.getByTestId('dns-account')).toHaveCount(0);

		await connectDns(page, SECRET);
		await expect(dnsRow(page, 'Cloudflare')).toContainText('Bağlı · 1 bölge');
		await expect(dnsRow(page, 'Cloudflare')).toContainText('example.test');
		await page.reload();
		await expect(dnsRow(page, 'Cloudflare')).toContainText('example.test');
		expect(await page.content()).not.toContain(SECRET);

		// a second one, of another provider, stands beside it; a third has a zone that is there already
		await connectDns(page, `second_${SECRET}`, { provider: 'Hetzner' });
		await expect(dnsRow(page, 'Hetzner')).toContainText('second.test');
		await connectDns(page, SECRET, { name: 'Müşteri' });
		await expect(dnsRow(page, 'Müşteri')).toContainText('Başka hesapta da var: example.test');
		await expect(page.getByTestId('dns-account')).toHaveCount(3);

		const menu = async (account: string, item: string) => {
			await dnsRow(page, account)
				.getByRole('button', { name: `${account} için işlemler` })
				.click();
			await page.getByRole('menuitem', { name: item }).click();
		};
		await menu('Cloudflare', 'Bağlantıyı dene');
		await expect(page.getByText('Cloudflare çalışıyor: 1 bölge görünüyor')).toBeVisible();

		// another name, and a name that is taken
		await menu('Müşteri', 'Düzenle…');
		await dialog.getByLabel('Ad', { exact: true }).fill('Hetzner');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toContainText('Bu adda bir hesap var.');
		await dialog.getByLabel('Ad', { exact: true }).fill('Ajans');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(dialog).toBeHidden();
		await expect(dnsRow(page, 'Ajans')).toBeVisible();

		await menu('Hetzner', 'Kaldır…');
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('second.test');
		await expect(confirm).toContainText('Mevcut kayıtlar ve sertifikalar olduğu gibi kalır');
		await confirm.getByRole('button', { name: 'Hesabı kaldır', exact: true }).click();
		await expect(dnsRow(page, 'Hetzner')).toHaveCount(0);
		await expect(card).toContainText('example.test');
		forgetDns();

		expect(auditActions()).toEqual(
			expect.arrayContaining([
				'dns.provider.save.failed',
				'dns.provider.save',
				'dns.provider.check',
				'dns.provider.remove'
			])
		);
		const audited = withDb((db) =>
			(db.prepare('select detail from audit_log').all() as { detail: string | null }[])
				.map((r) => r.detail ?? '')
				.join('\n')
		);
		expect(audited).not.toContain(SECRET);
	}
);

ownTest(
	'a new site points its domains here, and the access tab shows and fixes each record',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const p = t.project.name;
		// the provider is shared state: connected here, removed at the end
		await page.goto('/settings?tab=dns');
		if (!(await dnsRow(page, 'Cloudflare').count())) await connectDns(page, SECRET);

		// regression: the store install window opened a site without this choice
		await page.goto('/store');
		await page
			.getByTestId('store-item')
			.filter({ hasText: 'Grafana' })
			.getByRole('button', { name: 'Kur…' })
			.click();
		const install = page.getByRole('dialog');
		await expect(
			install.getByRole('switch', { name: "Alan adlarını DNS'te bu sunucuya yönlendir" })
		).toBeChecked();
		await install.getByRole('button', { name: 'Vazgeç' }).click();

		await page.goto('/sites');
		await page.getByRole('button', { name: 'Yeni site…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Ad', { exact: true }).fill(`DNS ${p}`);
		await dialog.getByLabel('Alan adları', { exact: true }).fill(`dns-${p}.example.test`);
		const pointSwitch = dialog.getByRole('switch', {
			name: "Alan adlarını DNS'te bu sunucuya yönlendir"
		});
		await expect(pointSwitch).toBeChecked();
		await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
		await expect(dialog).toBeHidden();
		await expect(
			page.getByText(`DNS'te bu sunucuya yönlendirildi: dns-${p}.example.test`)
		).toBeVisible();

		// a second name added later is not pointed on its own; one outside the zone is not managed
		await page.goto(`/sites/dns-${p}?tab=settings`);
		await page
			.getByLabel('Alan adları', { exact: true })
			.fill(`dns-${p}.example.test\nwww.dns-${p}.example.test\ndns-${p}.example.org`);
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText(`DNS ${p} sitesi güncellendi`)).toBeVisible();

		await page.goto(`/sites/dns-${p}?tab=access`);
		const card = page.getByTestId('site-dns');
		await expect(card).toContainText('Bu sunucunun adresi: 8.8.4.4');
		const row = (d: string) => card.locator(`[data-testid=site-dns-row][data-domain="${d}"]`);
		const stateOf = (d: string) => row(d).getByTestId('site-dns-state');
		await expect(stateOf(`dns-${p}.example.test`)).toHaveAttribute('data-state', 'ok');
		await expect(row(`dns-${p}.example.test`)).toContainText('8.8.4.4');
		await expect(stateOf(`www.dns-${p}.example.test`)).toHaveAttribute('data-state', 'missing');
		await expect(stateOf(`dns-${p}.example.org`)).toHaveAttribute('data-state', 'unmanaged');
		await expect(row(`dns-${p}.example.org`).getByRole('button')).toHaveCount(0);
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);

		await row(`www.dns-${p}.example.test`)
			.getByRole('button', { name: 'Bu sunucuya yönlendir…' })
			.click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('8.8.4.4 adresini gösteren bir kayıt açılır');
		await confirm.getByRole('button', { name: 'Yönlendir', exact: true }).click();
		await expect(
			page.getByText(`www.dns-${p}.example.test artık 8.8.4.4 adresini gösteriyor`)
		).toBeVisible();
		await expect(stateOf(`www.dns-${p}.example.test`)).toHaveAttribute('data-state', 'ok');
		expect(auditActions()).toContain('dns.record.point');

		// the cache: how long browsers keep the files, and clearing Cloudflare's copies
		await page.getByRole('tab', { name: 'Önbellek' }).click();
		const cache = page.getByTestId('site-cache');
		await cache.getByRole('button', { name: 'Düzenle…' }).click();
		const rules = page.getByRole('dialog');
		await rules.getByLabel('Kurallar').fill('/assets/* 2y');
		await rules.getByRole('button', { name: 'Kaydet' }).click();
		await expect(rules).toContainText('Satır 1: süre');
		await rules.getByLabel('Kurallar').fill('/assets/* 1y\n* 0');
		await rules.getByRole('button', { name: 'Kaydet' }).click();
		await expect(rules).toBeHidden();
		await expect(cache).toContainText('2 kural');
		await cache.getByRole('switch', { name: 'Dağıtımdan sonra temizle' }).click();
		await expect(page.getByText('Önbellek her dağıtımdan sonra temizlenecek')).toBeVisible();
		await cache.getByRole('button', { name: 'Önbelleği temizle…' }).click();
		await expect(confirm).toContainText(`www.dns-${p}.example.test`);
		await confirm.getByRole('button', { name: 'Önbelleği temizle', exact: true }).click();
		await expect(page.getByText('Cloudflare önbelleği temizlendi')).toBeVisible();
		expect(auditActions()).toEqual(
			expect.arrayContaining(['sites.rules.cache', 'sites.rules.purge.on', 'sites.cache.purge'])
		);

		if (!isPhone(t)) {
			// a wildcard name gets its certificate through the DNS provider (fake ACME: openssl)
			await page.goto(`/sites/dns-${p}?tab=settings`);
			await page
				.getByLabel('Alan adları', { exact: true })
				.fill(`dns-${p}.example.test\n*.dns-${p}.example.test`);
			await page.getByRole('button', { name: 'Kaydet' }).click();
			await expect(page.getByText(`DNS ${p} sitesi güncellendi`)).toBeVisible();
			const wildRow = async () => {
				await page.goto('/sites?tab=certificates');
				return page.locator(`[data-testid=cert-row][data-domain="*.dns-${p}.example.test"]`);
			};
			await expect(async () => {
				const row = await wildRow();
				await expect(row).toContainText('ATC E2E CA', { timeout: 1_000 });
			}).toPass({ timeout: 20_000 });
			const row = await wildRow();
			await expect(row.getByTestId('cert-state')).toHaveAttribute('data-kind', 'valid');
			await expect(row.getByTestId('cert-problem')).toHaveCount(0);
			// "renew" runs the same DNS-01 job again
			await row.getByRole('button', { name: `*.dns-${p}.example.test için işlemler` }).click();
			await page.getByRole('menuitem', { name: 'Şimdi yenile…' }).click();
			const confirm = page.getByRole('alertdialog');
			await expect(confirm).toContainText('eskisi, yenisi gelene kadar kullanılmaya devam eder');
			await confirm.getByRole('button', { name: 'Şimdi yenile', exact: true }).click();
			await expect(
				page.getByText(`Opening the TXT record _acme-challenge.dns-${p}.example.test`)
			).toBeVisible();
		}

		// clean up: the site and the provider go
		await page.goto(`/sites/dns-${p}?tab=settings`);
		await page.getByRole('button', { name: 'Siteyi sil…' }).click();
		const del = page.getByRole('alertdialog');
		// the records pointing here can go with the site; off unless asked
		const drop = del.getByRole('switch', { name: 'Bu sunucuyu gösteren DNS kayıtlarını da sil' });
		await expect(drop).not.toBeChecked();
		await drop.click();
		await del.getByRole('button', { name: 'Siteyi sil', exact: true }).click();
		await expect(page).toHaveURL(/\/sites$/);
		await expect(page.getByText(`DNS'ten silinen kayıtlar: dns-${p}.example.test`)).toBeVisible();
		forgetDns();
		// the DNS card learned this server's public address; the identity card test starts without it
		withDb((db) => db.prepare("delete from setting where key = 'public_ip'").run());
	}
);
