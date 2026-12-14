// Live smoke on an installed server: completes the wizard once (or signs in with the saved admin),
// enters sudo mode, opens the real root terminal, checks the services and server pages and takes
// screenshots into LIVE_SHOTS when set. Credentials are kept in ~/.cache/atc-live-admin.json.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import * as OTPAuth from 'otpauth';

const CREDS = resolve(homedir(), '.cache', 'atc-live-admin.json');
const SHOTS = process.env.LIVE_SHOTS;
type Creds = { username: string; password: string; secret: string; lastCounter: number };

const totp = (secret: string, counter: number) =>
	new OTPAuth.TOTP({
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: OTPAuth.Secret.fromBase32(secret)
	}).generate({ timestamp: counter * 30_000 });
const nowCounter = () => Math.floor(Date.now() / 30_000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A TOTP code with a counter the server has not seen yet (replay protection). */
async function freshCode(creds: Creds): Promise<string> {
	const target = Math.max(creds.lastCounter + 1, nowCounter());
	while (target > nowCounter()) await sleep(1000);
	creds.lastCounter = target;
	writeFileSync(CREDS, JSON.stringify(creds));
	return totp(creds.secret, target);
}

async function deleteSiteRow(page: Page, row: Locator) {
	await row.getByRole('button', { name: /için işlemler$/ }).click();
	await page.getByRole('menuitem', { name: 'Siteyi sil…', exact: true }).click();
	const confirm = page.getByRole('alertdialog');
	await confirm.getByRole('button', { name: 'Siteyi sil', exact: true }).click();
	await expect(row).toHaveCount(0);
}

async function deleteDatabase(page: Page, id: string) {
	await page.goto(`/databases/${id}?tab=settings`);
	await page.getByRole('button', { name: 'Veritabanını sil…' }).click();
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Veritabanını sil', exact: true })
		.click();
	await expect(page).toHaveURL(/\/databases$/, { timeout: 60_000 });
}

async function deleteChannel(page: Page, name: string) {
	await page.getByRole('button', { name: `${name} kanalı işlemleri` }).click();
	await page.getByRole('menuitem', { name: 'Sil…' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Kanalı sil' }).click();
	await expect(page.getByText(`${name} kanalı silindi`)).toBeVisible();
}

async function shot(page: Page, name: string) {
	if (!SHOTS) return;
	mkdirSync(SHOTS, { recursive: true });
	await page.screenshot({
		path: `${SHOTS}/${name}-${page.viewportSize()?.width}.png`,
		fullPage: true
	});
}

async function runWizard(page: Page): Promise<Creds> {
	const token = process.env.LIVE_SETUP_TOKEN;
	expect(token, 'LIVE_SETUP_TOKEN is required while setup is pending').toMatch(/^[0-9a-f]{64}$/);
	const creds: Creds = {
		username: 'admin',
		password: 'Live-Demo-Password-2026',
		secret: '',
		lastCounter: 0
	};
	await page.goto('/setup');
	await page.getByLabel('Kurulum anahtarı', { exact: true }).fill(token!);
	await page.getByRole('button', { name: 'Devam et' }).click();
	await expect(page.locator('h1')).toHaveText('Yönetici hesabı');
	await page.getByLabel('Kullanıcı adı').fill(creds.username);
	await page.getByLabel('Yeni parola').fill(creds.password);
	await page.getByLabel('Parolayı doğrula').fill(creds.password);
	await page.getByRole('button', { name: 'Devam et' }).click();
	await expect(page.locator('h1')).toHaveText('İki adımlı doğrulama');
	creds.secret = await page.getByLabel('Elle giriş anahtarı').inputValue();
	creds.lastCounter = nowCounter();
	await page.getByLabel('Doğrulama kodu').fill(totp(creds.secret, creds.lastCounter));
	await page.getByRole('button', { name: 'Kodu doğrula' }).click();
	await expect(page.locator('h1')).toHaveText('Kurtarma kodları');
	await page.getByRole('checkbox', { name: 'Kodları kaydettim' }).click();
	await page.getByRole('button', { name: 'Kurulumu tamamla' }).click();
	await expect(page.locator('h1')).toHaveText('Panel');
	mkdirSync(resolve(homedir(), '.cache'), { recursive: true });
	writeFileSync(CREDS, JSON.stringify(creds));
	return creds;
}

async function signIn(page: Page, creds: Creds) {
	await page.goto('/login');
	await page.getByLabel('Kullanıcı adı').fill(creds.username);
	await page.getByLabel('Parola').fill(creds.password);
	await page.getByRole('button', { name: 'Giriş yap' }).click();
	await expect(page).toHaveURL(/\/login\/totp$/);
	await page.getByLabel('Doğrulama kodu').fill(await freshCode(creds));
	await page.getByRole('button', { name: 'Doğrula' }).click();
	await expect(page.locator('h1')).toHaveText('Panel');
}

test('live: wizard or sign-in, sudo, root terminal, services and server pages', async ({
	page,
	request
}) => {
	const problems: string[] = [];
	page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
	page.on(
		'console',
		(msg) =>
			msg.type() === 'error' &&
			problems.push(
				`console.error @ ${page.url()} [${msg.location().url.split('/').pop()}:${msg.location().lineNumber}]: ${msg.text().slice(0, 60)}`
			)
	);

	const health = (await (await request.get('/api/health')).json()) as { setup: string };
	const creds =
		health.setup === 'pending'
			? await runWizard(page)
			: (JSON.parse(readFileSync(CREDS, 'utf8')) as Creds);
	if (health.setup !== 'pending') await signIn(page, creds);
	await shot(page, 'home');

	// Real monitoring data from the agent.
	await page.goto('/server');
	await expect(page.getByRole('heading', { name: 'Sistem', level: 2 })).toBeVisible();
	await expect(page.getByText('Canlı', { exact: true })).toBeVisible();
	await shot(page, 'server');

	// Services from systemd.
	await page.goto('/services');
	await expect(page.locator('h1')).toHaveText('Servisler');
	await expect(page.getByText('caddy.service')).toBeVisible();
	await shot(page, 'services');
	await page.goto('/services?tab=journal');
	await expect(page.locator('h1')).toHaveText('Servisler');
	await shot(page, 'journal');
	await page.goto('/services?tab=updates');
	await shot(page, 'updates');

	// Terminal: sudo first, then a real root shell over the WebSocket bridge through Caddy.
	await page.goto('/terminal');
	await expect(page).toHaveURL(/\/sudo\?next=%2Fterminal$/);
	await page.getByLabel('Doğrulama kodu').fill(await freshCode(creds));
	await page.getByRole('button', { name: 'Doğrula ve devam et' }).click();
	await expect(page).toHaveURL(/\/terminal$/);
	await expect(page.getByText('Bağlı', { exact: true })).toBeVisible();
	const term = page.getByTestId('terminal');
	await expect(term.locator('.xterm-rows')).toContainText(/[#$]/);
	await term.click();
	await page.keyboard.type('whoami; hostname');
	await page.keyboard.press('Enter');
	// xterm rows concatenate without separators: "...hostnamerootubuntu-server..."
	await expect(term.locator('.xterm-rows')).toContainText(/hostname\s*root/);
	await shot(page, 'terminal');
	await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
	await page.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(page.getByText('Kapandı', { exact: true })).toBeVisible();

	// Files: the real /etc through the agent, and the editor on a tiny root-owned file.
	await page.goto('/files?path=/etc');
	await expect(page.getByRole('heading', { name: 'Dosyalar', level: 1 })).toBeVisible();
	await expect(page.getByRole('row', { name: /hostname/ }).first()).toBeVisible();
	await shot(page, 'files');
	await page.goto('/files/edit?path=/etc/hostname');
	await expect(page.getByRole('textbox')).toHaveValue(/\S/);
	await shot(page, 'editor');

	// Sites (desktop only): a real static site from a public git repo, served by Caddy on its host.
	if (test.info().project.name === 'desktop') {
		const host = 'smoke.atc.test';
		await page.goto('/sites');
		const leftover = page.getByRole('row', { name: new RegExp(host) });
		if (await leftover.count()) await deleteSiteRow(page, leftover.first());
		await page.getByRole('button', { name: 'Yeni site…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Ad', { exact: true }).fill('Smoke site');
		await dialog.getByLabel('Alan adları').fill(host);
		await dialog.getByRole('switch', { name: 'Otomatik HTTPS' }).click();
		await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
		await expect(dialog).toBeHidden();
		const row = page.getByRole('row', { name: new RegExp(host) }).first();
		await expect(row).toBeVisible();
		await shot(page, 'sites');
		await row.getByRole('link', { name: 'Smoke site' }).click();
		await expect(page.locator('h1')).toHaveText('Smoke site');
		await page.getByLabel('Depo adresi').fill('https://github.com/mdn/beginner-html-site.git');
		await page.getByLabel('Dal').fill('main');
		await page.getByRole('button', { name: 'Kaynağı kaydet' }).click();
		await expect(page.getByTestId('deploy-key')).toContainText('ssh-ed25519');
		await page.getByRole('button', { name: "Git'ten dağıt…" }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Dağıt', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('Tamamlandı', { timeout: 180_000 });
		await shot(page, 'site-deploy');
		await job.getByRole('button', { name: 'Kapat' }).click();
		await page.getByRole('tab', { name: 'Sürümler' }).click();
		await expect(page.getByTestId('release-row').first()).toContainText('Başarılı');
		await shot(page, 'site-releases');
		// Caddy serves the release on the site's host (plain http, TLS off).
		const html = execFileSync(
			'curl',
			['-s', '-H', `Host: ${host}`, `${process.env.LIVE_URL ?? 'http://127.0.0.1:3900'}/`],
			{ encoding: 'utf8' }
		);
		expect(html).toContain('<title>');
		await page.goto('/sites');
		await deleteSiteRow(page, page.getByRole('row', { name: new RegExp(host) }).first());
	}

	// Databases (desktop only): a real PostgreSQL container through the Docker engine the agent installed.
	if (test.info().project.name === 'desktop') {
		const id = 'smokedb';
		await page.goto('/databases');
		await expect(page.locator('h1')).toHaveText('Veritabanları');
		const leftover = page.locator(`[data-testid="database-row"][data-id="${id}"]`);
		if (await leftover.count()) await deleteDatabase(page, id);
		await page.getByRole('button', { name: 'Yeni veritabanı…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByRole('combobox', { name: 'Motor' }).click();
		await page.getByRole('option', { name: 'PostgreSQL 18' }).click();
		await dialog.getByLabel('Ad', { exact: true }).fill(id);
		await dialog.getByLabel('Veritabanı adı').fill('smoke');
		await dialog.getByRole('button', { name: 'Veritabanını oluştur' }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('Tamamlandı', { timeout: 300_000 });
		await shot(page, 'db-provision');
		await job.getByRole('button', { name: 'Kapat' }).click();
		const creds = page.getByTestId('credentials-dialog');
		await expect(creds).toBeVisible();
		await creds.getByRole('button', { name: 'Tamam, kaydettim' }).click();
		await page.goto(`/databases/${id}`);
		await expect(page.getByText('Çalışıyor').first()).toBeVisible({ timeout: 60_000 });
		await shot(page, 'db-overview');
		await page.goto(`/databases/${id}?tab=dumps`);
		await page.getByRole('button', { name: 'Yedek al…' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Yedek al', exact: true }).click();
		await expect(job).toContainText('Tamamlandı', { timeout: 120_000 });
		await job.getByRole('button', { name: 'Kapat' }).click();
		await expect(page.getByTestId('dump-row').first()).toContainText('Tamamlandı');
		await shot(page, 'db-dumps');
		await deleteDatabase(page, id);
	}

	// Backups (desktop only): a real restic repository on the local disk, one backup, one snapshot.
	if (test.info().project.name === 'desktop') {
		await page.goto('/backups');
		const installRestic = page.getByRole('button', { name: "restic'i kur…" });
		if (await installRestic.count()) {
			await installRestic.click();
			await page
				.getByRole('dialog')
				.getByRole('button', { name: "restic'i kur", exact: true })
				.click();
			const job = page.getByTestId('job-dialog');
			await expect(job).toContainText('Tamamlandı', { timeout: 300_000 });
			await job.getByRole('button', { name: 'Kapat' }).click();
		}
		await page.goto('/backups?tab=repository');
		const removeRepo = page.getByRole('button', { name: 'Depo bağlantısını kaldır…' });
		if (await removeRepo.count()) {
			await removeRepo.click();
			await page
				.getByRole('alertdialog')
				.getByRole('button', { name: 'Bağlantıyı kaldır' })
				.click();
			await expect(page.getByText('Depo bağlantısı kaldırıldı')).toBeVisible();
		}
		await page.getByRole('button', { name: 'Depo bağla…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Dizin', { exact: true }).fill('/srv/backups/atc-live-smoke');
		await dialog.getByLabel('Depo parolası', { exact: true }).fill('live-smoke-password-1');
		await dialog.getByRole('button', { name: 'Bağlan' }).click();
		await expect(dialog).toBeHidden({ timeout: 60_000 });
		await shot(page, 'backups-repository');
		await page.goto('/backups');
		await page.getByRole('button', { name: 'Şimdi yedekle…' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Yedeklemeyi başlat' }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('Tamamlandı', { timeout: 300_000 });
		await shot(page, 'backups-run');
		await job.getByRole('button', { name: 'Kapat' }).click();
		await expect(
			page.locator('[data-testid="run-row"][data-kind="files"]').first()
		).toHaveAttribute('data-status', 'ok');
		await page.goto('/backups?tab=snapshots');
		await expect(page.getByText('Dosyalar', { exact: true }).first()).toBeVisible();
		await shot(page, 'backups-snapshots');
		await page.goto('/backups?tab=repository');
		await page.getByRole('button', { name: 'Depo bağlantısını kaldır…' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Bağlantıyı kaldır' }).click();
		await expect(page.getByText('Depo bağlantısı kaldırıldı')).toBeVisible();
	}

	// Notifications (desktop only): a real ntfy.sh publish, read back through ntfy's poll API.
	if (test.info().project.name === 'desktop') {
		const name = 'Live ntfy';
		const topic = `atc-live-${Date.now().toString(36)}`;
		await page.goto('/notifications');
		const leftover = page.getByRole('button', { name: `${name} kanalı işlemleri` });
		if (await leftover.count()) await deleteChannel(page, name);
		await page.getByRole('button', { name: 'Kanal ekle…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByRole('combobox', { name: 'Kanal türü' }).click();
		await page.getByRole('option', { name: 'ntfy' }).click();
		await dialog.getByLabel('Ad', { exact: true }).fill(name);
		await dialog.getByLabel('ntfy sunucusu').fill('https://ntfy.sh');
		await dialog.getByLabel('Konu', { exact: true }).fill(topic);
		await dialog.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText(`${name} kanalı eklendi`)).toBeVisible();
		await page.getByRole('button', { name: `${name} kanalı işlemleri` }).click();
		await page.getByRole('menuitem', { name: 'Test gönder' }).click();
		await expect(page.getByText('ntfy kanalı testi gönderildi')).toBeVisible({ timeout: 30_000 });
		await shot(page, 'notifications');
		await expect
			.poll(
				async () =>
					(await page.request.get(`https://ntfy.sh/${topic}/json?poll=1&since=10m`)).text(),
				{ timeout: 60_000 }
			)
			.toContain(`"topic":"${topic}"`);
		await deleteChannel(page, name);
	}

	// Security: read the real ufw / sshd / users state; install fail2ban for real once (desktop only).
	await page.goto('/security');
	await expect(page.locator('h1')).toHaveText('Güvenlik');
	await shot(page, 'security');
	for (const tab of ['firewall', 'ssh', 'users']) {
		await page.goto(`/security?tab=${tab}`);
		await expect(page.getByRole('tabpanel')).toBeVisible();
		await shot(page, `security-${tab}`);
	}
	await page.goto('/security?tab=fail2ban');
	if (test.info().project.name === 'desktop') {
		const install = page.getByTestId('fail2ban-install');
		if (await install.count()) {
			await page.getByRole('button', { name: "fail2ban'ı kur…" }).click();
			await page
				.getByRole('dialog')
				.getByRole('button', { name: "fail2ban'ı kur", exact: true })
				.click();
			const job = page.getByTestId('job-dialog');
			await expect(job).toContainText('Tamamlandı', { timeout: 300_000 });
			await job.getByRole('button', { name: 'Kapat' }).click();
		}
		await expect(page.getByTestId('fail2ban-install')).toHaveCount(0);
	}
	await shot(page, 'security-fail2ban');

	expect(problems).toEqual([]);
	expect(existsSync(CREDS)).toBe(true);
});
