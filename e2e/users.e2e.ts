// More than one account: an invitation from its window to the first page of the new account, and what
// a read-only account finds on every page of the panel.
import { ACCESS } from '../src/lib/access.ts';
import { noHorizontalOverflow, ownAccount, withDb } from './auth';
import { expect, hydrated, isPhone, openPage, ownTest, project, test } from './fixtures';
import { PAGES } from './pages';
import { withSamples } from './sweep';

const PASSWORD = 'davetli-kisi-parolasi-7';

test('an invited person chooses a password, sees what the role allows and is removed again', async ({
	page,
	browser
}, info) => {
	const name = `davet-${project(info)}`;
	await page.goto('/settings?tab=users');
	await page.getByRole('button', { name: 'Kullanıcı davet et…' }).click();
	const form = page.getByRole('dialog');
	await form.getByLabel('Kullanıcı adı').fill('system');
	await form.getByRole('button', { name: 'Bağlantı oluştur' }).click();
	await expect(form).toContainText('Bu adı panel kendisi kullanır');
	await form.getByLabel('Kullanıcı adı').fill(name);
	await form.getByRole('button', { name: 'Bağlantı oluştur' }).click();
	const shown = page.getByTestId('invite-link');
	const link = /https?:\/\/\S+/.exec(await shown.innerText())![0];
	await page.getByRole('button', { name: 'Bağlantıyı aldım, kapat', exact: true }).click();
	await expect(page.getByTestId('invite-row').filter({ hasText: name })).toBeVisible();

	const { viewport } = info.project.use;
	const other = await browser.newContext({ viewport, storageState: { cookies: [], origins: [] } });
	const guest = await openPage(other);
	await guest.goto(link);
	await expect(guest.getByLabel('Kullanıcı adı')).toHaveValue(name);
	await guest.getByLabel('Yeni parola', { exact: false }).first().fill(PASSWORD);
	await guest.locator('#confirm').fill(PASSWORD);
	await guest.getByRole('button', { name: 'Hesabı aç' }).click();
	await expect(guest).toHaveURL(/\/$/);
	await guest.goto('/settings');
	await expect(guest).toHaveURL(/tab=account/);
	await expect(guest.locator('#username')).toHaveValue(name);

	await page.goto('/settings?tab=users');
	const row = page.getByTestId('user-row').filter({ hasText: name });
	await expect(row).toContainText('Salt okunur');
	await row.getByRole('button', { name: `${name} için işlemler` }).click();
	await page.getByRole('menuitem', { name: 'Hesabı sil…' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Hesabı sil' }).click();
	await expect(row).toHaveCount(0);
	await guest.goto('/');
	await expect(guest).toHaveURL(/\/login/);
	// the link worked once
	await guest.goto(link);
	await hydrated(guest);
	await guest.locator('#password').fill(PASSWORD);
	await guest.locator('#confirm').fill(PASSWORD);
	await guest.getByRole('button', { name: 'Hesabı aç' }).click();
	await expect(guest.getByText('Bu davet bağlantısı geçerli değil')).toBeVisible();
	await other.close();
});

ownTest.describe('a read-only account', () => {
	const made = withSamples();

	/** The buttons it is left with: they show something and change nothing. */
	const LOOKS =
		/^(Yenile|İlk|Önceki|Sonraki|Son|Belge|Kapat|Ara|Aramayı temizle|Filtre|Tümünü göster|Daha fazla|Ne yer kaplıyor…|\d+ (saat|gün)|.*(için işlemler|kopyala|sırala|göster|menüsü).*)/;

	ownTest(
		'finds no button that changes anything on the pages it may open',
		async ({ own }, info) => {
			ownTest.setTimeout(180_000);
			const account = ownAccount(own.session.id);
			withDb((db) =>
				db.prepare("update user set role = 'viewer' where username = ?").run(account.username)
			);
			const { page } = own;
			const found: string[] = [];
			try {
				for (const [key, address] of Object.entries(PAGES)) {
					const route = `/(app)${key === '/' ? '' : key}`;
					const rule = ACCESS[route];
					const url = address(made.samples);
					if (rule === 'admin') {
						await page.goto(url);
						await expect(page, `${key} is closed`).toHaveURL(/\/\?closed=1$/);
						await expect(page.getByTestId('access-closed')).toBeVisible();
						continue;
					}
					const tabs = (typeof rule === 'object' && rule.tabs) || [''];
					for (const tab of tabs) {
						const at = tab ? `${url}?tab=${tab}` : url;
						const answer = await page.goto(at);
						expect(answer?.status(), at).toBe(200);
						expect(new URL(page.url()).pathname + new URL(page.url()).search, at).toBe(at);
						const html = await page.content();
						for (const secret of ['POSTGRES_PASSWORD', 'valkey://', 'redis://', 'publicKey'])
							if (html.includes(secret)) found.push(`${at}: ${secret} in the page`);
						const wide = await noHorizontalOverflow(page);
						if (wide.scroll > wide.client) found.push(`${at}: scrolls sideways`);
						if (key === '/settings') continue;
						const names = await page
							.getByRole('main')
							.locator(
								'button:not([role=tab], [role=radio], [aria-pressed]):visible, [role=switch]:visible, input[type=submit]:visible'
							)
							.evaluateAll((els) =>
								els
									.filter((e) => !(e as HTMLButtonElement).disabled)
									.map((e) => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim())
							);
						for (const n of names) if (!LOOKS.test(n)) found.push(`${at}: "${n}"`);
					}
				}
				expect(found).toEqual([]);

				// what the menu offers is what it may open
				if (!isPhone(info)) {
					await page.goto('/');
					const nav = page.getByRole('navigation').first();
					await expect(nav.getByRole('link', { name: 'Siteler' })).toBeVisible();
					await expect(nav.getByRole('link', { name: 'Güvenlik' })).toHaveCount(0);
					await expect(page.getByTestId('open-terminal')).toHaveCount(0);
					// the one tool that only shows
					await page.getByTestId('open-servers').click();
					const servers = page.getByTestId('servers-window');
					await expect(servers.getByTestId('server-row').first()).toBeVisible();
					await expect(servers.getByRole('button', { name: 'Sunucu ekle…' })).toHaveCount(0);
				}
				// a link to a closed page says so and stays
				await page.goto('/sites');
				await page.getByRole('main').locator('a[href*="/sites/"]').first().click();
				await expect(page.getByText('Hesabınız salt okunur.')).toBeVisible();
				await expect(page).toHaveURL(/\/sites\?tab=sites$/);
			} finally {
				account.remove();
			}
		}
	);
});
