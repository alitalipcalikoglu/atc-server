import type { Page } from '@playwright/test';
import { auditActions, noHorizontalOverflow, ownAccount, useSession, withDb } from './auth';
import { expect, ownTest } from './fixtures';

/** A device with a lock in the browser itself; `verified`: whether its lock is opened when asked. */
async function device(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
		options: {
			protocol: 'ctap2',
			transport: 'internal',
			hasResidentKey: true,
			hasUserVerification: true,
			isUserVerified: true,
			automaticPresenceSimulation: true
		}
	});
	return {
		unlocks: (isUserVerified: boolean) =>
			cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified })
	};
}

ownTest(
	'a passkey is added, signs in without a password and is removed',
	async ({ own, baseURL }) => {
		const { page, session } = own;
		// an account of its own: another test's sign-ins end none of its sessions
		const account = ownAccount(session.id);
		try {
			// at an IP address the card says why there is none
			await page.goto('/settings?tab=security');
			const card = page.getByTestId('passkeys');
			await expect(card).toContainText('IP adresinde çalışmaz');
			await expect(card.getByRole('button', { name: 'Geçiş anahtarı ekle' })).toHaveCount(0);

			// the same panel by a name
			const named = baseURL!.replace('127.0.0.1', 'localhost');
			await useSession(page.context(), session, named);
			await device(page).then(async (lock) => {
				await page.goto(`${named}/settings?tab=security`);
				await card.getByRole('button', { name: 'Geçiş anahtarı ekle' }).click();
				await expect(page.getByText('Geçiş anahtarı eklendi.')).toBeVisible();
				await expect(card.getByRole('row')).toHaveCount(2);
				await expect(card).toContainText('Chrome');
				// a second one on the same device for the same account is refused by the browser
				await card.getByRole('button', { name: 'Geçiş anahtarı ekle' }).click();
				await expect(card).toContainText('zaten bir geçiş anahtarı var');
				await page.setViewportSize({ width: 390, height: 844 });
				const o = await noHorizontalOverflow(page);
				expect(o.scroll).toBeLessThanOrEqual(o.client);
				await page.setViewportSize({ width: 1440, height: 900 });

				// signed out: the page that was asked for opens after the passkey
				await page.context().clearCookies();
				await page.goto(`${named}/notifications`);
				await expect(page).toHaveURL(/\/login\?next=/);
				const enter = page.getByRole('button', { name: 'Geçiş anahtarıyla gir' });
				// the device is not unlocked: nobody comes in
				await lock.unlocks(false);
				await enter.click();
				await expect(enter).toBeEnabled();
				await expect(page).toHaveURL(/\/login/);
				await lock.unlocks(true);
				await enter.click();
				await expect(page).toHaveURL(`${named}/notifications`);
				await expect(page.locator('[data-slot="sidebar-footer"]')).toContainText(account.username);

				await page.goto(`${named}/settings?tab=security`);
				await card.getByRole('button', { name: 'Geçiş anahtarını sil…' }).click();
				await page
					.getByRole('alertdialog')
					.getByRole('button', { name: 'Geçiş anahtarını sil' })
					.click();
				await expect(card.getByRole('row')).toHaveCount(0);
				await page.context().clearCookies();
				await page.goto(`${named}/login`);
				await expect(page.getByLabel('Kullanıcı adı')).toBeVisible();
				await expect(enter).toHaveCount(0);
			});
			expect(auditActions()).toEqual(
				expect.arrayContaining(['account.passkey.add', 'auth.passkey.ok', 'account.passkey.remove'])
			);
		} finally {
			withDb((db) =>
				db
					.prepare('delete from passkey where user_id = (select id from user where username = ?)')
					.run(account.username)
			);
			account.remove();
		}
	}
);
