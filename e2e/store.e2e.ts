import type { Locator, Page, TestInfo } from '@playwright/test';
import { auditActions, noHorizontalOverflow, withDb } from './auth';
import { expect, ownTest } from './fixtures';

// The app store on the fake engine (ATC_E2E_FAKE_STATS=1). Installs share the fake engine, so the
// flows run on the desktop project; the phone project checks the layout.
const isPhone = (t: TestInfo) => t.project.name === 'phone';
const row = (page: Page, testid: string, attr: string, value: string) =>
	page.locator(`[data-testid="${testid}"][data-${attr}="${value}"]`);

async function rowMenu(r: Locator, item: string): Promise<void> {
	await r.getByRole('button', { name: /için işlemler$/ }).click();
	await r.page().getByRole('menuitem', { name: item, exact: true }).click();
}

/** Writes into a code editor through its form field (see setCompose in docker.e2e.ts). */
async function setCode(dialog: Locator, name: string, text: string): Promise<void> {
	await dialog.locator('[data-testid=code-editor][data-ready=true]').first().waitFor();
	await dialog.locator(`textarea[name=${name}]`).evaluate((el, v) => {
		(el as HTMLTextAreaElement).value = v;
		el.dispatchEvent(new Event('input', { bubbles: true }));
	}, text);
}

function cleanUp(): void {
	withDb((db) => {
		db.prepare(`delete from store_install`).run();
		db.prepare(`delete from store_template`).run();
		db.prepare(`delete from stack where name like 'e2e-store%'`).run();
		db.prepare(`delete from site where domains like '%store.e2e.test%'`).run();
	});
}

ownTest('the store lists the built-in apps by category and search @phone', async ({ own }, t) => {
	const { page } = own;
	await page.goto('/store');
	await expect(page.locator('h1')).toHaveText('Uygulama mağazası');
	const items = page.getByTestId('store-item');
	for (const name of ['WordPress', 'Nextcloud', 'n8n', 'Grafana'])
		await expect(items.filter({ hasText: name }).first()).toBeVisible();
	await page.getByRole('radio', { name: 'İzleme', exact: true }).click();
	await expect(page).toHaveURL(/category=monitoring/);
	await expect(items.filter({ hasText: 'Grafana' })).toHaveCount(1);
	await expect(items.filter({ hasText: 'WordPress' })).toHaveCount(0);
	await page.getByLabel('Uygulama ara').fill('kuma');
	await expect(items).toHaveCount(1);
	const o = await noHorizontalOverflow(page);
	expect(o.scroll).toBeLessThanOrEqual(o.client);
	if (isPhone(t)) return;
	// an app that builds its links from its domain cannot be installed without one
	await page.goto('/store');
	await page.getByLabel('Uygulama ara').fill('ghost');
	// the category stands at the end of the name's line
	const card = items.filter({ hasText: 'Ghost' });
	const [title, badge] = [
		await card.getByRole('heading', { name: 'Ghost' }).boundingBox(),
		await card.getByText('Web sitesi', { exact: true }).first().boundingBox()
	];
	expect(Math.abs(title!.y - badge!.y)).toBeLessThan(title!.height);
	expect(badge!.x).toBeGreaterThan(title!.x + title!.width);
	await items.filter({ hasText: 'Ghost' }).getByRole('button', { name: 'Kur…' }).click();
	const dialog = page.getByRole('dialog');
	// the install dialog opens at the compact size
	await expect(dialog).toHaveAttribute('data-size', 'sm');
	const domain = dialog.getByRole('textbox', { name: 'Alan adı' });
	await expect(domain).toHaveAttribute('required', '');
	await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
	expect(await domain.evaluate((el) => (el as HTMLInputElement).validity.valueMissing)).toBe(true);
	await dialog.getByRole('button', { name: 'Vazgeç' }).click();
	// every tab opens
	for (const tab of ['Kurulu', 'Şablonlarım', 'Kataloglar']) {
		await page.getByRole('tab', { name: tab }).click();
		await expect(page.getByRole('tabpanel')).toBeVisible();
	}
});

ownTest(
	'installs an app with a generated password and a site, then removes it with its data',
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'shared fake engine state');
		const { page } = own;
		cleanUp();
		await page.goto('/store');
		await page
			.getByTestId('store-item')
			.filter({ hasText: 'Grafana' })
			.getByRole('button', { name: 'Kur…' })
			.click();
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByLabel('Yığın adı')).toHaveValue('grafana');
		await dialog.getByLabel('Yığın adı').fill('E2E');
		await dialog.getByLabel('Alan adı').fill('not a domain');
		await dialog.getByLabel('Yönetici parolası').fill("it's");
		await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
		await expect(
			dialog.getByText('Geçerli bir alan adı girin (ör. app.example.com)')
		).toBeVisible();
		await expect(dialog.getByText("Tek tırnak (') kullanılamaz")).toBeVisible();
		await dialog.getByLabel('Yığın adı').fill('e2e-store-grafana');
		await dialog.getByLabel('Alan adı').fill('grafana.store.e2e.test');
		// HTTPS is a choice beside the domain, off by default
		const https = dialog.getByRole('checkbox', { name: 'HTTPS' });
		await expect(https).not.toBeChecked();
		await https.check();
		await dialog.getByLabel('Yönetici parolası').fill('');
		await dialog.getByRole('button', { name: 'Kur', exact: true }).click();

		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('docker compose -p e2e-store-grafana up');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat' }).click();
		const result = page.getByTestId('store-result');
		await expect(result).toContainText('Grafana kuruldu');
		await expect(result).toContainText('Üretilen parolalar bir daha gösterilmez');
		await expect(result).toContainText('admin olarak giriş yapın');
		const secret = ((await result.locator('code').first().textContent()) ?? '').trim();
		expect(secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
		await expect(result.getByRole('link', { name: 'Siteyi aç' })).toHaveAttribute(
			'href',
			'https://grafana.store.e2e.test'
		);
		await result.getByRole('button', { name: 'Parolaları aldım, kapat' }).click();
		// the answers are kept encrypted, never in plain text or in the audit log
		const stored = withDb((db) => JSON.stringify(db.prepare(`select * from store_install`).all()));
		expect(stored).toContain('e2e-store-grafana');
		expect(stored).not.toContain(secret);
		expect(
			JSON.stringify(withDb((db) => db.prepare(`select * from audit_log`).all()))
		).not.toContain(secret);

		await page.getByRole('tab', { name: 'Kurulu' }).click();
		const installed = row(page, 'store-install-row', 'stack', 'e2e-store-grafana');
		await expect(installed).toContainText('Çalışıyor');
		await expect(installed).toContainText('grafana.store.e2e.test');
		expect(
			withDb((db) =>
				db.prepare(`select tls from site where domains like '%grafana.store.e2e.test%'`).get()
			)
		).toEqual({ tls: 'auto' });
		// the daily check found newer images: the row says so and offers the update
		withDb((db) =>
			db
				.prepare(`update store_install set image_update = 1 where stack = 'e2e-store-grafana'`)
				.run()
		);
		await page.reload();
		await expect(installed).toContainText('Yeni imaj var');
		await rowMenu(installed, 'Güncelle…');
		await expect(page.getByRole('dialog')).toContainText('Grafana güncellensin mi?');
		await page.getByRole('dialog').getByRole('button', { name: 'Vazgeç' }).click();
		await page.getByRole('tab', { name: 'Uygulamalar' }).click();
		await expect(
			page.getByTestId('store-item').filter({ hasText: 'Grafana' }).first()
		).toContainText('1 kurulu');

		await page.goto('/store?tab=installed');
		await rowMenu(installed, 'Kaldır…');
		const confirm = page.getByRole('alertdialog');
		await expect(confirm).toContainText('grafana.store.e2e.test sitesi kaldırılır');
		await confirm.getByRole('switch', { name: 'Verileri de sil' }).click();
		await expect(confirm).toContainText('kalıcı olarak gider');
		await confirm.getByRole('button', { name: 'Kaldır', exact: true }).click();
		await expect(job).toContainText('Removed e2e-store-grafana');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat' }).click();
		await expect(installed).toHaveCount(0);
		expect(
			withDb((db) =>
				db.prepare(`select count(*) n from site where domains like '%store.e2e.test%'`).get()
			)
		).toEqual({ n: 0 });
		expect(
			auditActions()
				.filter((a) => a.startsWith('store.'))
				.slice(-2)
		).toEqual(['store.install', 'store.remove']);
	}
);

ownTest(
	'writes an own template with a live preview, installs it and updates it to a new version',
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'shared fake engine state');
		const { page } = own;
		cleanUp();
		await page.goto('/store?tab=templates');
		await expect(page.getByText('Şablon yok')).toBeVisible();
		await page.getByTestId('store-template-add').click();
		const dialog = page.getByRole('dialog');
		const preview = dialog.getByTestId('store-preview');
		await expect(preview).toContainText('Yönetici parolası');
		await setCode(dialog, 'app', '{ "id": ');
		await expect(preview).toContainText('app.json okunamadı');
		const app = (version: string) =>
			JSON.stringify({
				id: 'e2e-tpl',
				name: 'E2E Şablon',
				description: 'Test',
				category: 'other',
				version,
				fields: [{ key: 'GREETING', label: 'Selam', type: 'text', default: 'merhaba' }]
			});
		await setCode(dialog, 'app', app('1.0.0'));
		await setCode(
			dialog,
			'compose',
			'services:\n  web:\n    image: nginx:1\n    environment:\n      GREETING: ${GREETING}\n'
		);
		await expect(preview).toContainText('Selam');
		await dialog.getByRole('button', { name: 'Şablonu kaydet' }).click();
		await expect(page.getByText('Şablon kaydedildi')).toBeVisible();
		await expect(row(page, 'store-template-row', 'id', 'e2e-tpl')).toContainText('1.0.0');

		await page.goto('/store?tab=catalog&category=other');
		const tile = page.getByTestId('store-item').filter({ hasText: 'E2E Şablon' });
		await expect(tile).toContainText('Şablonum');
		await tile.getByRole('button', { name: 'Kur…' }).click();
		await expect(dialog.getByLabel('Alan adı')).toHaveCount(0);
		await dialog.getByLabel('Yığın adı').fill('e2e-store-tpl');
		await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat' }).click();
		await page.getByTestId('store-result').getByRole('button', { name: 'Kapat' }).click();

		// a new version of the template is offered to what was installed from it
		await page.goto('/store?tab=templates');
		await rowMenu(row(page, 'store-template-row', 'id', 'e2e-tpl'), 'Düzenle…');
		await setCode(dialog, 'app', app('1.1.0'));
		await dialog.getByRole('button', { name: 'Şablonu kaydet' }).click();
		await expect(row(page, 'store-template-row', 'id', 'e2e-tpl')).toContainText('1.1.0');
		await page.goto('/store?tab=installed');
		const installed = row(page, 'store-install-row', 'stack', 'e2e-store-tpl');
		await expect(installed).toContainText('Güncelleme: 1.1.0');
		await rowMenu(installed, 'Güncelle…');
		const update = page.getByRole('dialog');
		await expect(update).toContainText('Cevaplar ve veriler korunur');
		const backup = update.getByRole('switch', { name: 'Önce yedek al (bütün depolara)' });
		if (await backup.isVisible()) await backup.click();
		await update.getByRole('button', { name: 'Güncelle', exact: true }).click();
		await expect(job).toContainText('E2E Şablon 1.0.0 → 1.1.0');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat' }).click();
		await expect(installed).not.toContainText('Güncelleme');
		await expect(installed).toContainText('1.1.0');

		// removing the template leaves the app, which then gets no updates
		await page.goto('/store?tab=templates');
		await rowMenu(row(page, 'store-template-row', 'id', 'e2e-tpl'), 'Sil…');
		await page.getByRole('alertdialog').getByRole('button', { name: 'Sil', exact: true }).click();
		await expect(page.getByText('e2e-tpl şablonu silindi')).toBeVisible();
		await page.goto('/store?tab=installed');
		await expect(installed).toContainText('Şablon kaynağında yok');
		await rowMenu(installed, 'Kaldır…');
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Kaldır', exact: true })
			.click();
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat' }).click();
		await expect(installed).toHaveCount(0);
	}
);

ownTest('a catalog address must be HTTPS and public', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'desktop only');
	const { page } = own;
	await page.goto('/store?tab=catalogs');
	await expect(page.getByText('Katalog yok')).toBeVisible();
	await page.getByTestId('store-catalog-add').click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Adres').fill('http://example.com/catalog.json');
	await dialog.getByRole('button', { name: 'Kataloğu ekle' }).click();
	await expect(dialog.getByText('https:// ile başlayan bir adres girin').first()).toBeVisible();
	await dialog.getByLabel('Adres').fill('https://127.0.0.1/catalog.json');
	await dialog.getByRole('button', { name: 'Kataloğu ekle' }).click();
	await expect(dialog.getByText(/Katalog alınamadı/).first()).toBeVisible();
	await dialog.getByLabel('SHA-256 özeti').fill('xyz');
	await dialog.getByRole('button', { name: 'Kataloğu ekle' }).click();
	await expect(
		dialog.getByText('64 onaltılık karakter girin ya da boş bırakın').first()
	).toBeVisible();
});
