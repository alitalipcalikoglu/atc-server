import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Server } from 'node:net';
import { chromium, devices, expect, type FullConfig } from '@playwright/test';
import { startFakeAgent, stopFakeAgent as stopAgent } from './fake-agent';
import {
	DATA_DIR,
	noHorizontalOverflow,
	nowCounter,
	recordTotpCounter,
	STATE_FILE,
	totpAt,
	withDb,
	writeAdmin
} from './auth';

const USERNAME = 'e2e-admin';
const PASSWORD = 'Correct-Horse-Battery-42';

/**
 * Runs the first-run wizard once, at phone width, through the real UI (token, account, 2FA, recovery
 * codes) and stores the resulting signed-in state plus the known credentials for later specs.
 */
let fakeAgent: Server | null = null;
export function stopFakeAgent(): Promise<void> {
	return fakeAgent ? stopAgent(fakeAgent) : Promise.resolve();
}

export default async function globalSetup(config: FullConfig): Promise<void> {
	// The terminal E2E talks to a fake agent on the socket the web server was given.
	fakeAgent = await startFakeAgent();
	const baseURL = config.projects[0].use.baseURL!;
	const browser = await chromium.launch();
	const context = await browser.newContext({
		...devices['Pixel 7'],
		viewport: { width: 390, height: 844 },
		baseURL
	});
	const page = await context.newPage();
	const problems: string[] = [];
	page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
	page.on('console', (msg) => {
		if (msg.type() === 'error') problems.push(`console.error: ${msg.text()}`);
	});
	const noOverflow = async () => {
		const o = await noHorizontalOverflow(page);
		expect(o.scroll, 'wizard page must not scroll sideways').toBeLessThanOrEqual(o.client);
		await expect(page.locator('h1')).toHaveCount(1);
	};

	// Before setup everything leads to the wizard, and the sidebar shell is not reachable.
	await page.goto('/settings');
	await expect(page).toHaveURL(/\/setup$/);

	// Step 1: token.
	await expect(page.locator('h1')).toHaveText('Kurulum anahtarı');
	await expect(page.getByText('Adım 1 / 4')).toBeVisible();
	await noOverflow();
	await page.getByLabel('Kurulum anahtarı', { exact: true }).fill('0'.repeat(64));
	await page.getByRole('button', { name: 'Devam et' }).click();
	await expect(page.getByText('Kurulum anahtarı geçersiz.')).toBeVisible();
	const token = readFileSync(resolve(DATA_DIR, 'setup-token'), 'utf8').trim();
	expect(token).toMatch(/^[0-9a-f]{64}$/);
	await page.getByLabel('Kurulum anahtarı', { exact: true }).fill(token);
	await page.getByRole('button', { name: 'Devam et' }).click();

	// Step 2: administrator account; weak and mismatching passwords keep the typed username.
	await expect(page.locator('h1')).toHaveText('Yönetici hesabı');
	await expect(page).toHaveURL(/step=2/);
	await noOverflow();
	await page.getByLabel('Kullanıcı adı').fill(USERNAME);
	await page.getByLabel('Yeni parola').fill('short');
	await page.getByLabel('Parolayı doğrula').fill('short');
	await page.getByRole('button', { name: 'Devam et' }).click();
	await expect(page.getByText('Parola en az 12 karakter olmalı.')).toBeVisible();
	await expect(page.getByLabel('Kullanıcı adı')).toHaveValue(USERNAME);
	await page.getByLabel('Yeni parola').fill(PASSWORD);
	await page.getByLabel('Parolayı doğrula').fill(`${PASSWORD}x`);
	await page.getByRole('button', { name: 'Devam et' }).click();
	await expect(page.getByText('Parolalar eşleşmiyor.')).toBeVisible();
	await page.getByLabel('Yeni parola').fill(PASSWORD);
	await page.getByLabel('Parolayı doğrula').fill(PASSWORD);
	await page.getByRole('button', { name: 'Devam et' }).click();

	// Step 3: two-step verification is mandatory; a wrong code does not pass.
	await expect(page.locator('h1')).toHaveText('İki adımlı doğrulama');
	await expect(page).toHaveURL(/step=3/);
	await expect(page.getByTestId('totp-qr').locator('svg')).toBeVisible();
	await noOverflow();
	const secret = await page.getByLabel('Elle giriş anahtarı').inputValue();
	expect(secret).toMatch(/^[A-Z2-7]{32}$/);
	const valid = [nowCounter() - 1, nowCounter(), nowCounter() + 1].map((c) => totpAt(secret, c));
	const wrong = ['000000', '111111', '222222'].find((c) => !valid.includes(c))!;
	await page.getByLabel('Doğrulama kodu').fill(wrong);
	await page.getByRole('button', { name: 'Kodu doğrula' }).click();
	await expect(page.getByText('Kod geçersiz veya süresi dolmuş.')).toBeVisible();
	const counter = nowCounter();
	await page.getByLabel('Doğrulama kodu').fill(totpAt(secret, counter));
	await page.getByRole('button', { name: 'Kodu doğrula' }).click();

	// Step 4: recovery codes, shown once; the checkbox is required.
	await expect(page.locator('h1')).toHaveText('Kurtarma kodları');
	await expect(page).toHaveURL(/step=4/);
	await noOverflow();
	const recoveryCodes = await page.getByTestId('recovery-codes').locator('li').allInnerTexts();
	expect(recoveryCodes).toHaveLength(10);
	await page.getByRole('button', { name: 'Kurulumu tamamla' }).click();
	await expect(page.getByText('Devam etmek için kodları kaydettiğinizi onaylayın.')).toBeVisible();
	await page.getByRole('checkbox', { name: 'Kodları kaydettim' }).click();
	await page.getByRole('button', { name: 'Kurulumu tamamla' }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(page.locator('h1')).toHaveText('Panel');

	expect(problems, 'console errors and page errors during setup').toEqual([]);
	recordTotpCounter(counter);
	writeAdmin({ username: USERNAME, password: PASSWORD, secret, recoveryCodes });
	await context.storageState({ path: STATE_FILE });
	await browser.close();

	// The shared session must never be the "oldest" one the session cap evicts.
	withDb((db) => db.prepare("update session set created_at = '2999-01-01T00:00:00.000Z'").run());
}
