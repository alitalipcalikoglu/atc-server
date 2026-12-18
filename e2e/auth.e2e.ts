import { auditActions, noHorizontalOverflow, readAdmin, sessionExists, withTotp } from './auth';
import { expect, openNav, ownTest, test } from './fixtures';

test.describe('signed out', () => {
	test.use({ storageState: { cookies: [], origins: [] } });

	test('protected pages redirect to the login page and remember the target', async ({ page }) => {
		await page.goto('/settings?tab=security');
		await expect(page).toHaveURL(/\/login\?next=%2Fsettings%3Ftab%3Dsecurity$/);
		await expect(page.locator('h1')).toHaveCount(1);
		await expect(page.locator('h1')).toHaveText('Giriş yap');
		await expect(page).toHaveTitle(/^Giriş yap · .+$/);
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
	});

	// regression: a half-typed address was kept as the target, so signing in ended on a 404
	test('an address that is no page is not returned to after signing in', async ({ page }) => {
		const target = page.locator('input[name="next"]');
		await page.goto('/l');
		await expect(page).toHaveURL(/\/login\?next=%2Fl$/);
		await expect(target).toHaveValue('/');
		await page.goto('/login?next=%2Fapi%2Fhealth');
		await expect(target).toHaveValue('/');
		await page.goto('/apps/some-app?tab=files');
		await expect(target).toHaveValue('/apps/some-app?tab=files');
	});

	test.describe('with a lost connection', () => {
		test.use({ requestsFail: true });
		// regression: a lost connection replaced the form with an error page
		test('a request that cannot be sent leaves the form as it was typed', async ({ page }) => {
			await page.goto('/login');
			await page.getByLabel('Kullanıcı adı').fill('admin');
			await page.getByLabel('Parola').fill('x');
			await page.route(/\/login/, (r) =>
				r.request().method() === 'POST' ? r.abort() : r.continue()
			);
			await page.getByRole('button', { name: 'Giriş yap' }).click();
			await expect(page.getByText(/İstek gönderilemedi/)).toBeVisible();
			await expect(page.getByLabel('Kullanıcı adı')).toHaveValue('admin');
			await expect(page.getByRole('button', { name: 'Giriş yap' })).toBeEnabled();
		});
	});

	test('the login page is reachable in English and keeps the locale in redirects', async ({
		page
	}) => {
		await page.goto('/en/settings');
		await expect(page).toHaveURL(/\/en\/login\?next=%2Fen%2Fsettings$/);
		await expect(page.locator('h1')).toHaveText('Sign in');
		await expect(page.locator('html')).toHaveAttribute('lang', 'en');
	});

	test('login fields use the right input types and are tappable', async ({ page }, testInfo) => {
		await page.goto('/login');
		await expect(page.getByLabel('Parola')).toHaveAttribute('type', 'password');
		await expect(page.getByLabel('Parola')).toHaveAttribute('autocomplete', 'current-password');
		await expect(page.getByLabel('Kullanıcı adı')).toHaveAttribute('autocomplete', 'username');
		for (const el of await page.getByRole('main').getByRole('button').all()) {
			expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(35.5);
		}
		if (testInfo.project.name === 'phone') {
			const size = await page.getByLabel('Parola').evaluate((e) => getComputedStyle(e).fontSize);
			expect(size).toBe('16px');
		}
	});

	test('password then TOTP signs in, lands on the target and sign-out ends access', async ({
		page
	}) => {
		test.setTimeout(150_000);
		const admin = readAdmin();
		await page.goto('/settings?tab=security');
		await page.getByLabel('Kullanıcı adı').fill(admin.username);
		await page.getByLabel('Parola').fill(admin.password);
		await page.getByRole('button', { name: 'Giriş yap' }).click();
		await expect(page).toHaveURL(/\/login\/totp$/);
		await expect(page.locator('h1')).toHaveText('İki adımlı doğrulama');
		await expect(page.getByLabel('Doğrulama kodu')).toHaveAttribute(
			'autocomplete',
			'one-time-code'
		);
		await expect(page.getByLabel('Doğrulama kodu')).toHaveAttribute('inputmode', 'numeric');

		// A wrong code is refused with a generic message and does not use up the real one.
		await page.getByLabel('Doğrulama kodu').fill('000000');
		await page.getByRole('button', { name: 'Doğrula' }).click();
		await expect(page.getByRole('alert')).toContainText('Kod geçersiz veya süresi dolmuş.');

		await withTotp(async (code) => {
			await page.getByLabel('Doğrulama kodu').fill(code);
			await page.getByRole('button', { name: 'Doğrula' }).click();
			await expect(page).toHaveURL(/\/settings\?tab=security$/);
		});
		await expect(page.locator('h1')).toHaveText('Ayarlar');
		const sidebar = await openNav(page);
		await expect(sidebar.getByTestId('current-user')).toHaveText(admin.username);
		if (await page.locator('[data-sidebar="trigger"]').isVisible())
			await page.keyboard.press('Escape');
		expect(auditActions()).toEqual(expect.arrayContaining(['auth.totp.fail', 'auth.login.ok']));

		// Signed-in users are sent away from the sign-in pages.
		await page.goto('/login');
		await expect(page).toHaveURL(/\/$/);

		// Sign out goes through the themed confirm dialog, then access is gone.
		const nav = await openNav(page);
		await nav.getByRole('button', { name: 'Çıkış yap…' }).click();
		const dialog = page.getByRole('alertdialog');
		await expect(dialog).toContainText('diğer oturumlar ve ayarlar etkilenmez');
		await dialog.getByRole('button', { name: 'Çıkış yap', exact: true }).click();
		await expect(page).toHaveURL(/\/login$/);
		await page.goto('/');
		// the home page needs no return address
		await expect(page).toHaveURL(/\/login$/);
		expect(auditActions()).toContain('auth.logout');
	});

	test('Enter submits the password and the code forms without clicking a button', async ({
		page
	}) => {
		test.setTimeout(150_000);
		const admin = readAdmin();
		await page.goto('/login');
		await page.getByLabel('Kullanıcı adı').fill(admin.username);
		await page.getByLabel('Parola').fill(admin.password);
		await page.getByLabel('Parola').press('Enter');
		await expect(page).toHaveURL(/\/login\/totp$/);
		await withTotp(async (code) => {
			await page.getByLabel('Doğrulama kodu').fill(code);
			await page.getByLabel('Doğrulama kodu').press('Enter');
			await expect(page).toHaveURL(/\/$/);
		});
		await expect(page.locator('h1')).toHaveText('Panel');
	});

	test('the second-factor page offers a recovery code and rejects a bad one', async ({ page }) => {
		const admin = readAdmin();
		await page.goto('/login');
		await page.getByLabel('Kullanıcı adı').fill(admin.username);
		await page.getByLabel('Parola').fill(admin.password);
		await page.getByRole('button', { name: 'Giriş yap' }).click();
		await expect(page).toHaveURL(/\/login\/totp$/);
		await page.getByRole('link', { name: 'Kurtarma kodu kullan' }).click();
		await expect(page).toHaveURL(/mode=recovery/);
		await page.getByLabel('Kurtarma kodu').fill('zzzz-zzzz');
		await page.getByRole('button', { name: 'Doğrula' }).click();
		await expect(page.getByRole('alert')).toContainText('Kod geçersiz veya süresi dolmuş.');
		await page.getByRole('link', { name: 'Doğrulama kodu kullan' }).click();
		await expect(page.getByLabel('Doğrulama kodu')).toBeVisible();
	});

	test('the second-factor page needs a password step first', async ({ page }) => {
		await page.goto('/login/totp');
		await expect(page).toHaveURL(/\/login$/);
	});

	test('setup is gone after the administrator exists', async ({ request }) => {
		expect((await request.get('/setup')).status()).toBe(404);
		const res = await request.get('/en/setup');
		expect(res.status()).toBe(404);
		const health = (await (await request.get('/api/health')).json()) as {
			setup: string;
			ok: boolean;
		};
		expect(health.setup).toBe('done');
		expect(health).not.toHaveProperty('token');
	});

	test('wrong credentials give one generic message and repeated failures lock the account', async ({
		page
	}, testInfo) => {
		// All tests share one IP, whose limit is 10 failures per 15 minutes; run this only once.
		test.skip(testInfo.project.name !== 'desktop', 'shares the per-IP failure budget');
		const admin = readAdmin();
		const submit = async (username: string, password: string) => {
			await page.getByLabel('Kullanıcı adı').fill(username);
			await page.getByLabel('Parola').fill(password);
			await page.getByRole('button', { name: 'Giriş yap' }).click();
		};
		await page.goto('/login');
		await submit(admin.username, 'definitely-wrong-password');
		const known = page.getByRole('alert');
		await expect(known).toContainText('Kullanıcı adı veya parola hatalı.');
		await expect(page.getByLabel('Kullanıcı adı')).toHaveValue(admin.username);
		await submit('no-such-user', 'definitely-wrong-password');
		await expect(known).toContainText('Kullanıcı adı veya parola hatalı.');
		await expect(known).not.toContainText('bulunamadı');

		const victim = `lock-${Date.now()}`;
		for (let i = 0; i < 4; i++) {
			await submit(victim, `wrong-password-${i}`);
			await expect(known).toContainText('Kullanıcı adı veya parola hatalı.');
		}
		await submit(victim, 'wrong-password-5');
		await expect(known).toContainText(
			'Çok fazla başarısız deneme. 15 dakika sonra tekrar deneyin.'
		);
		await submit(victim, 'wrong-password-6');
		await expect(known).toContainText('Çok fazla başarısız deneme');
		expect(auditActions()).toContain('auth.login.fail');
	});
});

ownTest(
	'sign-out from the sidebar deletes the session and the cookie',
	{ tag: '@phone' },
	async ({ own }) => {
		const { page, session } = own;
		await page.goto('/');
		await expect(page.locator('h1')).toHaveText('Panel');
		expect(sessionExists(session.id)).toBe(true);
		const nav = await openNav(page);
		await nav.getByRole('button', { name: 'Çıkış yap…' }).click();
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Çıkış yap', exact: true })
			.click();
		await expect(page).toHaveURL(/\/login$/);
		expect(sessionExists(session.id)).toBe(false);
		await page.goto('/settings');
		await expect(page).toHaveURL(/\/login\?next=/);
	}
);

ownTest('a forged or unknown session cookie is rejected and cleared', async ({ own, baseURL }) => {
	const { page } = own;
	await page
		.context()
		.addCookies([
			{ name: 'atc_session', value: 'x'.repeat(43), url: baseURL!, httpOnly: true, sameSite: 'Lax' }
		]);
	await page.goto('/settings');
	await expect(page).toHaveURL(/\/login\?next=/);
});

test(
	'the menu signs out from the name row and keeps the user, language and theme in one row',
	{
		tag: '@phone'
	},
	async ({ page }) => {
		await page.goto('/server');
		const nav = await openNav(page);
		const sameRow = (a: { y: number; height: number }, b: { y: number; height: number }) =>
			Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)) <= 4;
		const brand = (await nav.getByTestId('brand').boundingBox())!;
		const logout = nav.getByRole('button', { name: 'Çıkış yap…' });
		const out = (await logout.boundingBox())!;
		expect(sameRow(brand, out)).toBe(true);
		expect(out.x).toBeGreaterThan(brand.x);
		// in the text colour, not red
		const colours = await logout.evaluate((el) => ({
			icon: getComputedStyle(el).color,
			text: getComputedStyle(el.closest('[data-sidebar="sidebar"]') ?? document.body).color
		}));
		expect(colours.icon).toBe(colours.text);
		const user = (await nav.getByTestId('current-user').boundingBox())!;
		const locales = nav.locator('nav').last();
		expect(sameRow(user, (await locales.boundingBox())!)).toBe(true);
		const theme = nav.getByRole('button', { name: /temaya geç/ });
		expect(sameRow(user, (await theme.boundingBox())!)).toBe(true);
	}
);
