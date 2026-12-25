import type { TestInfo } from '@playwright/test';
import { auditActions, noHorizontalOverflow, withDb } from './auth';
import { expect, ownTest } from './fixtures';

// The mail server on the fake engine (ATC_E2E_FAKE_STATS=1). There is one per server, so the whole
// life of it is one flow, on the desktop project.
const isPhone = (t: TestInfo) => t.project.name === 'phone';

ownTest('the mail page offers the set-up @phone', async ({ own }) => {
	const { page } = own;
	await page.goto('/mail');
	await expect(page.locator('h1')).toHaveText('Posta');
	const o = await noHorizontalOverflow(page);
	expect(o.scroll).toBeLessThanOrEqual(o.client);
});

ownTest('a mail server is set up, switched off and on, and removed', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'one mail server per server');
	const { page } = own;
	withDb((db) => {
		for (const table of ['mail_alias', 'mail_account', 'mail_domain'])
			db.prepare(`delete from ${table}`).run();
		db.prepare(`delete from setting where key = 'mail'`).run();
		db.prepare(`delete from stack where name = 'atc-mail'`).run();
	});
	const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
	const closeJob = async () => {
		await expect(page.getByTestId('job-dialog')).toContainText('Tamamlandı');
		await page
			.getByTestId('job-dialog')
			.getByRole('button', { name: 'Kapat', exact: true })
			.last()
			.click();
		await expect(page.getByTestId('job-dialog')).toHaveCount(0);
	};
	const server = page.getByTestId('mail-server');

	await page.goto('/mail');
	await page.getByRole('button', { name: 'Posta sunucusu kur…' }).click();
	await dialog.getByLabel('Sunucunun posta adı').fill('mail.example.test');
	await dialog.getByLabel('İlk posta adresi').fill('ali veli@example.test');
	await dialog.getByLabel('Posta kutusunun parolası').fill('kisa');
	await dialog.getByRole('button', { name: 'Kur ve başlat' }).click();
	await expect(dialog).toContainText('Geçerli bir posta adresi girin');
	await expect(dialog).toContainText('10 ile 128 karakter arasında');
	await dialog.getByLabel('İlk posta adresi').fill('ali@example.test');
	await dialog.getByLabel('Posta kutusunun parolası').fill('uzunca-bir-parola');
	await dialog.getByRole('button', { name: 'Kur ve başlat' }).click();
	await closeJob();
	await expect(server).toContainText('Çalışıyor');
	await expect(server).toContainText('mail.example.test');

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

	await page.goto('/mail');
	await page.getByRole('switch', { name: 'Posta sunucusu açık' }).click();
	await dialog.getByRole('button', { name: 'Kapat', exact: true }).last().click();
	await closeJob();
	await expect(server).toContainText('Kapalı');
	await page.getByRole('switch', { name: 'Posta sunucusu açık' }).click();
	await dialog.getByRole('button', { name: 'Aç', exact: true }).click();
	await closeJob();
	await expect(server).toContainText('Çalışıyor');

	// removed with its mailboxes kept: the next set-up asks for none
	await page.getByRole('button', { name: 'Kaldır…' }).click();
	await dialog.getByRole('button', { name: 'Kaldır', exact: true }).click();
	await closeJob();
	await expect(page.getByTestId('mail-install')).toContainText('1 posta kutusu saklandı');
	expect(auditActions()).toEqual(
		expect.arrayContaining(['mail.install', 'mail.stop', 'mail.start', 'mail.remove'])
	);
	withDb((db) => {
		for (const table of ['mail_account', 'mail_domain']) db.prepare(`delete from ${table}`).run();
	});
});
