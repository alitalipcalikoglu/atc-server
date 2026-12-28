import { auditActions, noHorizontalOverflow, withDb } from './auth';
import { closeToasts, expect, ownTest, isPhone } from './fixtures';

// The mail server on the fake engine (ATC_E2E_FAKE_STATS=1). There is one per server, so the whole
// life of it is one flow, on the desktop project.

ownTest('the mail page offers the set-up @phone', async ({ own }) => {
	const { page } = own;
	await page.goto('/mail');
	await expect(page.locator('h1')).toHaveText('Posta');
	const o = await noHorizontalOverflow(page);
	expect(o.scroll).toBeLessThanOrEqual(o.client);
});

ownTest('a mail server is set up, switched off and on, and removed', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'one mail server per server');
	// about sixty steps, half a minute of them: the usual limit is for a page or two
	t.setTimeout(90_000);
	const { page } = own;
	withDb((db) => {
		for (const table of ['mail_alias', 'mail_account', 'mail_domain'])
			db.prepare(`delete from ${table}`).run();
		db.prepare(`delete from setting where key = 'mail'`).run();
		db.prepare(`delete from stack where name = 'atc-mail'`).run();
	});
	const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
	const closeJob = async (end = 'Tamamlandı') => {
		await expect(page.getByTestId('job-dialog')).toContainText(end);
		await page
			.getByTestId('job-dialog')
			.getByRole('button', { name: 'Kapat', exact: true })
			.last()
			.click();
		await expect(page.getByTestId('job-dialog')).toHaveCount(0);
	};
	const server = page.getByTestId('mail-server');
	const saved = async (text: string) => {
		await expect(page.locator('[data-sonner-toast]').filter({ hasText: text })).toBeVisible();
		await expect(dialog).toHaveCount(0);
		await closeToasts(page);
	};
	const rowAction = async (name: string, item: string) => {
		await page.getByRole('button', { name: `${name} için işlemler` }).click();
		await page.getByRole('menuitem', { name: item, exact: true }).click();
	};

	await ownTest.step('set up', async () => {
		await page.goto('/mail');
		// the server's own mail program holds the port: it is switched off from here
		const install = page.getByRole('button', { name: 'Posta sunucusu kur…' });
		await expect(install).toBeDisabled();
		await page.getByRole('button', { name: 'Postfix programını kapat…' }).click();
		await dialog.getByRole('button', { name: 'Kapat', exact: true }).last().click();
		await expect(page.getByTestId('mail-ports')).toHaveCount(0);
		await closeToasts(page);
		await install.click();
		await dialog.getByLabel('Sunucunun posta adı').fill('mail.example.test');
		await dialog.getByLabel('İlk posta adresi').fill('ali veli@example.test');
		await dialog.getByLabel('Posta kutusunun parolası', { exact: true }).fill('kisa');
		await dialog.getByLabel('Posta kutusunun parolası (tekrar)').fill('kisa');
		await dialog.getByRole('button', { name: 'Kur ve başlat' }).click();
		await expect(dialog).toContainText('Geçerli bir posta adresi girin');
		await expect(dialog).toContainText('10 ile 128 karakter arasında');
		await dialog.getByLabel('İlk posta adresi').fill('ali@example.test');
		await dialog.getByLabel('Posta kutusunun parolası', { exact: true }).fill('uzunca-bir-parola');
		await dialog.getByLabel('Posta kutusunun parolası (tekrar)').fill('uzunca-bir-parole');
		await dialog.getByRole('button', { name: 'Kur ve başlat' }).click();
		await expect(dialog).toContainText('Parolalar');
		await dialog.getByLabel('Posta kutusunun parolası (tekrar)').fill('uzunca-bir-parola');
		await dialog.getByRole('button', { name: 'Kur ve başlat' }).click();
		await closeJob();
	});

	await ownTest.step('domains and mailboxes', async () => {
		// the mailboxes first: that is what the page is opened for
		const account = (name: string) =>
			page.locator(`[data-testid="mail-account-row"][data-name="${name}"]`);
		await expect(account('ali@example.test')).toContainText('Sınırsız');
		await expect(account('ali@example.test')).toContainText('12 MB');
		await rowAction('ali@example.test', 'Kutuyu sil…');
		await dialog.getByRole('button', { name: 'Sil', exact: true }).click();
		await expect(dialog).toContainText('Son kutu silinemez');
		await dialog.getByRole('button', { name: 'Vazgeç' }).click();

		await page.getByRole('tab', { name: 'Alan adları' }).click();
		await page.getByRole('button', { name: 'Alan adı ekle…' }).click();
		await dialog.getByLabel('Alan adı').fill('mail.example.test');
		await dialog.getByRole('button', { name: 'Ekle', exact: true }).click();
		await expect(dialog).toContainText('Bu, sunucunun posta adı');
		await dialog.getByLabel('Alan adı').fill('ikinci.test');
		await dialog.getByRole('button', { name: 'Ekle', exact: true }).click();
		await saved('Alan adı eklendi');

		await page.getByRole('tab', { name: 'Kutular' }).click();
		await page.getByRole('button', { name: 'Kutu ekle…' }).click();
		await dialog.getByLabel('Ad', { exact: true }).fill('veli');
		await dialog.getByLabel('Alan adı').click();
		await page.getByRole('option', { name: 'ikinci.test' }).click();
		await dialog.getByLabel('Posta kutusunun parolası', { exact: true }).fill('uzunca-bir-parola');
		await dialog.getByLabel('Posta kutusunun parolası (tekrar)').fill('uzunca-bir-parola');
		await dialog.getByLabel('Boyut sınırı').fill('5');
		await dialog.getByRole('button', { name: 'Ekle', exact: true }).click();
		await saved('Posta kutusu eklendi');
		await expect(account('veli@ikinci.test')).toContainText('5.0 GB');
		await rowAction('veli@ikinci.test', 'Bağlantı bilgileri…');
		await expect(page.getByTestId('mail-connect')).toContainText('mail.example.test');
		await page
			.getByTestId('mail-connect')
			.getByRole('button', { name: 'Kapat', exact: true })
			.last()
			.click();
		await rowAction('veli@ikinci.test', 'Boyut sınırı…');
		await dialog.getByLabel('Boyut sınırı').fill('');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await saved('Boyut sınırı değişti');
		await expect(account('veli@ikinci.test')).toContainText('Sınırsız');
		await rowAction('veli@ikinci.test', 'Parolayı değiştir…');
		await dialog.getByLabel('Posta kutusunun parolası', { exact: true }).fill('baska-uzun-parola');
		await dialog.getByLabel('Posta kutusunun parolası (tekrar)').fill('baska-uzun-parola');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await saved('Parola değişti');
	});

	await ownTest.step('aliases, and what they hold', async () => {
		await page.getByRole('tab', { name: 'Takma adlar' }).click();
		await expect(page).toHaveTitle(/^Takma adlar · Posta · /);
		const alias = page.locator('[data-testid="mail-alias-row"][data-name="info@example.test"]');
		await page.getByRole('button', { name: 'Takma ad ekle…' }).click();
		await dialog.getByLabel('Ad', { exact: true }).fill('ali');
		await dialog.getByLabel('Gideceği adresler').fill('veli@ikinci');
		await dialog.getByRole('button', { name: 'Ekle', exact: true }).click();
		await expect(dialog).toContainText('ali@example.test zaten bir posta kutusu');
		await expect(dialog).toContainText('Geçerli olmayan adres: veli@ikinci');
		await dialog.getByLabel('Ad', { exact: true }).fill('info');
		await dialog.getByLabel('Gideceği adresler').fill('veli@ikinci.test');
		await dialog.getByRole('button', { name: 'Ekle', exact: true }).click();
		await saved('Takma ad eklendi');
		await rowAction('info@example.test', 'Düzenle…');
		await dialog.getByLabel('Gideceği adresler').fill('veli@ikinci.test\nali@example.test');
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await saved('Takma ad kaydedildi');
		await expect(alias).toContainText('veli@ikinci.test, ali@example.test');

		// a mailbox an alias goes to stays until the alias is changed
		await page.getByRole('tab', { name: 'Kutular' }).click();
		await rowAction('veli@ikinci.test', 'Kutuyu sil…');
		await dialog.getByRole('button', { name: 'Sil', exact: true }).click();
		await expect(dialog).toContainText('Şu takma adlar bu kutuya gidiyor: info@example.test');
		await dialog.getByRole('button', { name: 'Vazgeç' }).click();
		await page.getByRole('tab', { name: 'Takma adlar' }).click();
		await rowAction('info@example.test', 'Takma adı sil…');
		await dialog.getByRole('button', { name: 'Sil', exact: true }).click();
		await saved('Takma ad silindi');
		await page.getByRole('tab', { name: 'Kutular' }).click();
		await rowAction('veli@ikinci.test', 'Kutuyu sil…');
		await dialog.getByRole('button', { name: 'Sil', exact: true }).click();
		await saved('Posta kutusu silindi');
		await page.getByRole('tab', { name: 'Alan adları' }).click();
		await rowAction('ikinci.test', 'Alan adını sil…');
		await dialog.getByRole('button', { name: 'Sil', exact: true }).click();
		await saved('Alan adı silindi');
	});

	await ownTest.step('the records in the DNS', async () => {
		// DNS: the values to copy without a provider, then written at the fake one
		await page.getByRole('tab', { name: 'DNS' }).click();
		const record = (id: string) =>
			page.locator(`[data-testid="mail-dns-records"] [data-record="${id}"]`);
		await expect(page.getByTestId('mail-dns-manual')).toBeVisible();
		await expect(record('mx')).toContainText('10 mail.example.test');
		await page.goto('/settings?tab=dns');
		await page.getByLabel('Cloudflare API token').fill('e2e-mail-token');
		await page.getByRole('button', { name: "Token'ı kaydet" }).click();
		await expect(page.getByTestId('dns-zones')).toContainText('example.test');
		// regression: name servers that do not answer held the whole tab back for seconds
		let answer = (): void => undefined;
		const held = new Promise<void>((go) => (answer = go));
		await page.route('**/api/mail/dns?*', async (route) => {
			await held;
			await route.continue();
		});
		await page.goto('/mail?tab=dns');
		await expect(page.getByRole('status', { name: 'DNS kayıtları soruluyor' })).toBeVisible();
		answer();
		await expect(record('dkim')).toHaveAttribute('data-state', 'missing');
		await page.getByRole('button', { name: "Kayıtları Cloudflare'e yaz…" }).click();
		await expect(page.getByTestId('mail-dns-changes')).toContainText('MX example.test');
		await dialog.getByRole('button', { name: 'Kayıtları yaz', exact: true }).click();
		await saved('DNS kayıtları yazıldı');
		for (const id of [
			'address',
			'mx',
			'spf',
			'dkim',
			'dmarc',
			'mtaStsHost',
			'mtaSts',
			'tlsRpt',
			'autoconfig'
		])
			await expect(record(id)).toHaveAttribute('data-state', 'ok');
		await expect(page.getByRole('button', { name: "Kayıtları Cloudflare'e yaz…" })).toHaveCount(0);
	});

	await ownTest.step('the score', async () => {
		// the score: what is right, what is missing and why
		await page.getByRole('tab', { name: 'Teslim puanı' }).click();
		const score = page.getByTestId('mail-score');
		await expect(score).toContainText('Henüz ölçülmedi');
		await score.getByRole('button', { name: 'Şimdi denetle' }).click();
		await saved('Teslim puanı ölçüldü');
		const check = (id: string) =>
			page.locator(`[data-testid="mail-score-checks"] [data-check="${id}"]`);
		await expect(check('dkim')).toHaveAttribute('data-state', 'ok');
		await expect(check('reverse')).toHaveAttribute('data-state', 'bad');
		// each gap is a to-do with its place, its steps and the value to enter
		const task = page.locator('[data-task="reverse"]');
		await expect(task).toContainText('Ters DNS (PTR) kaydını yazdırın');
		await expect(task).toContainText('sunucuyu kiraladığınız şirketin yönetim paneli');
		await expect(task.getByText('mail.example.test', { exact: true })).toBeVisible();
		await expect(page.locator('[data-task="dkim"]')).toHaveCount(0);
		await expect(check('lists')).toContainText('Spamhaus');
		await expect(page.getByTestId('mail-reports')).toContainText('Henüz rapor gelmedi');
		await expect(score.locator('[data-score]')).toHaveText(/^100 üzerinden \d+$/);

		// the address the records were made with is the panel's own setting too: other tests start without it
		withDb((db) =>
			db.prepare(`delete from setting where key in ('dns_provider', 'public_ip')`).run()
		);
	});

	await ownTest.step('sending, and what waits', async () => {
		// the way out: a sending service, one test mail, what waits
		await page.getByRole('tab', { name: 'Gönderim' }).click();
		const relay = page.getByTestId('mail-relay');
		await relay.getByLabel('Gönderim', { exact: true }).click();
		await page.getByRole('option', { name: 'Aktarma hizmeti' }).click();
		await relay.getByLabel('Sunucu adresi').fill('smtp');
		await relay.getByLabel('Kullanıcı adı').fill('iki:nokta');
		await relay.getByRole('button', { name: 'Kaydet' }).click();
		await expect(relay).toContainText('Geçerli bir sunucu adresi girin');
		await expect(relay).toContainText('iki nokta');
		await expect(relay).toContainText('Hizmetin verdiği parolayı girin');
		await relay.getByLabel('Sunucu adresi').fill('smtp.relay.test');
		await relay.getByLabel('Kullanıcı adı').fill('api');
		await relay.getByLabel('Parola ya da API anahtarı').fill('relay-gizli-1');
		await relay.getByRole('button', { name: 'Kaydet' }).click();
		await saved('Gönderim yolu değişti');
		await page.reload();
		await expect(relay.getByLabel('Sunucu adresi')).toHaveValue('smtp.relay.test');
		expect(await page.content()).not.toContain('relay-gizli-1');
		const tryIt = page.getByTestId('mail-test');
		await tryIt.getByLabel('Alıcı').fill('b@other.test');
		await tryIt.getByRole('button', { name: 'Deneme postası gönder' }).click();
		await expect(page.getByTestId('job-dialog')).toContainText('250 OK');
		await closeJob();
		// a refusal is explained: whose, why, and what to do
		await tryIt.getByLabel('Alıcı').fill('reddet@other.test');
		await tryIt.getByRole('button', { name: 'Deneme postası gönder' }).click();
		const refusal = page.getByTestId('mail-refusal');
		await expect(refusal).toContainText('Microsoft, sunucunuzun adresini engelliyor');
		await expect(refusal).toContainText('203.0.113.34');
		await expect(refusal.getByRole('link', { name: 'Microsoft sayfasını aç' })).toBeVisible();
		await closeJob('Başarısız');
		const waiting = page.locator('[data-queued]');
		await expect(waiting.locator('[data-refusal]')).toBeVisible();
		await waiting.getByRole('button', { name: 'Ne yapmalıyım?' }).click();
		await expect(waiting.getByText('Connection timed out')).toBeVisible();
		await waiting.getByRole('button', { name: 'Postayı sil…' }).click();
		await dialog.getByRole('button', { name: 'Sil', exact: true }).click();
		await expect(page.getByTestId('mail-queue')).toContainText('Bekleyen posta yok');
	});

	await ownTest.step('an address let in again', async () => {
		await page.getByRole('tab', { name: 'Sunucu' }).click();
		await expect(server).toContainText('Çalışıyor');
		await expect(server).toContainText('mail.example.test');

		// an address shut out after wrong passwords is let in again
		const bans = page.getByTestId('mail-bans');
		await expect(bans).toContainText('203.0.113.9');
		await bans.getByRole('button', { name: 'Engeli kaldır' }).click();
		await dialog.getByRole('button', { name: 'Engeli kaldır' }).click();
		await saved('203.0.113.9 engeli kaldırıldı');
		await expect(bans).toContainText('Engellenen adres yok');
	});

	await ownTest.step('webmail', async () => {
		// webmail: an app of the store, set up from here with what the page knows
		const webmail = page.getByTestId('mail-webmail');
		await webmail.getByRole('button', { name: 'Web postayı kur…' }).click();
		await expect(dialog.getByLabel('Posta sunucusunun adı')).toHaveValue('mail.example.test');
		await expect(dialog.locator('#store-domain')).toHaveValue('webmail.example.test');
		await expect(dialog.locator('#store-https')).toBeChecked();
		await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
		await closeJob();
		await page.getByTestId('store-result').getByRole('button').last().click();
		await expect(webmail).toContainText('webmail.example.test');
		await expect(webmail.getByRole('link', { name: 'Web postayı aç' })).toHaveAttribute(
			'href',
			'https://webmail.example.test'
		);
		await expect(webmail.getByRole('switch', { name: 'Web posta açık' })).toBeVisible();
		await page.goto('/store?tab=installed');
		const row = page.locator('[data-stack="roundcube"]');
		await row.getByRole('button').last().click();
		await page.getByRole('menuitem', { name: 'Kaldır' }).click();
		await dialog.getByRole('button', { name: 'Kaldır', exact: true }).click();
		await closeJob();
	});

	await ownTest.step('its stack on the Docker page', async () => {
		// its stack is not for the Docker page to change
		await page.goto('/docker?tab=stacks');
		await expect(page.getByText('atc-mail', { exact: true }).first()).toBeVisible();
		const refused = await page.evaluate(async () => {
			const body = new URLSearchParams({ name: 'atc-mail', verb: 'down' });
			const r = await fetch('/docker?tab=stacks&/stackVerb', {
				method: 'POST',
				body,
				headers: { 'x-sveltekit-action': 'true' }
			});
			return r.text();
		});
		expect(refused).toContain('Posta sayfasından yönetilir');
	});

	await ownTest.step('off, on and removed', async () => {
		await page.goto('/mail?tab=server');
		await page.getByRole('switch', { name: 'Posta sunucusu açık' }).click();
		await dialog.getByRole('button', { name: 'Kapat', exact: true }).last().click();
		await closeJob();
		await expect(server).toContainText('Kapalı');
		await page.getByRole('switch', { name: 'Posta sunucusu açık' }).click();
		await dialog.getByRole('button', { name: 'Aç', exact: true }).click();
		await closeJob();
		await expect(server).toContainText('Çalışıyor');

		// removed with its mailboxes kept: the next set-up asks for none
		// and with the records that lead to it, which are shown first
		await page.goto('/settings?tab=dns');
		await page.getByLabel('Cloudflare API token').fill('e2e-mail-token');
		await page.getByRole('button', { name: "Token'ı kaydet" }).click();
		await expect(page.getByTestId('dns-zones')).toContainText('example.test');
		await page.goto('/mail?tab=server');
		await page.getByRole('button', { name: 'Kaldır…' }).click();
		const going = page.getByTestId('mail-remove-records');
		await expect(going).toContainText('MX example.test');
		await expect(going).toContainText('atc._domainkey.example.test');
		await dialog.getByRole('button', { name: 'Kaldır', exact: true }).click();
		await expect(page.getByTestId('job-dialog')).toContainText(
			'DNS kaydı silindi: MX example.test'
		);
		await closeJob();
		await expect(page.getByTestId('mail-install')).toContainText('1 posta kutusu saklandı');
		expect(auditActions()).toEqual(
			expect.arrayContaining(['mail.install', 'mail.stop', 'mail.start', 'mail.remove'])
		);
		withDb((db) => {
			db.prepare(`delete from setting where key = 'dns_provider'`).run();
			for (const table of ['mail_account', 'mail_domain']) db.prepare(`delete from ${table}`).run();
		});
	});
});
