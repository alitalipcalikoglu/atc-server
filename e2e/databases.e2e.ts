import type { TestInfo } from '@playwright/test';
import { auditActions, withDb } from './auth';
import { expect, ownTest, expectNoOverflow, project } from './fixtures';

// The databases pages run on the in-process fake engine (ATC_E2E_FAKE_STATS=1): provisioning adds a
// fake container, dumps and restores are fake jobs. Both Playwright projects share one database, so
// every database is named after its project. Containers are only restarted, never stopped, because
// the docker suite prunes stopped containers.

const idOf = (t: TestInfo) => `e2e-${project(t)}`;

// One after another: they share one stand-in of the server (or one row of the database), and a later
// test starts from what the one before it left.
ownTest.describe.configure({ mode: 'serial' });

ownTest('the databases pages open right after sign-in without a second code', async ({ own }) => {
	await own.page.goto('/databases');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
});

ownTest(
	'creates a database, shows the password once and lands on its page',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await page.goto('/databases');
		await expect(page.locator('h1')).toHaveText('Veritabanları');
		await expect(page.locator('h1')).toHaveCount(1);
		await expectNoOverflow(page);

		await page.getByRole('button', { name: 'Yeni veritabanı…' }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByLabel('Veritabanı adı')).toBeVisible();
		// the engine decides which fields exist
		await dialog.getByRole('combobox', { name: 'Motor' }).click();
		await page.getByRole('option', { name: 'Valkey' }).click();
		await expect(dialog.getByLabel('Veritabanı adı')).toHaveCount(0);
		// the version list follows the engine and is read from Docker Hub; the pinned default is selected
		await expect(dialog.getByRole('combobox', { name: 'Sürüm' })).toHaveText('9');
		await dialog.getByRole('combobox', { name: 'Sürüm' }).click();
		await expect(page.getByRole('option')).toHaveText(['9', '8.1', '8.0']);
		await page.keyboard.press('Escape');
		for (const [name, version] of [
			['MySQL', '9'],
			['MongoDB', '9.0']
		]) {
			await dialog.getByRole('combobox', { name: 'Motor' }).click();
			await page.getByRole('option', { name }).click();
			await expect(dialog.getByLabel('Kullanıcı adı')).toBeVisible();
			await expect(dialog.getByRole('combobox', { name: 'Sürüm' })).toHaveText(version);
		}
		await dialog.getByRole('combobox', { name: 'Motor' }).click();
		await page.getByRole('option', { name: 'PostgreSQL' }).click();
		await expect(dialog.getByLabel('Kullanıcı adı')).toBeVisible();
		await expect(dialog.getByRole('combobox', { name: 'Sürüm' })).toHaveText('18');
		await dialog.getByRole('combobox', { name: 'Sürüm' }).click();
		await expect(page.getByRole('option')).toHaveText(['18', '17', '16', '15']);
		await page.getByRole('option', { name: '17' }).click();

		await dialog.getByLabel('Ad', { exact: true }).fill(idOf(t));
		await dialog.getByLabel('Veritabanı adı').fill('Bad Name');
		await dialog.getByRole('button', { name: 'Veritabanını oluştur' }).click();
		await expect(
			dialog.getByText('Küçük harf, rakam ve alt çizgi kullanın; harfle başlayın.')
		).toBeVisible();
		await expect(dialog.getByLabel('Ad', { exact: true })).toHaveValue(idOf(t));
		await expect(dialog.getByRole('combobox', { name: 'Sürüm' })).toHaveText('17');
		await dialog.getByLabel('Veritabanı adı').fill('shop');
		await dialog.getByRole('button', { name: 'Veritabanını oluştur' }).click();

		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText(`started atc-db-${idOf(t)}`);
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();

		// the password is shown in the open exactly once
		const creds = page.getByTestId('credentials-dialog');
		await expect(creds).toBeVisible();
		const password = (await creds.getByTestId('conn-password').textContent())!.trim();
		expect(password.length).toBeGreaterThan(20);
		await expect(creds.getByTestId('conn-url-host')).toContainText(`127.0.0.1:5`);
		await expect(creds.getByTestId('conn-user')).toHaveText(`e2e_${project(t)}`);
		await creds.getByRole('button', { name: 'Tamam, kaydettim' }).click();
		await expect(page).toHaveURL(new RegExp(`/databases/${idOf(t)}$`));
		await expect(page.locator('h1')).toHaveText(idOf(t));
		expect(auditActions()).toContain('databases.create');

		// later the password is masked until asked for
		await page.getByRole('tab', { name: 'Genel bakış' }).click();
		const info = page.getByTestId('connection-info');
		await expect(info.getByTestId('conn-password')).toHaveText('••••••••');
		await expect(info.getByTestId('conn-url-docker')).not.toContainText(password);
		await info.getByRole('button', { name: 'Göster' }).click();
		await expect(info.getByTestId('conn-password')).toHaveText(password);
		await expect(info.getByTestId('conn-url-docker')).toContainText(`atc-db-${idOf(t)}:5432`);
		await expectNoOverflow(page);
	}
);

ownTest('lists the database and walks its tabs', { tag: '@phone' }, async ({ own }, t) => {
	const { page } = own;
	await page.goto('/databases');
	const row = page.locator(`[data-testid="database-row"][data-id="${idOf(t)}"]`);
	await expect(row).toContainText('PostgreSQL 17');
	await expect(row.getByTestId('database-state')).toHaveAttribute('data-state', 'running');
	await expectNoOverflow(page);
	const search = page.getByRole('searchbox', { name: 'Veritabanı ara' });
	await search.fill('no-such-db');
	await expect(page.getByText('Eşleşen kayıt yok')).toBeVisible();
	await search.fill(idOf(t));
	await expect(row).toBeVisible();

	await row.getByRole('link', { name: idOf(t) }).click();
	await expect(page.getByRole('tab', { name: 'Genel bakış' })).toBeVisible();
	await expect(page.getByText(`atc-db-${idOf(t)}-data`)).toBeVisible();
	await expect(page.getByText('postgres:17')).toBeVisible();
	await expectNoOverflow(page);
	// regression: the connection had a tab of its own; it is a card of the overview now
	await expect(page.getByRole('tab', { name: 'Bağlantı' })).toHaveCount(0);
	for (const tab of ['Yedekler', 'Ayarlar']) {
		await page.getByRole('tab', { name: tab }).click();
		await expect(page.locator('h1')).toHaveCount(1);
		await expectNoOverflow(page);
	}
});

ownTest(
	'shows the tables, finds, writes and removes a row, and runs a statement',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await page.goto(`/databases/${idOf(t)}?tab=data`);
		await page.getByTestId('data-objects').getByRole('link', { name: 'customers' }).click();
		const rows = page.getByTestId('data-rows').getByRole('row');
		await expect(rows).toHaveCount(51);
		await expect(page.getByTestId('data-total')).toHaveText('120 kayıt');
		await page.getByRole('radio', { name: 'Tablolar' }).click();
		await page.getByTestId('data-objects').getByRole('link', { name: 'customers' }).click();
		await expectNoOverflow(page);
		await page.getByRole('link', { name: 'Sonraki' }).click();
		await expect(page).toHaveURL(/page=2/);
		await expect(rows.nth(1)).toContainText('Ayşe Demir 51');

		// the filter and the order are part of the address
		await page.getByLabel('Değer', { exact: true }).fill('119');
		await page.getByRole('combobox', { name: 'Sütun' }).click();
		await page.getByRole('option', { name: 'name', exact: true }).click();
		await page.getByRole('button', { name: 'Filtrele' }).click();
		await expect(rows).toHaveCount(2);
		await expect(page).toHaveURL(/value=119/);
		await page.getByRole('link', { name: 'Filtreyi kaldır' }).click();
		await page.getByRole('link', { name: 'id', exact: true }).click();
		await page.getByRole('link', { name: 'id', exact: true }).click();
		await expect(rows.nth(1)).toContainText('120');

		// only what was changed is sent; an unchanged window cannot be saved
		await page.getByRole('button', { name: 'Kaydı aç: 120' }).click();
		const dialog = page.getByRole('dialog');
		const save = dialog.getByRole('button', { name: 'Kaydı kaydet' });
		await expect(dialog.getByLabel('created_at')).toHaveAttribute('readonly', '');
		await expect(save).toBeDisabled();
		await dialog.getByLabel('note', { exact: true }).fill("it's <b>new</b>");
		await dialog
			.getByTestId('data-field')
			.filter({ hasText: 'email' })
			.getByRole('checkbox')
			.click();
		await save.click();
		await expect(dialog).toHaveCount(0);
		await expect(rows.nth(1)).toContainText("it's <b>new</b>");
		await expect(rows.nth(1)).toContainText('NULL');

		await page.getByRole('button', { name: 'Yeni kayıt…' }).click();
		await dialog.getByLabel('name', { exact: true }).fill('Deniz Ak');
		await save.click();
		await expect(dialog).toHaveCount(0);
		await expect(rows.nth(1)).toContainText('Deniz Ak');
		await page.getByRole('button', { name: 'Kaydı sil: 121' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('121');
		await confirm.getByRole('button', { name: 'Kaydı sil' }).click();
		await expect(rows.nth(1)).toContainText('120');

		await page.getByRole('radio', { name: 'Yapı' }).click();
		await expect(page.getByTestId('data-columns')).toContainText('timestamp with time zone');
		await expect(page.getByTestId('data-indexes')).toContainText('btree (id)');
		await expectNoOverflow(page);

		await page.getByRole('radio', { name: 'Sorgu' }).click();
		const query = page.getByLabel('SQL komutu');
		await query.fill('delete from customers');
		await page.getByRole('button', { name: 'Çalıştır', exact: true }).click();
		await expect(page.getByRole('alert')).toContainText('Değişikliğe izin ver');
		await query.fill('select * from customers limit 5');
		await page.getByRole('button', { name: 'Çalıştır', exact: true }).click();
		await expect(page.getByTestId('data-result-rows').getByRole('row')).toHaveCount(6);
		await expectNoOverflow(page);
		await query.fill("update customers set note = 'x' where \"id\" = '7'");
		await page.getByRole('switch', { name: 'Değişikliğe izin ver' }).click();
		await page.getByRole('button', { name: 'Çalıştır…' }).click();
		await expect(confirm).toContainText('geri alınamaz');
		await confirm.getByRole('button', { name: 'Komutu çalıştır' }).click();
		await expect(page.getByTestId('data-result')).toContainText('1 kayıt değişti');
		expect(auditActions()).toEqual(
			expect.arrayContaining(['databases.dataSave', 'databases.dataInsert', 'databases.dataRemove'])
		);
	}
);

ownTest('restarts the database after a confirm', async ({ own }, t) => {
	const { page } = own;
	await page.goto(`/databases/${idOf(t)}`);
	await page.getByRole('button', { name: 'Yeniden başlat…', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('birkaç saniye bağlanamaz');
	await dialog.getByRole('button', { name: 'Yeniden başlat', exact: true }).click();
	await expect(page.getByText(`${idOf(t)} yeniden başlatıldı`)).toBeVisible();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByTestId('database-state')).toHaveAttribute('data-state', 'running');
});

ownTest(
	'takes a backup, restores it after a confirm and downloads it',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await page.goto(`/databases/${idOf(t)}?tab=dumps`);
		await expect(page.getByText('Yedek yok')).toBeVisible();

		await page.getByRole('button', { name: 'Yedek al…' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Yedek al', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		// the dump is a script now (every database of the server, its roles): the log shows its file
		await expect(job).toContainText(`dumps/${idOf(t)}/`);
		await expect(job).toContainText('== done');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();

		const dump = page.getByTestId('dump-row');
		await expect(dump).toHaveCount(1);
		await expect(dump).toHaveAttribute('data-status', 'ok');
		await expect(dump).toContainText('Tamamlandı');
		await expectNoOverflow(page);

		await dump.getByRole('button', { name: /için işlemler$/ }).click();
		const [download] = await Promise.all([
			page.waitForEvent('download'),
			page.getByRole('menuitem', { name: 'İndir' }).click()
		]);
		expect(download.suggestedFilename()).toMatch(/\.dump$/);
		expect(auditActions()).toContain('databases.dump.download');

		await dump.getByRole('button', { name: /için işlemler$/ }).click();
		await page.getByRole('menuitem', { name: 'Geri yükle…', exact: true }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('üzerine yazılır');
		// the panel saves what is there first, unless this is ticked
		const unsaved = confirm.getByLabel('Mevcut verinin yedeğini almadan yükle');
		await expect(unsaved).not.toBeChecked();
		await expect(confirm).toContainText('yükleme başlamaz');
		await confirm.getByRole('button', { name: 'Geri yükle', exact: true }).click();
		const restore = page.getByTestId('job-dialog');
		await expect(restore).toContainText('$ load ');
		await expect(restore).toContainText('Tamamlandı');
		await restore.getByRole('button', { name: 'Kapat', exact: true }).click();
		expect(auditActions()).toEqual(expect.arrayContaining(['databases.dump', 'databases.restore']));

		// what was there before the load is a backup of its own in the list
		await expect(dump).toHaveCount(2);

		// regression: the dump can also go into a database of its own
		await dump
			.last()
			.getByRole('button', { name: /için işlemler$/ })
			.click();
		await page.getByRole('menuitem', { name: 'Yeni veritabanına geri yükle…' }).click();
		const copy = page.getByRole('dialog');
		await expect(copy).toContainText('dokunulmaz');
		const copyName = await copy.getByRole('textbox', { name: 'Ad' }).inputValue();
		expect(copyName).toMatch(/ kopya$/);
		await expectNoOverflow(page);
		await copy.getByRole('button', { name: 'Oluştur ve yükle' }).click();
		const copied = page.getByTestId('job-dialog');
		await expect(copied).toContainText('$ load ');
		await expect(copied).toContainText('Tamamlandı');
		await copied.getByRole('button', { name: 'Kapat', exact: true }).click();
		expect(auditActions()).toContain('databases.restore.new');

		for (const left of [1, 0]) {
			await dump
				.last()
				.getByRole('button', { name: /için işlemler$/ })
				.click();
			await page.getByRole('menuitem', { name: 'Sil…', exact: true }).click();
			await page.getByRole('alertdialog').getByRole('button', { name: 'Yedeği sil' }).click();
			await expect(dump).toHaveCount(left);
		}

		// an uploaded dump joins the list as a finished, restorable backup
		await page.getByRole('button', { name: 'Yedek yükle…' }).click();
		const upload = page.getByRole('dialog');
		await upload.getByLabel('Yedek dosyası').setInputFiles({
			name: 'notes.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('nope')
		});
		await expect(upload.getByText('Dosya uzantısı şunlardan biri olmalı')).toBeVisible();
		await expect(upload.getByRole('button', { name: 'Yükle', exact: true })).toBeDisabled();
		await upload.getByLabel('Yedek dosyası').setInputFiles({
			name: 'from-laptop.dump',
			mimeType: 'application/octet-stream',
			buffer: Buffer.from('PGDMP fake')
		});
		await upload.getByRole('button', { name: 'Yükle', exact: true }).click();
		await expect(page.getByText('from-laptop.dump yüklendi')).toBeVisible();
		const uploaded = page.getByTestId('dump-row');
		await expect(uploaded).toHaveCount(1);
		await expect(uploaded).toHaveAttribute('data-status', 'ok');
		await expect(uploaded).toContainText('upload-from-laptop.dump');
		await uploaded.getByRole('button', { name: /için işlemler$/ }).click();
		await expect(page.getByRole('menuitem', { name: 'Geri yükle…', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		expect(auditActions()).toEqual(expect.arrayContaining(['databases.dump.upload']));
	}
);

ownTest(
	'keeps every change, goes back to a moment beside it and in place, and turns it off',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await page.goto(`/databases/${idOf(t)}?tab=dumps`);
		const window = page.getByRole('dialog').or(page.getByRole('alertdialog'));
		const job = page.getByTestId('job-dialog');
		const finish = async () => {
			await expect(job).toContainText('Tamamlandı');
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();
			await expect(job).toHaveCount(0);
		};
		const open = async (button: string) => {
			await page.getByRole('button', { name: button, exact: true }).click();
			await expect(window).toBeVisible();
			await expectNoOverflow(page);
		};

		await open('Aç…');
		await expect(window).toContainText('yeniden başlatılır');
		await expect(window.getByLabel('Kaç gün geriye')).toHaveValue('7');
		await window.getByRole('button', { name: 'Aç ve yeniden başlat' }).click();
		await expect(job).toContainText('a copy of the whole database');
		await finish();
		await expect(page.getByText('7 gün', { exact: true })).toBeVisible();

		await open('Süreyi değiştir…');
		await window.getByLabel('Kaç gün geriye').fill('3');
		await window.getByRole('button', { name: 'Kaydet' }).click();
		await finish();
		await expect(page.getByText('3 gün', { exact: true })).toBeVisible();

		await open('Bir ana dön…');
		await window.getByLabel(/^An \(/).evaluate((input: HTMLInputElement) => {
			input.removeAttribute('min');
			input.value = '2020-01-01T00:00:00';
		});
		await window.getByRole('button', { name: 'Dön', exact: true }).click();
		await expect(window).toContainText('Bu andan önce alınmış bir kopya yok');
		await page.keyboard.press('Escape');
		await expect(window).toHaveCount(0);

		await open('Bir ana dön…');
		await expect(window).toContainText('dokunulmaz');
		await expect(window.getByRole('textbox', { name: 'Ad' })).toHaveValue(/ \(geçmiş\)$/);
		await window.getByRole('button', { name: 'Dön', exact: true }).click();
		await expect(job).toContainText('play the log');
		await finish();

		await page.goto(`/databases/${idOf(t)}?tab=dumps`);
		await open('Bir ana dön…');
		await window.getByRole('combobox', { name: 'Nereye' }).click();
		await page.getByRole('option', { name: 'Bu veritabanının yerine' }).click();
		await expect(window).toContainText('Şimdiki veriler silinmez');
		await expect(window.getByRole('textbox', { name: 'Ad' })).toHaveCount(0);
		await window.getByRole('button', { name: 'Dön', exact: true }).click();
		await expect(job).toContainText('the data of before is kept as');
		await finish();

		await open('Kapat…');
		await window.getByRole('button', { name: 'Kapat ve sil' }).click();
		await finish();
		await expect(page.getByRole('button', { name: 'Aç…', exact: true })).toBeVisible();
		expect(auditActions()).toEqual(
			expect.arrayContaining(['databases.rewind.set', 'databases.rewind'])
		);
	}
);

ownTest('changes the database settings and rebuilds the container', async ({ own }, t) => {
	const { page } = own;
	await page.goto(`/databases/${idOf(t)}?tab=settings`);
	const form = page.getByTestId('db-settings-form');
	await expect(form.getByLabel('Ad', { exact: true })).toHaveValue(idOf(t));
	await expect(form.getByLabel('Veritabanı adı')).toHaveValue('shop');
	await expect(form.getByLabel('Kullanıcı adı')).toHaveValue(`e2e_${project(t)}`);
	await expect(form.getByRole('switch', { name: 'Sunucudan erişim' })).toBeChecked();
	// nothing changed: no job, a quiet toast
	await form.getByRole('button', { name: 'Ayarları kaydet' }).click();
	await expect(page.getByText('Değişiklik yok')).toBeVisible();
	// the toast comes to rest over the save button: a click while it slides in went to the toast
	await expect(page.getByText('Değişiklik yok')).toBeHidden();
	// a bad identifier is refused inline
	await form.getByLabel('Veritabanı adı').fill('Bad Name');
	await form.getByRole('button', { name: 'Ayarları kaydet' }).click();
	await expect(
		form.getByText('Küçük harf, rakam ve alt çizgi kullanın; harfle başlayın.')
	).toBeVisible();
	// renaming the database and the user and closing the host port rebuilds the container as a job
	await form.getByLabel('Veritabanı adı').fill('store');
	await form.getByLabel('Kullanıcı adı').fill(`owner_${project(t)}`);
	await form.getByRole('switch', { name: 'Sunucudan erişim' }).click();
	await expect(form.getByText('Kapsayıcı yeniden oluşturulur')).toBeVisible();
	await form.getByRole('button', { name: 'Ayarları kaydet' }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText(`rename role e2e_${project(t)} → owner_${project(t)}`);
	await expect(job).toContainText('rename database shop → store');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(form.getByLabel('Veritabanı adı')).toHaveValue('store');
	await expect(form.getByRole('switch', { name: 'Sunucudan erişim' })).not.toBeChecked();
	await page.getByRole('tab', { name: 'Genel bakış' }).click();
	await expect(page.getByTestId('connection-info')).toContainText(`owner_${project(t)}`);
	await expect(page.getByTestId('connection-info')).toContainText('/store');
	expect(auditActions()).toContain('databases.update');
	// a memory limit is one more reason to make the container again, and is kept
	await page.getByRole('tab', { name: 'Ayarlar' }).click();
	const memory = form.getByLabel('Bellek sınırı');
	await expect(memory).toHaveValue('');
	await expect(form.getByText(/Bu sunucu için öneri: \d+ MB/)).toBeVisible();
	await memory.fill('512');
	await expect(form.getByText('Kapsayıcı yeniden oluşturulur')).toBeVisible();
	await form.getByRole('button', { name: 'Ayarları kaydet' }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(memory).toHaveValue('512');
	await page.reload();
	await expect(page.getByTestId('db-settings-form').getByLabel('Bellek sınırı')).toHaveValue('512');
});

ownTest(
	'renews the password as a job and shows the new one on the connection card',
	async ({ own }, t) => {
		const { page } = own;
		await page.goto(`/databases/${idOf(t)}`);
		const info = page.getByTestId('connection-info');
		await info.getByRole('button', { name: 'Göster' }).click();
		const before = (await info.getByTestId('conn-password').textContent())!.trim();
		await page.getByRole('tab', { name: 'Ayarlar' }).click();
		await page.getByRole('button', { name: 'Parolayı yenile…' }).click();
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('eski parola anında geçersiz olur');
		await confirm.getByRole('button', { name: 'Parolayı yenile', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('Parola yenileniyor');
		await expect(job).toContainText(`set password of role`);
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await page.getByRole('tab', { name: 'Genel bakış' }).click();
		await info.getByRole('button', { name: 'Göster' }).click();
		const after = (await info.getByTestId('conn-password').textContent())!.trim();
		expect(after).not.toBe(before);
		expect(after.length).toBeGreaterThan(20);
		expect(auditActions()).toContain('databases.password');
	}
);

// 1.36.0: the data moves to another version; the old data stays as a stopped database
ownTest(
	'moves the database to another version and keeps the old data stopped',
	async ({ own }, t) => {
		const { page } = own;
		await page.goto(`/databases/${idOf(t)}`);
		await page.getByRole('button', { name: 'Başka sürüme geçir…' }).click();
		const dialog = page.getByRole('alertdialog');
		await expect(dialog).toContainText('şu an 17 sürümünü');
		await expect(dialog).toContainText('Eski veri silinmez');
		// the same version is refused at the field
		await expect(dialog.getByRole('combobox', { name: 'Sürüm' })).toHaveText('17');
		await dialog.getByRole('button', { name: 'Sürümü değiştir' }).click();
		await expect(dialog.getByText('Veritabanı zaten bu sürümü çalıştırıyor.')).toBeVisible();
		await dialog.getByRole('combobox', { name: 'Sürüm' }).click();
		await page.getByRole('option', { name: '18', exact: true }).click();
		await dialog.getByRole('button', { name: 'Sürümü değiştir' }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText(':18');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		expect(auditActions()).toContain('databases.version');

		// the old data is a database of its own, stopped; deleting it leaves the moved one alone
		await page.goto('/databases');
		const old = page.getByTestId('database-row').filter({ hasText: `${idOf(t)} (eski 17)` });
		await expect(old).toHaveCount(1);
		await old.getByRole('link').first().click();
		await page.getByRole('tab', { name: 'Ayarlar' }).click();
		await page.getByRole('button', { name: 'Veritabanını sil…' }).click();
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Veritabanını sil', exact: true })
			.click();
		await expect(page).toHaveURL(/\/databases$/);
		await expect(old).toHaveCount(0);
		await expect(page.locator(`[data-testid="database-row"][data-id="${idOf(t)}"]`)).toHaveCount(1);
	}
);

// regression: it was said to have lost its data, with no way to try again
ownTest('tries the setup of a database again whose image did not come', async ({ own }, t) => {
	const { page } = own;
	const id = `${idOf(t)}-unmade`;
	withDb((db) => {
		db.prepare(`delete from database where id = ?`).run(id);
		db.prepare(
			`insert into database (id, name, engine, image, container_name, volume, password_enc, made, created_at, updated_at)
			 select ?, ?, engine, image, ?, ?, password_enc, 0, created_at, updated_at from database where id = ?`
		).run(id, id, `atc-db-${id}`, `atc-db-${id}-data`, idOf(t));
	});
	await page.goto(`/databases/${id}`);
	await expect(page.getByTestId('database-unmade')).toContainText('Kurulum tamamlanmadı');
	await expect(page.getByTestId('database-lost')).toHaveCount(0);
	await expectNoOverflow(page);
	await page.getByRole('button', { name: 'Kurulumu yeniden dene…' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Yeniden dene', exact: true }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(page.getByTestId('database-unmade')).toHaveCount(0);
	// deleted also when Docker would not have it
	await page.goto(`/databases/${id}?tab=settings`);
	await page.getByRole('button', { name: 'Veritabanını sil…' }).click();
	const confirm = page.getByRole('alertdialog');
	await confirm.getByLabel('Docker silemese de kaydı sil').click();
	await confirm.getByRole('button', { name: 'Veritabanını sil', exact: true }).click();
	await expect(page).toHaveURL(/\/databases$/);
});

ownTest('deletes the database with a confirm that names what disappears', async ({ own }, t) => {
	const { page } = own;
	await page.goto(`/databases/${idOf(t)}?tab=settings`);
	await page.getByRole('button', { name: 'Veritabanını sil…' }).click();
	const confirm = page.getByRole('alertdialog');
	await expect(confirm).toContainText(`atc-db-${idOf(t)}`);
	await expect(confirm).toContainText('tüm yedekleri');
	await confirm.getByRole('button', { name: 'Veritabanını sil', exact: true }).click();
	await expect(page).toHaveURL(/\/databases$/);
	await expect(page.getByText(`${idOf(t)} silindi`)).toBeVisible();
	await expect(page.locator(`[data-testid="database-row"][data-id="${idOf(t)}"]`)).toHaveCount(0);
	expect(auditActions()).toContain('databases.delete');
});
