import {
	deleteSessionRow,
	elsewhere,
	injectSession,
	ownAccount,
	readAdmin,
	sessionExists,
	withDb,
	writeAdmin
} from './auth';
import { expect, ownTest, openPage } from './fixtures';

// These tests change the shared administrator (password, username, recovery codes), so they run
// once, in order, on the desktop project only.
ownTest.describe.configure({ mode: 'serial' });
ownTest.skip(
	({ browserName, isMobile }) => browserName !== 'chromium' || !!isMobile,
	'mutates the shared administrator'
);

const NOTICE = 'Bu işlem için yeniden doğrulama gerekir';

ownTest('settings never show a re-verification notice or prompt after sign-in', async ({ own }) => {
	const { page } = own;
	for (const tab of ['account', 'general', 'security']) {
		await page.goto(`/settings?tab=${tab}`);
		await expect(page).toHaveURL(new RegExp(`/settings[?]tab=${tab}$`));
		await expect(page.getByText(NOTICE)).toHaveCount(0);
	}
});

ownTest('changing the password validates and applies without a second code', async ({ own }) => {
	ownTest.setTimeout(150_000);
	const { page, session } = own;
	const admin = readAdmin();
	const account = ownAccount(session.id);
	const next = 'Another-Strong-Pass-77';
	const fill = async (current: string, password: string, confirm: string) => {
		await page.getByLabel('Mevcut parola').fill(current);
		await page.getByLabel('Yeni parola', { exact: true }).fill(password);
		await page.getByLabel('Yeni parola (tekrar)').fill(confirm);
		await page.getByRole('button', { name: 'Parolayı değiştir' }).click();
	};

	const other = injectSession();
	withDb((db) =>
		db
			.prepare(
				'update session set user_id = (select user_id from session where id = ?) where id = ?'
			)
			.run(session.id, other.id)
	);
	await page.goto('/settings?tab=account');

	await fill('wrong-current-password', next, next);
	await expect(page.getByText('Mevcut parola hatalı.')).toBeVisible();
	await fill(admin.password, 'short', 'short');
	await expect(page.getByText('Parola en az 12 karakter olmalı.')).toBeVisible();
	await fill(admin.password, next, `${next}!`);
	await expect(page.getByText('Parolalar eşleşmiyor.')).toBeVisible();

	await fill(admin.password, next, next);
	await expect(page.getByRole('status').filter({ hasText: 'Parola değiştirildi.' })).toBeVisible();
	// whoever signed in with the old password is out, this browser stays
	expect(sessionExists(other.id)).toBe(false);
	await page.reload();
	await expect(page.getByLabel('Mevcut parola')).toBeVisible();
	account.remove();
});

ownTest('the username can be changed and is validated', async ({ own }) => {
	const { page, session } = own;
	const account = ownAccount(session.id);
	const renamed = `${account.username}-new`;
	await page.goto('/settings?tab=account');
	const field = page.getByLabel('Kullanıcı adı');
	await expect(field).toHaveValue(account.username);
	await field.fill('A B');
	await page.getByRole('button', { name: 'Kaydet' }).click();
	await expect(page.getByText(/3-32 karakter olmalı/)).toBeVisible();
	await expect(field).toHaveValue('a b');
	await field.fill(renamed);
	await page.getByRole('button', { name: 'Kaydet' }).click();
	await expect(
		page.getByRole('status').filter({ hasText: 'Kullanıcı adı kaydedildi.' })
	).toBeVisible();
	await page.reload();
	await expect(page.getByTestId('current-user').first()).toHaveText(renamed);
	account.remove();
});

ownTest(
	'security tab shows the 2FA badge and regenerating recovery codes needs a confirm',
	async ({ own }) => {
		const { page } = own;
		await page.goto('/settings?tab=security');
		await expect(page.getByText('Etkin', { exact: true })).toBeVisible();
		await expect(page.getByText('10 kullanılmamış kod kaldı.')).toBeVisible();

		// The confirm applies directly: no second code after sign-in.
		await page.getByRole('button', { name: 'Kurtarma kodlarını yenile…' }).click();
		const dialog = page.getByRole('alertdialog');
		await expect(dialog).toContainText('Kalan 10 kod hemen geçersiz olur');
		await dialog.getByRole('button', { name: 'Kodları yenile' }).click();
		await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
		const codes = await page.getByTestId('recovery-codes').locator('li').allInnerTexts();
		expect(codes).toHaveLength(10);
		await expect(page.getByText('Yeni kurtarma kodları')).toBeVisible();
		writeAdmin({ ...readAdmin(), recoveryCodes: codes });
	}
);

ownTest(
	'a recovery code signs in once and then stops working',
	async ({ own, browser, baseURL }) => {
		const admin = readAdmin();
		const code = admin.recoveryCodes[0];
		const login = async () => {
			const context = await browser.newContext({
				baseURL,
				storageState: { cookies: [], origins: [] }
			});
			const page = await openPage(context);
			await page.goto('/login');
			await page.getByLabel('Kullanıcı adı').fill(admin.username);
			await page.getByLabel('Parola').fill(admin.password);
			await page.getByRole('button', { name: 'Giriş yap' }).click();
			await page.getByRole('link', { name: 'Kurtarma kodu kullan' }).click();
			await page.getByLabel('Kurtarma kodu').fill(code);
			await page.getByRole('button', { name: 'Doğrula' }).click();
			return { page, context };
		};
		void own;
		const first = await login();
		await expect(first.page).toHaveURL(/\/$/);
		await expect(first.page.locator('h1')).toHaveText('Panel');
		await first.context.close();
		const second = await login();
		await expect(second.page.getByRole('alert')).toContainText('Kod geçersiz veya süresi dolmuş.');
		await second.context.close();
		// Drop the session the first login created.
		withDb((db) =>
			db
				.prepare(
					"delete from session where user_agent not like 'Mozilla/5.0 (Windows NT 10.0) Firefox/%' and created_at < '2999'"
				)
				.run()
		);
	}
);

ownTest(
	'the sessions tab lists sessions, marks this one and revokes another after a confirm',
	async ({ own }) => {
		const { page, session } = own;
		const other = injectSession(
			'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605.1.15',
			elsewhere()
		);
		try {
			await page.goto('/settings?tab=security');
			await expect(page.getByRole('heading', { name: 'Açık oturumlar' })).toBeVisible();
			await expect(page.getByText('Bu oturum')).toHaveCount(1);
			const row = page.getByRole('row').filter({ hasText: other.ip });
			await expect(row).toContainText('Safari · macOS');
			await expect(page.getByRole('row').filter({ hasText: 'Bu oturum' })).toContainText(
				session.ip
			);

			// Revoking is a confirm away: no second code after sign-in.
			await row.getByRole('button', { name: 'Sonlandır…' }).click();
			await expect(page.getByRole('alertdialog')).toContainText('Bu oturum etkilenmez.');
			await page
				.getByRole('alertdialog')
				.getByRole('button', { name: 'Sonlandır', exact: true })
				.click();
			await expect(
				page.getByRole('status').filter({ hasText: '1 oturum sonlandırıldı.' })
			).toBeVisible();
			await expect(page.getByRole('row').filter({ hasText: other.ip })).toHaveCount(0);
			expect(sessionExists(other.id)).toBe(false);
			expect(sessionExists(session.id)).toBe(true);

			// "End all other sessions" explains the impact; cancelling changes nothing.
			const spare = injectSession();
			await page.reload();
			await page.getByRole('button', { name: 'Diğer tüm oturumları sonlandır…' }).click();
			await expect(page.getByRole('alertdialog')).toContainText(
				'oturum hemen kapanır. Bu oturum açık kalır.'
			);
			await page.getByRole('alertdialog').getByRole('button', { name: 'Vazgeç' }).click();
			expect(sessionExists(spare.id)).toBe(true);
			deleteSessionRow(spare.id);
		} finally {
			deleteSessionRow(other.id);
		}
	}
);

ownTest(
	'the session length is chosen in the settings and covers open sessions',
	async ({ own }) => {
		const { page, session } = own;
		const daysLeft = () =>
			withDb((db) => {
				const row = db.prepare('select expires_at from session where id = ?').get(session.id);
				return (Date.parse((row as { expires_at: string }).expires_at) - Date.now()) / 86_400_000;
			});
		const choose = async (name: string) => {
			await page.getByLabel('Oturum süresi').click();
			await page.getByRole('option', { name, exact: true }).click();
			await page.getByRole('button', { name: 'Süreyi kaydet' }).click();
			await expect(page.getByRole('button', { name: 'Süreyi kaydet' })).toBeDisabled();
		};
		await page.goto('/settings?tab=security');
		await expect(page.getByLabel('Oturum süresi')).toContainText('30 gün');
		// what is chosen and not saved is still there after a look at another tab
		await page.getByLabel('Oturum süresi').click();
		await page.getByRole('option', { name: '4 ay', exact: true }).click();
		await page.getByRole('tab', { name: 'Hesap', exact: true }).click();
		await expect(page.getByLabel('Oturum süresi')).toHaveCount(0);
		await page.getByRole('tab', { name: 'Giriş güvenliği', exact: true }).click();
		await expect(page.getByLabel('Oturum süresi')).toContainText('4 ay');
		await choose('4 ay');
		await expect.poll(daysLeft).toBeGreaterThan(119);
		await choose('Süresiz');
		await expect.poll(daysLeft).toBeGreaterThan(100_000);
		await choose('30 gün');
		await expect.poll(daysLeft).toBeLessThan(31);
		await page.reload();
		await expect(page.getByLabel('Oturum süresi')).toContainText('30 gün');

		// how many can be open at once, per user; the card says the number in use
		const most = page.getByLabel('Açık oturum sınırı', { exact: true });
		await expect(most).toHaveValue('5');
		await most.fill('8');
		await page.getByRole('button', { name: 'Sınırı kaydet' }).click();
		await expect(page.getByText('Oturum sınırı kaydedildi')).toBeVisible();
		await expect(page.getByText('En fazla 8 oturum açık kalır')).toBeVisible();
		withDb((db) => db.prepare("delete from setting where key = 'session_max'").run());
	}
);
