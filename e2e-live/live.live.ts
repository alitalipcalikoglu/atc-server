// Live smoke on an installed server: completes the wizard once (or signs in with the saved admin),
// enters sudo mode, opens the real root terminal, checks the services and server pages and takes
// screenshots into LIVE_SHOTS when set. Credentials are kept in ~/.cache/atc-live-admin.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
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

	expect(problems).toEqual([]);
	expect(existsSync(CREDS)).toBe(true);
});
