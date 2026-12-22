import type { Page } from '@playwright/test';
import { noHorizontalOverflow, auditActions } from './auth';
import { expect, ownTest, whenStill } from './fixtures';

// The web server's AGENT_SOCKET is served by e2e/fake-agent.ts, whose fs.* ops run over the
// in-memory tree of e2e/fake-fs.ts. Both Playwright projects share that tree, so every test works
// inside its own playground `/srv/e2e-<project>` and creates what it mutates under unique names.

const base = (project: string) => `/srv/e2e-${project}`;
const dirUrl = (path: string) => `/files?path=${encodeURIComponent(path)}`;
/** The window in front: a form or the editor over the file manager, which is a window itself. */
const inner = (page: Page) => page.getByRole('dialog').last();
const fileRow = (page: Page, name: string) =>
	page.locator(`[data-testid="file-row"][data-name="${name}"]`);

async function put(page: Page, path: string, body: string | Buffer, overwrite = true) {
	const res = await page.request.put(
		`/api/files/upload?path=${encodeURIComponent(path)}${overwrite ? '&overwrite=1' : ''}`,
		{ data: Buffer.from(body), headers: { 'content-type': 'application/octet-stream' } }
	);
	expect(res.status()).toBe(200);
}

async function menu(page: Page, name: string, item: string): Promise<void> {
	await fileRow(page, name)
		.getByRole('button', { name: `${name} için işlemler` })
		.click();
	await page.getByRole('menuitem', { name: item, exact: true }).click();
}

async function expectNoOverflow(page: Page): Promise<void> {
	const o = await noHorizontalOverflow(page);
	expect(o.scroll, 'no horizontal scroll').toBeLessThanOrEqual(o.client);
}

// regression: every upload over 512 KB was refused with 413 (the web server's own default), and the
// tests only sent small files
ownTest('takes a file of several megabytes and gives it back whole', async ({ own }, t) => {
	const { page } = own;
	await page.goto('/files');
	// a folder of its own: another test counts what is in the playground
	const path = `/srv/large-${t.project.name}.bin`;
	const body = Buffer.alloc(3 * 1024 * 1024 + 7, 'atc');
	await put(page, path, body);
	const back = await page.request.get(`/api/files/download?path=${encodeURIComponent(path)}`);
	expect(back.status()).toBe(200);
	expect((await back.body()).equals(body)).toBe(true);
	const form = await page.request.post('/theme', { data: Buffer.alloc(2 * 1024 * 1024) });
	expect(form.status()).toBe(413);
});

ownTest('the file manager open right after sign-in without a second code', async ({ own }) => {
	await own.page.goto('/files');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
	await expect(own.page.getByTestId('files-window')).toBeVisible();
});

ownTest(
	'browses folders with breadcrumb, hidden toggle and sorting',
	{ tag: '@phone' },
	async ({ own }, testInfo) => {
		const { page } = own;
		const root = base(testInfo.project.name);
		await page.goto(dirUrl(root));
		const files = page.getByTestId('files-window');
		await expect(files.getByRole('heading', { name: 'Dosyalar', exact: true })).toBeVisible();
		// the address is the page below: a reload does not open the window again
		await expect(page).toHaveURL(/\/$/);
		await expect(page.getByTestId('file-row').first()).toHaveAttribute('data-type', 'dir');
		await expect(fileRow(page, 'docs')).toBeVisible();
		await expect(fileRow(page, '.secret')).toBeVisible();
		await expect(fileRow(page, 'alpha.txt')).toContainText('1 B');
		await expectNoOverflow(page);

		// hidden files switch off, and the list does not collapse while the next one is fetched
		await page.route('**/api/files/view?*', async (route) => {
			await new Promise((r) => setTimeout(r, 400));
			await route.continue();
		});
		await page.getByRole('switch', { name: 'Gizli dosyaları göster' }).click();
		await expect(fileRow(page, 'alpha.txt')).toBeVisible();
		await expect(fileRow(page, '.secret')).toHaveCount(0);
		await expect(fileRow(page, 'alpha.txt')).toBeVisible();

		await page.unrouteAll({ behavior: 'wait' });

		// size sorting, descending: directories stay first, then the bigger file
		await page.goto(`${dirUrl(root)}&hidden=0&sort=size&order=desc`);
		await expect(page.getByRole('columnheader', { name: /Boyut/ })).toHaveAttribute(
			'aria-sort',
			'descending'
		);
		await expect(page.getByTestId('file-row')).toHaveText([/docs/, /zeta\.txt/, /alpha\.txt/]);

		// breadcrumb and folder links navigate
		await page
			.getByRole('navigation', { name: 'breadcrumb' })
			.getByRole('link', { name: 'srv' })
			.click();
		await page.getByRole('link', { name: `e2e-${testInfo.project.name}` }).click();
		await page.getByRole('link', { name: 'docs' }).click();
		await expect(page.getByText('Bu klasör boş')).toBeVisible();
		await expectNoOverflow(page);
	}
);

ownTest('a missing folder shows an error and keeps the breadcrumb', async ({ own }) => {
	const { page } = own;
	await page.goto(dirUrl('/srv/does-not-exist'));
	await expect(page.getByText('Klasör açılamadı')).toBeVisible();
	await expect(page.getByRole('link', { name: 'srv' })).toBeVisible();
});

ownTest('creates a folder', async ({ own }, testInfo) => {
	const { page } = own;
	const root = base(testInfo.project.name);
	await page.goto(dirUrl(root));
	await page.getByRole('button', { name: 'Yeni klasör…' }).click();
	const dialog = inner(page);
	await dialog.getByLabel('Ad', { exact: true }).fill('yeni-klasor');
	await dialog.getByRole('button', { name: 'Klasör oluştur' }).click();
	await expect(fileRow(page, 'yeni-klasor')).toHaveAttribute('data-type', 'dir');
	await expect(page.getByText('Klasör oluşturuldu: yeni-klasor')).toBeVisible();
});

ownTest(
	'creates a file, edits it and handles a concurrent change',
	{ tag: '@phone' },
	async ({ own }, testInfo) => {
		const { page } = own;
		const root = base(testInfo.project.name);
		const path = `${root}/notlar.txt`;
		await page.goto(dirUrl(root));
		await page.getByRole('button', { name: 'Yeni dosya…' }).click();
		await inner(page).getByLabel('Ad', { exact: true }).fill('notlar.txt');
		await inner(page).getByRole('button', { name: 'Dosya oluştur' }).click();

		// the new file opens in the editor, over the folder it was made in
		const window = page.getByTestId('file-editor');
		await expect(window.getByRole('heading', { name: 'notlar.txt' })).toBeVisible();
		const editor = page.getByTestId('editor');
		await expect(editor).toHaveValue('');
		await expect(page.getByRole('button', { name: 'Kaydet', exact: true })).toBeDisabled();
		await editor.fill('birinci\nikinci\nüçüncü');
		await expect(page.getByText('3 satır')).toBeVisible();
		await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
		await expect(page.getByText('notlar.txt kaydedildi')).toBeVisible();
		await expectNoOverflow(page);

		// someone else changes the file; saving now reports it instead of overwriting silently
		await put(page, path, 'başkası yazdı');
		await editor.fill('benim sürümüm');
		await page.getByRole('button', { name: 'Kaydet', exact: true }).click();
		await expect(page.getByRole('alert')).toContainText('Dosya diskte değişti');
		await page.getByRole('button', { name: 'Yine de kaydet…' }).click();
		await expect(page.getByRole('alertdialog')).toContainText(
			'Diskteki sürümün üzerine yazılsın mı?'
		);
		await page.getByRole('button', { name: 'Yine de kaydet', exact: true }).click();
		await expect(page.getByText('notlar.txt kaydedildi').last()).toBeVisible();
		await expect(page.getByTestId('save-conflict')).toHaveCount(0);

		// closing with unsaved text asks first
		await editor.fill('yarım kalan');
		await page.keyboard.press('Escape');
		const ask = page.getByRole('alertdialog');
		await expect(ask).toContainText('notlar.txt kaydedilmedi');
		await ask.getByRole('button', { name: 'Vazgeç' }).click();
		await expect(editor).toHaveValue('yarım kalan');
		await page.keyboard.press('Escape');
		await ask.getByRole('button', { name: 'Kaydetmeden kapat' }).click();
		await expect(window).toBeHidden();
		await fileRow(page, 'notlar.txt')
			.getByRole('button', { name: 'Dosya notlar.txt', exact: true })
			.click();
		await expect(editor).toHaveValue('benim sürümüm');
		await page.keyboard.press('Escape');
		await expect(window).toBeHidden();
		await expect(fileRow(page, 'notlar.txt')).toBeVisible();
	}
);

ownTest(
	'binary, image and large files open without the text editor',
	{ tag: '@phone' },
	async ({ own }, testInfo) => {
		const { page } = own;
		const root = base(testInfo.project.name);
		await put(page, `${root}/blob.bin`, Buffer.from([0, 1, 2, 3, 0]));
		await put(page, `${root}/resim.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
		await put(page, `${root}/buyuk.txt`, 'x'.repeat(300 * 1024));
		await page.goto(dirUrl(root));
		const open = (name: string) =>
			fileRow(page, name)
				.getByRole('button', { name: `Dosya ${name}`, exact: true })
				.click();
		const leave = async () => {
			await page.keyboard.press('Escape');
			await expect(page.getByTestId('file-editor')).toBeHidden();
		};
		await open('blob.bin');
		await expect(page.getByText('İkili dosya')).toBeVisible();
		await expect(page.getByTestId('editor')).toHaveCount(0);
		await leave();
		await open('buyuk.txt');
		await expect(page.getByText('Dosya çok büyük')).toBeVisible();
		await leave();
		await open('resim.png');
		await expect(page.getByRole('img', { name: 'resim.png önizlemesi' })).toBeVisible();
		await expectNoOverflow(page);
	}
);

ownTest('renames an item', async ({ own }, testInfo) => {
	const { page } = own;
	const root = base(testInfo.project.name);
	await put(page, `${root}/eski-ad.txt`, 'x');
	await page.goto(dirUrl(root));
	await menu(page, 'eski-ad.txt', 'Yeniden adlandır…');
	const dialog = inner(page);
	await expect(dialog.getByLabel('Ad', { exact: true })).toHaveValue('eski-ad.txt');
	await dialog.getByLabel('Ad', { exact: true }).fill('yeni-ad.txt');
	await dialog.getByRole('button', { name: 'Yeniden adlandır', exact: true }).click();
	await expect(fileRow(page, 'yeni-ad.txt')).toBeVisible();
	await expect(fileRow(page, 'eski-ad.txt')).toHaveCount(0);

	// a name that is taken is refused inline and the dialog stays open
	await put(page, `${root}/dolu.txt`, 'x');
	await page.goto(dirUrl(root));
	await menu(page, 'yeni-ad.txt', 'Yeniden adlandır…');
	await dialog.getByLabel('Ad', { exact: true }).fill('dolu.txt');
	await dialog.getByRole('button', { name: 'Yeniden adlandır', exact: true }).click();
	await expect(dialog.getByRole('alert')).toContainText('already exists');
	await expect(dialog).toBeVisible();
});

/** The destination picker: the disk first, then folder by folder; files are not listed. */
async function pickFolder(page: Page, path: string): Promise<void> {
	await page.getByRole('textbox', { name: 'Hedef klasör' }).click();
	const picker = page.getByRole('dialog', { name: 'Hedef klasör seç' });
	await expect(picker.getByRole('button', { name: /^usb 56 GB boş/ })).toBeVisible();
	await picker.getByRole('button', { name: /^Bu sunucu/ }).click();
	for (const part of path.split('/').filter(Boolean))
		await picker.getByRole('button', { name: part, exact: true }).click();
	await expect(picker.locator('[data-type="file"]')).toHaveCount(0);
	// regression: the long path in the button pushed it out of the dialog
	const choose = picker.getByRole('button', { name: 'Bu klasörü seç' });
	const [inner, outer] = [await choose.boundingBox(), await picker.boundingBox()];
	expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width - 16);
	await choose.click();
	await expect(picker).toHaveCount(0);
}

ownTest('copies and moves an item', async ({ own }, testInfo) => {
	const { page } = own;
	const root = base(testInfo.project.name);
	await put(page, `${root}/kopya-kaynak.txt`, 'icerik');
	await page.goto(dirUrl(root));
	await menu(page, 'kopya-kaynak.txt', 'Kopyala…');
	const dialog = inner(page);
	// the folder is chosen, never typed; a copy beside its source gets another name
	const dest = dialog.getByRole('textbox', { name: 'Hedef klasör' });
	await expect(dest).toHaveValue(root);
	await expect(dest).toHaveAttribute('readonly', '');
	await expect(dialog.getByLabel('Yeni ad')).toHaveValue('kopya-kaynak.txt-copy');
	await dialog.getByLabel('Yeni ad').fill('kopya-hedef.txt');
	await dialog.getByRole('button', { name: 'Kopyala', exact: true }).click();
	await expect(fileRow(page, 'kopya-hedef.txt')).toBeVisible();

	await menu(page, 'kopya-hedef.txt', 'Taşı…');
	const move = dialog.getByRole('button', { name: 'Taşı', exact: true });
	await expect(move).toBeDisabled();
	await pickFolder(page, `${root}/docs`);
	await expect(dest).toHaveValue(`${root}/docs`);
	await dialog.getByRole('button', { name: 'Taşı', exact: true }).click();
	await expect(fileRow(page, 'kopya-hedef.txt')).toHaveCount(0);
	await page.goto(dirUrl(`${root}/docs`));
	await expect(fileRow(page, 'kopya-hedef.txt')).toBeVisible();
});

ownTest(
	'deleting asks for a confirmation that names what disappears',
	async ({ own }, testInfo) => {
		const { page } = own;
		const root = base(testInfo.project.name);
		await put(page, `${root}/silinecek.txt`, 'x');
		await page.goto(dirUrl(root));
		await page.getByRole('button', { name: 'Yeni klasör…' }).click();
		await inner(page).getByLabel('Ad', { exact: true }).fill('silinecek-klasor');
		await inner(page).getByRole('button', { name: 'Klasör oluştur' }).click();
		await expect(fileRow(page, 'silinecek-klasor')).toBeVisible();

		await menu(page, 'silinecek.txt', 'Sil…');
		const dialog = page.getByRole('alertdialog');
		await expect(dialog).toContainText('silinecek.txt silinsin mi?');
		await expect(dialog).toContainText(/Dosya \(\d+ .*\) kalıcı olarak silinir/);
		await dialog.getByRole('button', { name: 'Vazgeç' }).click();
		await expect(fileRow(page, 'silinecek.txt')).toBeVisible();

		await menu(page, 'silinecek.txt', 'Sil…');
		await dialog.getByRole('button', { name: 'Sil', exact: true }).click();
		await expect(fileRow(page, 'silinecek.txt')).toHaveCount(0);
		await expect(page.getByText('silinecek.txt silindi')).toBeVisible();

		await menu(page, 'silinecek-klasor', 'Sil…');
		await expect(dialog).toContainText('içindeki her şey kalıcı olarak silinir');
		await dialog.getByRole('button', { name: 'Sil', exact: true }).click();
		await expect(fileRow(page, 'silinecek-klasor')).toHaveCount(0);
	}
);

ownTest(
	'uploads files with progress and asks before overwriting',
	{ tag: '@phone' },
	async ({ own }, testInfo) => {
		const { page } = own;
		const root = base(testInfo.project.name);
		await page.goto(dirUrl(root));
		await page.getByRole('button', { name: 'Yükle…' }).click();
		const dialog = inner(page);
		await expect(dialog).toContainText(`Dosyalar ${root} içine yüklenir.`);
		await expectNoOverflow(page);
		const input = dialog.locator('#files-upload-input');
		await input.setInputFiles({
			name: 'yuklenen.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('ilk sürüm')
		});
		const item = dialog.getByTestId('upload-item').filter({ hasText: 'yuklenen.txt' });
		await expect(item).toContainText('Yüklendi');
		await expect(item.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
		await expect(fileRow(page, 'yuklenen.txt')).toContainText(
			`${Buffer.byteLength('ilk sürüm')} B`
		);

		// the same name again: the server answers 409, the user decides
		await input.setInputFiles({
			name: 'yuklenen.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('ikinci sürüm!')
		});
		const alert = page.getByRole('alertdialog');
		await expect(alert).toContainText('yuklenen.txt üzerine yazılsın mı?');
		await alert.getByRole('button', { name: 'Atla' }).click();
		await expect(dialog.getByTestId('upload-item').last()).toContainText('Atlandı');
		await input.setInputFiles({
			name: 'yuklenen.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('ikinci sürüm!')
		});
		await alert.getByRole('button', { name: 'Üzerine yaz' }).click();
		await expect(dialog.getByTestId('upload-item').last()).toContainText('Yüklendi');
		await expect(fileRow(page, 'yuklenen.txt')).toContainText(
			`${Buffer.byteLength('ikinci sürüm!')} B`
		);
	}
);

ownTest('downloads a file as an attachment', async ({ own }, testInfo) => {
	const { page } = own;
	const root = base(testInfo.project.name);
	await put(page, `${root}/indir.txt`, 'indirilen icerik');
	await page.goto(dirUrl(root));
	const link = fileRow(page, 'indir.txt').getByRole('link', { name: 'indir.txt dosyasını indir' });
	const href = await link.getAttribute('href');
	expect(href).toBe(`/api/files/download?path=${encodeURIComponent(`${root}/indir.txt`)}`);
	const res = await page.request.get(href!);
	expect(res.status()).toBe(200);
	expect(res.headers()['content-disposition']).toContain('attachment; filename="indir.txt"');
	expect(res.headers()['content-type']).toBe('application/octet-stream');
	expect(res.headers()['content-length']).toBe('16');
	expect(await res.text()).toBe('indirilen icerik');
	expect(auditActions()).toContain('files.download');
	// regression (audit): `inline` showed a page of the server on the panel's own address
	const html = await page.request.get(`${href!}&inline=1`);
	expect(html.headers()['content-disposition']).toContain('attachment');
	expect(html.headers()['content-security-policy']).toMatch(/^sandbox; default-src 'none'/);
	// folders offer no download
	await expect(fileRow(page, 'docs').getByRole('link', { name: /dosyasını indir/ })).toHaveCount(0);
});

ownTest('changes permissions and owner', { tag: '@phone' }, async ({ own }, testInfo) => {
	const { page } = own;
	const root = base(testInfo.project.name);
	await put(page, `${root}/izin.txt`, 'x');
	await page.goto(dirUrl(root));
	await menu(page, 'izin.txt', 'İzinler…');
	const dialog = inner(page);
	await expect(dialog.getByLabel('İzin kipi')).toHaveValue('644');
	await dialog.getByLabel('İzin kipi').fill('999');
	await dialog.getByRole('button', { name: 'İzinleri uygula' }).click();
	await expect(dialog.getByText('Bu değer geçersiz.')).toBeVisible();
	await dialog.getByLabel('İzin kipi').fill('600');
	await dialog.getByLabel('Sahip', { exact: true }).fill('www-data');
	await dialog.getByRole('button', { name: 'İzinleri uygula' }).click();
	await expect(page.getByText('izin.txt için izinler uygulandı')).toBeVisible();
	await menu(page, 'izin.txt', 'İzinler…');
	await expect(dialog.getByLabel('İzin kipi')).toHaveValue('600');
	await expect(dialog.getByLabel('Sahip', { exact: true })).toHaveValue('www-data');
	if (testInfo.project.name === 'desktop') {
		await dialog.getByRole('button', { name: 'Vazgeç' }).click();
		await expect(fileRow(page, 'izin.txt')).toContainText('rw-------');
		await expect(fileRow(page, 'izin.txt')).toContainText('www-data:root');
	}
});

ownTest(
	'extracts an archive as a job and shows its log',
	{ tag: '@phone' },
	async ({ own }, testInfo) => {
		const { page } = own;
		const root = base(testInfo.project.name);
		await put(page, `${root}/site.zip`, 'zip-bytes');
		await put(page, `${root}/duz.txt`, 'x');
		await page.goto(dirUrl(root));
		// only archives offer the action
		await fileRow(page, 'duz.txt').getByRole('button', { name: 'duz.txt için işlemler' }).click();
		await expect(page.getByRole('menuitem', { name: 'Çıkart…' })).toHaveCount(0);
		await page.keyboard.press('Escape');

		await menu(page, 'site.zip', 'Çıkart…');
		const dialog = inner(page);
		await expect(dialog.getByLabel('Hedef klasör')).toHaveValue(`${root}/site`);
		await dialog.getByRole('button', { name: 'Çıkart', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('Arşiv çıkartılıyor');
		await expect(job.getByTestId('log-view')).toContainText('fake: extracted 1 entry');
		await expect(job).toContainText('Tamamlandı');
		await expectNoOverflow(page);
		await job.getByRole('button', { name: 'Kapat', exact: true }).first().click();
		await page.goto(dirUrl(`${root}/site`));
		await expect(fileRow(page, 'extracted.txt')).toBeVisible();
	}
);

ownTest('compresses the ticked items as a job', async ({ own }, testInfo) => {
	const { page } = own;
	const root = base(testInfo.project.name);
	await put(page, `${root}/paketlenecek.txt`, 'x');
	await page.goto(dirUrl(root));

	// nothing ticked yet: no compress button; ticking one shows it with the count
	await expect(page.getByTestId('compress-selected')).toHaveCount(0);
	await page.getByRole('checkbox', { name: 'paketlenecek.txt öğesini seç' }).click();
	await expect(page.getByTestId('compress-selected')).toHaveText('1 öğeyi sıkıştır…');
	await page.getByTestId('compress-selected').click();
	const dialog = inner(page);
	await expect(dialog.getByLabel('Arşiv adı')).toHaveValue('paketlenecek');
	await dialog.getByRole('radio', { name: 'tar.gz' }).click();
	await dialog.getByRole('button', { name: 'Sıkıştır', exact: true }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job.getByTestId('log-view')).toContainText(
		`fake: wrote ${root}/paketlenecek.tar.gz`
	);
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).first().click();
	await expect(fileRow(page, 'paketlenecek.tar.gz')).toBeVisible();
});

ownTest(
	'searches by name under the current folder',
	{ tag: '@phone' },
	async ({ own }, testInfo) => {
		const { page } = own;
		const root = base(testInfo.project.name);
		await put(page, `${root}/docs/ozel-arama-hedefi.txt`, 'x');
		await page.goto(dirUrl(root));
		// regression: the panel's search and the folder's had one name, so neither could be told apart
		// (on a phone the panel's sits in the closed menu)
		await expect(page.getByRole('button', { name: 'Ara…', exact: true })).toHaveCount(
			testInfo.project.name === 'phone' ? 0 : 1
		);
		await page.getByRole('button', { name: 'Klasörde ara…' }).click();
		const dialog = inner(page);
		await dialog.getByLabel('Aranacak ad').fill('ozel-arama');
		await dialog.getByRole('button', { name: 'Ara', exact: true }).click();
		await expect(dialog.getByTestId('search-results')).toContainText('1 sonuç');
		await expectNoOverflow(page);
		await dialog.getByRole('button', { name: `${root}/docs/ozel-arama-hedefi.txt` }).click();
		const editor = page.getByTestId('file-editor');
		await expect(editor.getByRole('heading', { name: 'ozel-arama-hedefi.txt' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(editor).toBeHidden();
		await page.getByRole('button', { name: 'Klasörde ara…' }).click();
		await inner(page).getByLabel('Aranacak ad').fill('yok-boyle-bir-sey');
		await inner(page).getByRole('button', { name: 'Ara', exact: true }).click();
		await expect(inner(page)).toContainText('Eşleşen öğe yok.');
	}
);

ownTest('the layout holds at the project width', { tag: '@phone' }, async ({ own }, testInfo) => {
	const { page } = own;
	const root = base(testInfo.project.name);
	await page.goto(dirUrl(root));
	await expect(page.locator('h1')).toHaveCount(1);
	await expectNoOverflow(page);
	if (testInfo.project.name === 'phone') {
		// owner and mode columns are for wide screens only; the toolbar stays within two lines
		await expect(page.getByRole('columnheader', { name: 'Sahip' })).toBeHidden();
		await expect(page.getByRole('columnheader', { name: 'İzinler' })).toBeHidden();
		const toolbar = await page.getByRole('button', { name: 'Yükle…' }).boundingBox();
		const more = await page.getByRole('button', { name: 'Klasörde ara…' }).boundingBox();
		expect(more!.y + more!.height - toolbar!.y).toBeLessThan(2 * 44 + 16);
		const heights = await page
			.getByRole('button', { name: /için işlemler$/ })
			.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
		expect(Math.min(...heights)).toBeGreaterThanOrEqual(36);
	} else {
		await expect(page.getByRole('columnheader', { name: 'Sahip' })).toBeVisible();
		await expect(page.getByRole('columnheader', { name: 'İzinler' })).toBeVisible();
	}
});

// regression: a long folder was cut off at the bottom of the window and could not be scrolled
ownTest(
	'a long folder scrolls inside the list; the window keeps its height',
	{ tag: '@phone' },
	async ({ own }, testInfo) => {
		const { page } = own;
		const root = base(testInfo.project.name);
		for (let i = 0; i < 40; i++)
			await put(page, `${root}/uzun-${String(i).padStart(2, '0')}.txt`, 'x');
		const files = page.getByTestId('files-window');
		const list = files.getByTestId('files-list').locator('[data-slot="card-content"]');
		// a short folder first
		await page.goto(dirUrl('/'));
		await expect(files.getByTestId('file-row').first()).toBeVisible();
		await whenStill(files);
		const height = (await files.boundingBox())!.height;
		await page.goto(dirUrl(root));
		await expect(fileRow(page, 'uzun-39.txt')).toBeAttached();
		await whenStill(files);
		expect((await files.boundingBox())!.height).toBe(height);
		expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
		await expect(fileRow(page, 'uzun-39.txt')).not.toBeInViewport();
		if (testInfo.project.name === 'desktop') {
			const box = (await list.boundingBox())!;
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
			await page.mouse.wheel(0, 20_000);
		} else await list.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
		await expect(fileRow(page, 'uzun-39.txt')).toBeInViewport();
	}
);
