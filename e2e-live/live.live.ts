// The browser against a real agent, on an installed server: the one place where the pages and the
// root agent meet (the browser tests have a stand-in for the agent, the system tests post forms).
// It reads only: it signs in (or completes the wizard once, with LIVE_SETUP_TOKEN), looks at what
// the agent reports, opens a shell of its own and closes it, and lists a folder. Nothing on the
// server is created or changed but that shell. Credentials: ~/.cache/atc-live-admin.json.
//   npm run test:live            (LIVE_URL, default http://127.0.0.1:3900)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
	await page.getByRole('button', { name: 'Kurulumu tamamla' }).click();
	await expect(page.locator('h1')).toHaveText('Panel');
	mkdirSync(resolve(homedir(), '.cache'), { recursive: true });
	writeFileSync(CREDS, JSON.stringify(creds), { mode: 0o600 });
	return creds;
}

async function signIn(page: Page, creds: Creds) {
	await page.goto('/login');
	await page.getByLabel('Kullanıcı adı').fill(creds.username);
	await page.getByLabel('Parola').fill(creds.password);
	await page.getByRole('button', { name: 'Giriş yap' }).click();
	// the second step is asked only of an account that has it on now
	await page.waitForURL((u) => u.pathname !== '/login');
	if (new URL(page.url()).pathname === '/login/totp') {
		await page.getByLabel('Doğrulama kodu').fill(await freshCode(creds));
		await page.getByRole('button', { name: 'Doğrula' }).click();
	}
	await expect(page.locator('h1')).toHaveText('Panel');
}

test('the pages against the real agent: server, services, a root shell, a folder', async ({
	page,
	request
}) => {
	const problems: string[] = [];
	page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
	page.on('console', (msg) => {
		if (msg.type() !== 'error' || /Failed to load resource.*\b4\d\d\b/.test(msg.text())) return;
		problems.push(`console.error @ ${page.url()}: ${msg.text().slice(0, 120)}`);
	});

	const health = (await (await request.get('/api/health')).json()) as { setup: string };
	if (health.setup === 'pending') await runWizard(page);
	else await signIn(page, JSON.parse(readFileSync(CREDS, 'utf8')) as Creds);
	await shot(page, 'home');

	// what the agent measures
	await page.goto('/server');
	await expect(page.getByRole('heading', { name: 'Sistem', level: 2 })).toBeVisible();
	await shot(page, 'server');

	// units from systemd: the agent's own is among them
	await page.goto('/server?tab=services');
	await expect(page.getByText('atc-agent.service').first()).toBeVisible();
	await shot(page, 'services');

	// a root shell of this test's own, over the WebSocket bridge; shells left open by people on the
	// server are not typed into: the window resumes the newest, so a new one is asked for first.
	// With none open the window starts one itself, and asking for another left that one behind at
	// every run, for the agent to end ten minutes later (seen 2026-12-25)
	const { sessions: before } = (await (
		await page.request.get('/api/terminal/sessions')
	).json()) as {
		sessions: unknown[];
	};
	await page.goto('/?open=terminal');
	const window = page.getByTestId('terminal-dialog');
	if (before.length > 0) await window.getByRole('button', { name: 'Yeni oturum' }).click();
	await expect(window.getByText('Bağlı', { exact: true })).toBeVisible();
	const term = page.getByTestId('terminal');
	await expect(term.locator('.xterm-rows')).toContainText(/[#$]/);
	await term.click();
	await page.keyboard.type('echo uid-$(id -u)-son');
	await page.keyboard.press('Enter');
	await expect(term.locator('.xterm-rows')).toContainText('uid-0-son');
	await shot(page, 'terminal');
	await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(page.getByText('Kapandı', { exact: true })).toBeVisible();

	// a folder only root reads in full, listed through the agent
	await page.goto('/?open=files&path=%2Fetc');
	await expect(page.getByTestId('files-list')).toContainText('hostname');
	await shot(page, 'files');

	expect(problems).toEqual([]);
});
