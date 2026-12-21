import type { Locator, Page, TestInfo } from '@playwright/test';
import { noHorizontalOverflow } from './auth';
import { expect, ownTest } from './fixtures';

// Git accounts run against the in-process fake GitHub (ATC_E2E_FAKE_STATS=1): one token per
// Playwright project so the two projects never touch the same account row.

const TOKENS = {
	desktop: 'ghp_e2eFakeTokenForTheOctocatAccount00',
	phone: 'ghp_e2eFakeTokenForTheHubotAccount0000'
} as const;
const LOGINS = { desktop: 'octocat', phone: 'hubot' } as const;
type Project = keyof typeof TOKENS;
const project = (t: TestInfo): Project => (t.project.name === 'phone' ? 'phone' : 'desktop');
const accountRow = (page: Page, login: string) =>
	page.locator(`[data-testid="git-account-row"][data-login="${login}"]`);
const appRow = (page: Page, id: string) => page.locator(`[data-testid="app-row"][data-id="${id}"]`);

async function expectNoOverflow(page: Page): Promise<void> {
	const o = await noHorizontalOverflow(page);
	expect(o.scroll, 'no horizontal scroll').toBeLessThanOrEqual(o.client);
}

async function addAccount(page: Page, token: string, login: string): Promise<void> {
	await page.goto('/apps?tab=accounts');
	await page.getByRole('button', { name: 'Hesap ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Kişisel erişim anahtarı').fill(token);
	await dialog.getByRole('button', { name: 'Hesabı ekle' }).click();
	await expect(page.getByText(`${login} eklendi`)).toBeVisible();
	await expect(accountRow(page, login)).toContainText('Geçerli');
	await expect(accountRow(page, login).getByTestId('account-status')).toHaveAttribute(
		'data-status',
		'ok'
	);
	const search = page.getByRole('searchbox', { name: 'Hesap ara' });
	await search.fill('no-such-login');
	await expect(page.getByText('Eşleşen kayıt yok')).toBeVisible();
	await search.fill(login);
	await expect(accountRow(page, login)).toBeVisible();
	await search.fill('');
}

async function rowMenu(row: Locator, item: string): Promise<void> {
	await row.getByRole('button', { name: /için işlemler$/ }).click();
	await row.page().getByRole('menuitem', { name: item, exact: true }).click();
}

async function deleteApp(page: Page, id: string): Promise<void> {
	await page.goto('/apps');
	await rowMenu(appRow(page, id), 'Uygulamayı sil…');
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Uygulamayı sil', exact: true })
		.click();
	await expect(appRow(page, id)).toHaveCount(0);
}

ownTest(
	'adds a GitHub account, validates the token and checks it again',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const login = LOGINS[project(t)];
		await page.goto('/apps?tab=accounts');
		await expect(page.locator('h1')).toHaveText('Uygulamalar');
		await expectNoOverflow(page);

		await page.getByRole('button', { name: 'Hesap ekle…' }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('Metadata: read');
		await dialog.getByLabel('Kişisel erişim anahtarı').fill('not-a-token');
		await dialog.getByRole('button', { name: 'Hesabı ekle' }).click();
		await expect(dialog.getByText('ghp_, github_pat_ ya da gho_').first()).toBeVisible();
		// a well-formed token GitHub does not know
		await dialog.getByLabel('Kişisel erişim anahtarı').fill('ghp_' + 'z'.repeat(36));
		await dialog.getByRole('button', { name: 'Hesabı ekle' }).click();
		await expect(dialog.getByText('geçersiz ya da süresi dolmuş').first()).toBeVisible();
		await dialog.getByLabel('Kişisel erişim anahtarı').fill(TOKENS[project(t)]);
		await dialog.getByRole('button', { name: 'Hesabı ekle' }).click();
		await expect(page.getByText(`${login} eklendi`)).toBeVisible();

		const row = accountRow(page, login);
		await expect(row).toContainText('Geçerli');
		await expectNoOverflow(page);
		await row.getByRole('button', { name: `${login} hesabını yeniden doğrula` }).click();
		await expect(page.getByText(`${login} doğrulandı`)).toBeVisible();
	}
);

ownTest(
	'creates an app from a repository of the account and adds no key to it',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const login = LOGINS[project(t)];
		await addAccount(page, TOKENS[project(t)], login);

		await page.goto('/apps');
		await page.getByRole('button', { name: 'Yeni uygulama…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Ad', { exact: true }).fill(`Picked ${project(t)}`);
		// with an account on file the repository picker is preselected
		await expect(dialog.getByRole('radio', { name: 'Git hesabından' })).toHaveAttribute(
			'data-state',
			'on'
		);
		// the other project's account may be on file too: this test's own is chosen
		await dialog.getByRole('combobox', { name: 'Hesap' }).click();
		await page.getByRole('option', { name: new RegExp(`^${login}( |$)`) }).click();
		await dialog.getByRole('combobox', { name: 'Depo' }).click();
		await page.getByRole('textbox', { name: 'Depo ara…' }).fill('shop');
		await expect(page.getByRole('option', { name: /octocat\/workers/ })).toHaveCount(0);
		await page.getByRole('option', { name: /octocat\/shop/ }).click();
		// the default branch of the repository is picked and the branch list arrives
		await expect(dialog.getByLabel('Dal')).toContainText('main');
		// the private submodules switch waits in the advanced settings
		const submodules = dialog.getByRole('switch', { name: 'Özel alt modülleri de indir' });
		await expect(submodules).toBeHidden();
		await dialog.getByRole('button', { name: 'Gelişmiş ayarlar', exact: true }).click();
		await submodules.click();
		await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
		await expect(page.getByText(`Picked ${project(t)} oluşturuldu`)).toBeVisible();
		await expect(page).toHaveURL(/\/apps\/[\w-]+\?tab=deploy$/);
		const id = /\/apps\/([\w-]+)\?/.exec(page.url())![1];
		const repo = page.getByTestId('source-repo');
		await expect(repo).toContainText('octocat/shop');
		await expect(page.getByTestId('deploy-key')).toHaveCount(0);
		// …and the source card keeps it beside the repository
		await expect(page.getByRole('switch', { name: 'Özel alt modülleri de indir' })).toBeChecked();
		await expectNoOverflow(page);

		// removing the account names the apps that were picked through it; they stay
		await page.goto('/apps?tab=accounts');
		await accountRow(page, login)
			.getByRole('button', { name: `${login} hesabını kaldır` })
			.click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('1 uygulama ve site');
		await confirm.getByRole('button', { name: 'Hesabı kaldır' }).click();
		await expect(accountRow(page, login)).toHaveCount(0);
		await deleteApp(page, id);
	}
);

ownTest(
	'deploys a site from a GitLab account and publishes one folder of it',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const login = `ada-${project(t)}`;
		await page.goto('/apps?tab=accounts');
		await page.getByRole('button', { name: 'Hesap ekle…' }).click();
		let dialog = page.getByRole('dialog');
		await dialog.getByLabel('Sağlayıcı').click();
		await page.getByRole('option', { name: 'GitLab' }).click();
		await expect(dialog).toContainText('read_repository');
		// only GitHub has the device flow
		await expect(dialog.getByRole('radio')).toHaveCount(0);
		await expect(dialog.getByLabel('Sunucu adresi')).toHaveValue('https://gitlab.com');
		await dialog.getByLabel('Sunucu adresi').fill('http://git.test');
		await dialog.getByLabel('Kişisel erişim anahtarı').fill(`glpat-${login}`);
		await dialog.getByRole('button', { name: 'Hesabı ekle' }).click();
		await expect(dialog.getByText('https:// ile başlayan bir sunucu adresi').first()).toBeVisible();
		await dialog.getByLabel('Sunucu adresi').fill('https://git.test:8443/');
		await dialog.getByRole('button', { name: 'Hesabı ekle' }).click();
		const row = accountRow(page, login);
		await expect(row).toContainText('git.test:8443');
		await expectNoOverflow(page);

		const name = `Git folder ${project(t)}`;
		await page.goto('/sites');
		await page.getByRole('button', { name: 'Yeni site…' }).click();
		dialog = page.getByRole('dialog');
		await dialog.getByLabel('Ad', { exact: true }).fill(name);
		await dialog.getByLabel('Alan adları').fill(`git-folder-${project(t)}.test`);
		await dialog.getByRole('button', { name: 'Siteyi oluştur' }).click();
		await expect(dialog).toHaveCount(0);
		await page.goto(`/sites/git-folder-${project(t)}?tab=deploy`);
		await page.getByRole('radio', { name: 'Git hesabından' }).click();
		await page.getByLabel('Hesap', { exact: true }).click();
		await page.getByRole('option', { name: new RegExp(login) }).click();
		await page.getByRole('combobox', { name: 'Depo' }).click();
		await page.getByRole('option', { name: /team\/web\/site/ }).click();
		await expect(page.getByLabel('Dal')).toContainText('main');
		await page.getByLabel('Yayımlanacak klasör').fill('/docs/');
		await page.getByRole('button', { name: 'Kaynağı kaydet' }).click();
		const repo = page.getByTestId('source-repo');
		await expect(repo.getByRole('link')).toHaveAttribute(
			'href',
			'https://git.test:8443/team/web/site'
		);
		await expectNoOverflow(page);
		// what was saved is what the form shows again
		await page.reload();
		await expect(page.getByRole('radio', { name: 'Git hesabından' })).toHaveAttribute(
			'data-state',
			'on'
		);
		await expect(page.getByRole('combobox', { name: 'Depo' })).toContainText('team/web/site');
		await expect(page.getByLabel('Yayımlanacak klasör')).toHaveValue('docs');
		await expect(page.getByTestId('deploy-key')).toHaveCount(0);
	}
);

ownTest('authorises an account through the OAuth device flow', async ({ own }, t) => {
	ownTest.skip(
		project(t) === 'phone',
		'the device flow fake authorises one login; desktop covers it'
	);
	const { page } = own;
	await page.goto('/apps?tab=accounts');
	await page.getByRole('button', { name: 'Hesap ekle…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('radio', { name: 'GitHub ile yetkilendir' }).click();
	await expect(dialog).toContainText('Enable Device Flow');
	await dialog.getByLabel('OAuth uygulaması istemci kimliği').fill('Iv1.e2efakeclient');
	await dialog.getByRole('button', { name: 'Kodu al' }).click();
	const flow = dialog.getByTestId('device-flow');
	await expect(flow).toContainText('ABCD-1234');
	await expect(flow.getByRole('link', { name: "GitHub'da aç" })).toHaveAttribute(
		'href',
		'https://github.com/login/device'
	);
	await expect(page.getByText('octocat yetkilendirildi')).toBeVisible({ timeout: 15_000 });
	await expect(dialog).toHaveCount(0);
	const row = accountRow(page, 'octocat');
	await expect(row).toContainText('OAuth');
	await row.getByRole('button', { name: 'octocat hesabını kaldır' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Hesabı kaldır' }).click();
	await expect(row).toHaveCount(0);
});
