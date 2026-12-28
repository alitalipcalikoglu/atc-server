// Apps on PHP: the versions of the server, an app made from a PHP repository, and its settings.
import type { Page } from '@playwright/test';
import { fillTwice, expect, expectNoOverflow, ownTest, plainGit, project } from './fixtures';

/** The two projects share one server, so each has a version of its own. */
const versionOf = (t: Parameters<typeof project>[0]) => (project(t) === 'desktop' ? '8.4' : '8.3');

async function finishJob(page: Page, says: string): Promise<void> {
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText(says);
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
}

ownTest(
	'a PHP version is installed, used by an app from a repository, and removed again',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		const version = versionOf(t);
		await page.goto('/apps?tab=runtimes');
		const row = page.locator(`[data-testid="php-row"][data-version="${version}"]`);
		// a version without fixes is offered, and says so
		await expect(page.locator('[data-testid="php-row"][data-version="7.4"]')).toContainText(
			'Desteği bitti'
		);
		await expectNoOverflow(page);
		await row.getByRole('button', { name: `PHP ${version} kur…` }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Kur', exact: true }).click();
		await finishJob(page, `php${version}-fpm`);
		await expect(row).toContainText('Kurulu');
		await expect(row).toContainText('0 uygulama');

		// the repository says what it is: nothing about PHP is typed
		const name = `Blog ${project(t)}`;
		await page.goto('/apps');
		await page.getByRole('button', { name: 'Yeni uygulama…' }).click();
		const dialog = page.getByRole('dialog');
		await plainGit(dialog);
		await dialog.getByLabel('Ad', { exact: true }).fill(name);
		await dialog.getByLabel('Depo adresi').fill(`https://github.com/acme/php-${version}.git`);
		await dialog.getByRole('button', { name: 'Depoyu incele' }).click();
		await expect(dialog.getByTestId('repo-suggestions')).toContainText(
			`PHP projesi: ${version} kullanılacak (composer.json).`
		);
		await expect(dialog.getByRole('combobox', { name: 'Çalışma ortamı' })).toContainText('PHP');
		await expect(dialog.getByRole('combobox', { name: 'PHP sürümü' })).toContainText(version);
		await expect(dialog.getByLabel('Yayınlanacak klasör')).toHaveValue('public');
		await expect(dialog.getByLabel('Node sürümü')).toHaveCount(0);
		await expectNoOverflow(page);
		await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
		await expect(page).toHaveURL(/\/apps\/[\w-]+\?tab=deploy$/);
		const id = /\/apps\/([\w-]+)\?/.exec(page.url())![1];

		await page.goto('/apps?tab=runtimes');
		await expect(row).toContainText('1 uygulama');
		await expect(
			row.getByRole('button', { name: `PHP ${version} sürümünü kaldır` })
		).toBeDisabled();

		// its steps begin with Composer, and nothing speaks of the ways a Node app starts
		await page.goto(`/apps/${id}?tab=deploy`);
		await page.getByTestId('recipe').getByRole('button', { name: '4 adım' }).click();
		await expect(page.getByTestId('recipe-step').first().getByLabel('Komut')).toHaveValue(
			/^composer install/
		);
		await expect(page.getByTestId('recipe-start')).toContainText('PHP ve nginx');

		// its limits, and what a wrong one says
		await page.goto(`/apps/${id}?tab=settings`);
		const memory = page.getByLabel('İstek başına bellek');
		await expect(memory).toHaveValue('256');
		await memory.fill('512');
		await page.getByLabel('Yayınlanacak klasör').fill('../etc');
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByLabel('Yayınlanacak klasör')).toHaveAttribute('aria-invalid', 'true');
		await expect(memory).toHaveValue('512');
		await page.getByLabel('Yayınlanacak klasör').fill('public');
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText(`${name} ayarları kaydedildi`)).toBeVisible();
		await page.reload();
		await expect(memory).toHaveValue('512');
		await expectNoOverflow(page);

		// on Node instead: the version is free, and goes
		await page.getByRole('combobox', { name: 'Çalışma ortamı' }).click();
		await page.getByRole('option', { name: 'Node.js' }).click();
		await expect(memory).toHaveCount(0);
		await page.getByRole('button', { name: 'Kaydet' }).click();
		await expect(page.getByText(`${name} ayarları kaydedildi`)).toBeVisible();
		await page.goto('/apps?tab=runtimes');
		await expect(row).toContainText('0 uygulama');
		await row.getByRole('button', { name: `PHP ${version} sürümünü kaldır` }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Sürümü kaldır' }).click();
		await finishJob(page, 'Tamamlandı');
		await expect(row.getByRole('button', { name: `PHP ${version} kur…` })).toBeVisible();
	}
);

ownTest(
	'a new WordPress asks for its database and its administrator only',
	{ tag: '@phone' },
	async ({ own }) => {
		const { page } = own;
		await page.goto('/apps');
		await page.getByRole('button', { name: 'Yeni uygulama…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByRole('combobox', { name: 'Çalışma ortamı' }).click();
		await page.getByRole('option', { name: 'WordPress (PHP)' }).click();
		await expect(dialog.getByLabel('Depo adresi')).toHaveCount(0);
		await expect(dialog.getByRole('button', { name: 'Gelişmiş ayarlar' })).toHaveCount(0);
		await expect(dialog.getByRole('combobox', { name: 'Veritabanı' })).toContainText(
			'Yeni MariaDB veritabanı'
		);
		await dialog.getByLabel('Ad', { exact: true }).fill('Günlük');
		await dialog.getByLabel('Yönetici e-postası').fill('biri@ornek.test');
		// user request (2026-12-28): what is typed can be looked at, and is asked for twice
		const password = dialog.getByLabel('Yönetici parolası', { exact: true });
		const again = dialog.getByLabel('Yönetici parolası (tekrar)');
		await password.fill('uzunca-bir-parola');
		await again.fill('uzunca-bir-parole');
		await expect(password).toHaveAttribute('type', 'password');
		await dialog.getByRole('button', { name: 'Yazılanı göster' }).first().click();
		await expect(password).toHaveAttribute('type', 'text');
		await expect(again).toHaveAttribute('type', 'text');
		await dialog.getByRole('button', { name: 'Yazılanı gizle' }).first().click();
		await expect(password).toHaveAttribute('type', 'password');
		await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
		await expect(dialog.getByText('Parolalar eşleşmiyor.')).toBeVisible();
		await fillTwice(dialog, 'Yönetici parolası', 'kisa');
		await expectNoOverflow(page);
		await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
		await expect(dialog.getByText('En az 12, en çok 200 karakter girin.')).toBeVisible();
		await expect(dialog.getByLabel('Yönetici e-postası')).toHaveValue('biri@ornek.test');
		await expect(page.getByTestId('app-row').filter({ hasText: 'Günlük' })).toHaveCount(0);
	}
);
