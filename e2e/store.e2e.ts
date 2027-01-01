import { createCipheriv, randomBytes } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { auditActions, noHorizontalOverflow, withDb } from './auth';
import { fillTwice, expect, ownTest, rowMenu, isPhone } from './fixtures';

// The app store on the fake engine (ATC_E2E_FAKE_STATS=1). Installs share the fake engine, so the
// flows run on the desktop project; the phone project checks the layout.
const row = (page: Page, testid: string, attr: string, value: string) =>
	page.locator(`[data-testid="${testid}"][data-${attr}="${value}"]`);

/** Writes into a code editor through its form field (see setCompose in docker.e2e.ts). */
async function setCode(dialog: Locator, name: string, text: string): Promise<void> {
	await dialog.locator('[data-testid=code-editor][data-ready=true]').first().waitFor();
	await dialog.locator(`textarea[name=${name}]`).evaluate((el, v) => {
		(el as HTMLTextAreaElement).value = v;
		el.dispatchEvent(new Event('input', { bubbles: true }));
	}, text);
}

/** As the panel of the tests encrypts (`src/lib/server/crypto.ts`, the key of playwright.config.ts). */
function sealed(text: string): string {
	const iv = randomBytes(12);
	const c = createCipheriv('aes-256-gcm', Buffer.alloc(32, 42), iv);
	const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
	return ['v1', ...[iv, c.getAuthTag(), body].map((b) => b.toString('base64'))].join(':');
}

function cleanUp(): void {
	withDb((db) => {
		db.prepare(`delete from store_install`).run();
		db.prepare(`delete from store_kept`).run();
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
	// they are more than one page holds; the last by name are a page away
	await expect(items.filter({ hasText: 'Ghost' })).toBeVisible();
	await page.goto('/store?tab=catalog&page=2');
	await expect(items.filter({ hasText: 'Nextcloud' })).toBeVisible();
	await page.goto('/store?tab=catalog&page=3');
	await expect(items.filter({ hasText: 'WordPress' })).toBeVisible();
	await page.goto('/store');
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
	for (const tab of ['Kurulu', 'Şablonlarım']) {
		await page.getByRole('tab', { name: tab }).click();
		await expect(page.getByRole('tabpanel')).toBeVisible();
	}
	// catalogs gave way to templates imported from a source
	await expect(page.getByRole('tab', { name: 'Kataloglar' })).toHaveCount(0);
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
		await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
		await expect(
			dialog.getByText('Geçerli bir alan adı girin (ör. app.example.com)')
		).toBeVisible();
		await dialog.getByLabel('Yığın adı').fill('e2e-store-grafana');
		await dialog.getByLabel('Alan adı').fill('grafana.store.e2e.test');
		// HTTPS is a choice beside the domain, off by default
		const https = dialog.getByRole('checkbox', { name: 'HTTPS' });
		await expect(https).not.toBeChecked();
		await https.check();
		await fillTwice(dialog, 'Yönetici parolası', '');
		// regression: a domain of another site gave "Site açılamadı"; it is named before anything is made
		const now = new Date().toISOString();
		withDb((d) =>
			d
				.prepare(
					`INSERT INTO site (id, name, domains, kind, tls, created_at, updated_at)
					 VALUES ('e2e-store-taken', 'Taken', '["taken.store.e2e.test"]', 'proxy', 'none', ?, ?)`
				)
				.run(now, now)
		);
		try {
			await dialog.getByLabel('Alan adı').fill('taken.store.e2e.test');
			await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
			await expect(
				dialog
					.getByText(
						'Bu alan adı başka bir sitede ya da panelde kullanılıyor: taken.store.e2e.test'
					)
					.first()
			).toBeVisible();
			expect(
				withDb((d) =>
					d.prepare("SELECT count(*) AS n FROM stack WHERE name = 'e2e-store-grafana'").get()
				)
			).toEqual({ n: 0 });
		} finally {
			withDb((d) => d.prepare("DELETE FROM site WHERE id = 'e2e-store-taken'").run());
		}
		await dialog.getByLabel('Alan adı').fill('grafana.store.e2e.test');
		await dialog.getByRole('button', { name: 'Kur', exact: true }).click();

		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('docker compose -p e2e-store-grafana up');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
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
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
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

// regression: an app removed with its data kept came back with new passwords its data did
// not know, and an update replaced a file edited by hand without a word
ownTest(
	'an app removed with its data kept comes back with its passwords, and an edited file is shown before an update',
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'shared fake engine state');
		const { page } = own;
		cleanUp();
		const dialog = page.getByRole('dialog');
		const job = page.getByTestId('job-dialog');
		const result = page.getByTestId('store-result');
		const install = async () => {
			await page.goto('/store');
			await page
				.getByTestId('store-item')
				.filter({ hasText: 'Grafana' })
				.getByRole('button', { name: 'Kur…' })
				.click();
			await dialog.getByLabel('Yığın adı').fill('e2e-store-kept');
			await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
			await expect(job).toContainText('Tamamlandı');
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();
			await expect(result).toContainText('Grafana kuruldu');
		};
		const answers = () =>
			withDb(
				(db) =>
					db
						.prepare(`select values_enc v from store_install where stack = 'e2e-store-kept'`)
						.get() as {
						v: string;
					}
			).v;
		const installed = row(page, 'store-install-row', 'stack', 'e2e-store-kept');
		const remove = async (data: boolean) => {
			await page.goto('/store?tab=installed');
			await rowMenu(installed, 'Kaldır…');
			const confirm = page.getByRole('alertdialog');
			await expect(confirm).toContainText('parolaları panelde saklanır');
			if (data) await confirm.getByRole('switch', { name: 'Verileri de sil' }).click();
			await confirm.getByRole('button', { name: 'Kaldır', exact: true }).click();
			await expect(job).toContainText('Tamamlandı');
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();
			await expect(installed).toHaveCount(0);
		};

		await install();
		await expect(result.getByTestId('store-result-kept')).toHaveCount(0);
		await expect(result).toContainText('Üretilen parolalar bir daha gösterilmez');
		await result.getByRole('button', { name: 'Parolaları aldım, kapat' }).click();
		const first = answers();
		await remove(false);
		expect(withDb((db) => db.prepare(`select stack, values_enc v from store_kept`).all())).toEqual([
			{ stack: 'e2e-store-kept', v: first }
		]);

		// the same template under the same name: the passwords of the data that stayed
		await install();
		await expect(result.getByTestId('store-result-kept')).toContainText(
			'o verinin parolalarıyla kuruldu'
		);
		await expect(result).not.toContainText('Üretilen parolalar bir daha gösterilmez');
		await result.getByRole('button', { name: 'Kapat', exact: true }).click();
		expect(withDb((db) => db.prepare(`select count(*) n from store_kept`).get())).toEqual({ n: 0 });

		// an older version whose file is not the one the panel wrote
		withDb((db) =>
			db
				.prepare(
					`update store_install set version = '0.0.1', file_hash = 'edited' where stack = 'e2e-store-kept'`
				)
				.run()
		);
		await page.goto('/store?tab=installed');
		await rowMenu(installed, 'Güncelle…');
		await expect(dialog.getByTestId('store-update-edited')).toContainText(
			'Dosya elle değiştirilmiş'
		);
		await expect(dialog.getByTestId('store-update-edited')).toContainText('.previous');
		await expect(dialog.getByTestId('diff-view')).toBeVisible();
		await noHorizontalOverflow(page);
		await dialog.getByRole('button', { name: 'Güncelle', exact: true }).click();
		// its page is asked first, and the address of a stand-in may not even refuse
		await expect(job).toContainText('docker compose -p e2e-store-kept up', { timeout: 20_000 });
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		// the file is the panel's own again: the next update asks nothing
		expect(
			withDb(
				(db) =>
					db
						.prepare(
							`select file_hash h, pending_update p from store_install where stack = 'e2e-store-kept'`
						)
						.get() as { h: string; p: string | null }
			)
		).toMatchObject({ h: expect.stringMatching(/^[0-9a-f]{64}$/), p: null });

		await remove(true);
		expect(withDb((db) => db.prepare(`select count(*) n from store_kept`).get())).toEqual({ n: 0 });
	}
);

// regression: the site of an app whose first visitor becomes its administrator was open at once
ownTest('an app a stranger could take over opens to its installer first', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	cleanUp();
	const dialog = page.getByRole('dialog');
	const job = page.getByTestId('job-dialog');
	const result = page.getByTestId('store-result');
	await page.goto('/store?q=uptime');
	await page
		.getByTestId('store-item')
		.filter({ hasText: 'Uptime Kuma' })
		.getByRole('button', { name: 'Kur…' })
		.click();
	await expect(
		dialog.getByRole('switch', { name: 'Site önce yalnızca bana açılsın' })
	).toBeChecked();
	await noHorizontalOverflow(page);
	await dialog.getByLabel('Yığın adı').fill('e2e-store-gate');
	await dialog.getByLabel('Alan adı').fill('gate.store.e2e.test');
	await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(result.getByTestId('store-result-gate')).toContainText('yalnızca size açık');
	await expect(result.getByRole('link', { name: 'Siteyi aç' })).toHaveAttribute(
		'href',
		/gate\.store\.e2e\.test\/\.atc-open\?key=[\w-]{24}$/
	);
	await result.getByRole('link', { name: 'Sitenin sayfasına git' }).click();
	const gate = page.getByTestId('site-gate');
	await expect(gate).toBeVisible();
	await noHorizontalOverflow(page);
	await expect(gate).toContainText('Bağlantının süresi');
	const link = gate.getByRole('link', { name: 'Siteyi aç' });
	const old = (await link.getAttribute('href'))!;
	await gate.getByRole('button', { name: 'Bağlantıyı yenile…' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Bağlantıyı yenile' }).click();
	await expect(link).not.toHaveAttribute('href', old);
	expect(auditActions().at(-1)).toBe('sites.rules.gate.new');
	await gate.getByRole('button', { name: 'Siteyi herkese aç…' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Herkese aç' }).click();
	await expect(gate).toHaveCount(0);
	expect(auditActions().at(-1)).toBe('sites.rules.gate.off');
	cleanUp();
});

// regression: a domain added after the installation never reached the app
ownTest('an installed app gets its domain later', async ({ own }, t) => {
	ownTest.skip(isPhone(t), 'shared fake engine state');
	const { page } = own;
	cleanUp();
	const dialog = page.getByRole('dialog');
	const job = page.getByTestId('job-dialog');
	await page.goto('/store');
	await page
		.getByTestId('store-item')
		.filter({ hasText: 'Grafana' })
		.getByRole('button', { name: 'Kur…' })
		.click();
	await dialog.getByLabel('Yığın adı').fill('e2e-store-addr');
	await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
	await expect(job).toContainText('Tamamlandı');
	await page.goto('/store?tab=installed');
	const installed = row(page, 'store-install-row', 'stack', 'e2e-store-addr');
	await expect(installed).toContainText('Site yok');
	await rowMenu(installed, 'Alan adı bağla…');
	await dialog.getByLabel('Alan adı').fill('not a domain');
	await dialog.getByRole('button', { name: 'Adresi yaz ve yeniden başlat' }).click();
	await expect(dialog).toContainText('Geçerli bir alan adı girin');
	await dialog.getByLabel('Alan adı').fill('addr.store.e2e.test');
	await dialog.getByRole('button', { name: 'Adresi yaz ve yeniden başlat' }).click();
	await expect(job).toContainText('https://addr.store.e2e.test');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(installed).toContainText('addr.store.e2e.test');
	// the domain of the site changes: the row says that the app does not know
	withDb((db) =>
		db
			.prepare(
				`update site set domains = '["addr2.store.e2e.test"]' where domains like '%addr.store%'`
			)
			.run()
	);
	await page.reload();
	await expect(installed).toContainText('Uygulama yeni adresi bilmiyor');
	await noHorizontalOverflow(page);
	// how it stands, each thing by itself
	await rowMenu(installed, 'Durumunu gör…');
	const facts = page.getByTestId('store-facts');
	await expect(facts).toContainText('1/1 çalışıyor');
	await expect(facts).toContainText('Yanıt veriyor (200)');
	// the address by itself, with its certificate and where its name leads
	await expect(facts).toContainText('addr2.store.e2e.test');
	await expect(facts).toContainText('Bu sunucuya gidiyor');
	await noHorizontalOverflow(page);
	await page.keyboard.press('Escape');
	await expect(facts).toBeHidden();
	await rowMenu(installed, 'Adresi uygulamaya yaz…');
	await dialog.getByRole('button', { name: 'Adresi yaz ve yeniden başlat' }).click();
	await expect(job).toContainText('https://addr2.store.e2e.test');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(installed).not.toContainText('Uygulama yeni adresi bilmiyor');
	expect(auditActions().slice(-2)).toEqual(['store.address', 'store.address']);
	// regression: a change that did not end waited for the next start of the panel, and the row read
	// "running" until then
	const half = JSON.stringify({
		...{ version: '1.0.0', compose: 'services:\n  grafana:\n    image: grafana/grafana:13\n' },
		...{ env: '', pins: {}, at: new Date().toISOString() }
	});
	withDb((db) =>
		db
			.prepare(`update store_install set pending_update = ? where stack = 'e2e-store-addr'`)
			.run(sealed(half))
	);
	await page.reload();
	await expect(installed).toContainText('Yarım kaldı');
	await rowMenu(installed, 'Yarım kalanı geri al…');
	await page.getByRole('button', { name: 'Geri al ve yeniden başlat' }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(installed).not.toContainText('Yarım kaldı');
	expect(auditActions().at(-1)).toBe('store.recover');
	cleanUp();
});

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
		const app = (version: string, more: object[] = []) =>
			JSON.stringify({
				id: 'e2e-tpl',
				name: 'E2E Şablon',
				description: 'Test',
				category: 'other',
				version,
				fields: [{ key: 'GREETING', label: 'Selam', type: 'text', default: 'merhaba' }, ...more]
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
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await page
			.getByTestId('store-result')
			.getByRole('button', { name: 'Kapat', exact: true })
			.click();

		// a new version of the template is offered to what was installed from it
		await page.goto('/store?tab=templates');
		await rowMenu(row(page, 'store-template-row', 'id', 'e2e-tpl'), 'Düzenle…');
		const asked = { key: 'REGION', label: 'Bölge', type: 'text', required: true };
		await setCode(dialog, 'app', app('1.1.0', [asked]));
		await setCode(
			dialog,
			'compose',
			'services:\n  web:\n    image: nginx:1\n    environment:\n      GREETING: ${GREETING}\n      REGION: ${REGION}\n'
		);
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
		// regression: a question of the new version was never asked
		await expect(update.getByTestId('store-update-asks')).toBeVisible();
		await noHorizontalOverflow(page);
		if (process.env.SHOTS) await page.screenshot({ path: 'test-results/update-asks.png' });
		await update.getByLabel('Bölge').fill('avrupa');
		await update.getByRole('button', { name: 'Güncelle', exact: true }).click();
		await expect(job).toContainText('E2E Şablon 1.0.0 → 1.1.0');
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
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
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(installed).toHaveCount(0);
	}
);

ownTest(
	'imports a template from a Git repository, finds its new version and takes it on approval',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		if (!isPhone(t)) cleanUp();
		await page.goto('/store?tab=templates');
		await page.getByTestId('store-template-import').click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('Kaynaktan şablon ekle');
		const address = dialog.getByRole('textbox', { name: 'Kaynak adresi' });
		const read = dialog.getByRole('button', { name: 'Kaynağı oku' });
		await address.fill('http://example.com/compose.yml');
		await read.click();
		await expect(
			dialog.getByText(/https:\/\/ ile başlayan bir compose dosyası adresi girin/).first()
		).toBeVisible();
		await address.fill('https://github.com/nobody/nothing');
		await read.click();
		await expect(
			dialog.getByText(/Kaynak bulunamadı ya da herkese açık değil/).first()
		).toBeVisible();
		if (isPhone(t)) {
			const o = await noHorizontalOverflow(page);
			expect(o.scroll).toBeLessThanOrEqual(o.client);
			return;
		}

		// the source opens in the editor as a template to review; nothing is stored yet
		await address.fill('https://git.example.test/acme/notes');
		await read.click();
		await expect(dialog).toContainText('Kaynaktan hazırlanan şablon');
		const preview = dialog.getByTestId('store-preview');
		await expect(preview).toContainText('NOTES_TITLE');
		await expect(preview).toContainText('NOTES_SECRET');
		expect(withDb((db) => db.prepare('select count(*) n from store_template').get())).toEqual({
			n: 0
		});
		await dialog.getByRole('button', { name: 'Şablonu kaydet' }).click();
		await expect(page.getByText('Şablon kaydedildi')).toBeVisible();
		const tpl = row(page, 'store-template-row', 'id', 'notes');
		await expect(tpl).toContainText('Git deposu');
		await expect(tpl).toContainText('https://git.example.test/acme/notes · main · compose.yaml');

		// nothing new at the source
		await rowMenu(tpl, 'Kaynağı şimdi denetle');
		await expect(page.getByText('notes: kaynakta yeni sürüm yok')).toBeVisible();

		// the template is an older revision now: the source has a newer compose file
		withDb((db) => {
			const r = db
				.prepare(`select template, source from store_template where id = 'notes'`)
				.get() as {
				template: string;
				source: string;
			};
			const tplJson = JSON.parse(r.template) as { compose: string };
			tplJson.compose = tplJson.compose.replace('nginx:1.27-alpine', 'nginx:1.26-alpine');
			const src = JSON.parse(r.source) as { source: { revision: string } };
			src.source.revision = '1'.repeat(40);
			db.prepare(`update store_template set template = ?, source = ? where id = 'notes'`).run(
				JSON.stringify(tplJson),
				JSON.stringify(src)
			);
		});
		await page.reload();
		await rowMenu(tpl, 'Kaynağı şimdi denetle');
		await expect(page.getByText('notes: kaynakta yeni sürüm var')).toBeVisible();
		await expect(tpl).toContainText('Kaynakta yeni sürüm');
		// regression: the source column was squeezed by the name column, dates broke mid-number
		const sourceCell = tpl.locator('td').nth(2);
		expect((await sourceCell.boundingBox())!.width).toBeGreaterThanOrEqual(256);
		await rowMenu(tpl, 'Yeni sürümü incele…');
		const review = page.getByRole('dialog');
		await expect(review).toContainText('notes kaynaktaki sürüme güncellensin mi?');
		await expect(review).toContainText('1.0.1');
		const diff = review.getByTestId('diff-view');
		await expect(diff.locator('[data-op=del]')).toContainText('nginx:1.26-alpine');
		await expect(diff.locator('[data-op=add]')).toContainText('nginx:1.27-alpine');
		await review.getByRole('button', { name: 'Yeni sürümü al' }).click();
		await expect(page.getByText('notes şablonu 1.0.1 sürümüne güncellendi')).toBeVisible();
		await expect(tpl).toContainText('1.0.1');
		await expect(tpl).not.toContainText('Kaynakta yeni sürüm');
		expect(auditActions()).toContain('store.template.source.apply');

		// an image works the same way, from its registry's ports and volumes
		await page.getByTestId('store-template-import').click();
		await dialog
			.getByRole('textbox', { name: 'Kaynak adresi' })
			.fill('registry.example.test/acme/board:1');
		await dialog.getByRole('button', { name: 'Kaynağı oku' }).click();
		await expect(dialog.getByTestId('store-preview')).toContainText('Board');
		await dialog.getByRole('button', { name: 'Şablonu kaydet' }).click();
		const board = row(page, 'store-template-row', 'id', 'board');
		await expect(board).toContainText('Docker imajı');
		await board.getByRole('button', { name: /için işlemler$/ }).click();
		await expect(page.getByRole('menuitem', { name: 'Kaynağı şimdi denetle' })).toHaveCount(0);
		await page.keyboard.press('Escape');
		cleanUp();
	}
);

// 2026-12-25: a registry refused an image and the window after the job said "installed"
ownTest(
	'an installation that failed is not called installed, and its passwords are still shown',
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'shared fake engine state');
		const { page } = own;
		cleanUp();
		const job = page.getByTestId('job-dialog');
		const result = page.getByTestId('store-result');
		const install = async (stack: string) => {
			await page.goto('/store');
			await page
				.getByTestId('store-item')
				.filter({ hasText: 'Grafana' })
				.getByRole('button', { name: 'Kur…' })
				.click();
			await page.getByRole('dialog').getByLabel('Yığın adı').fill(stack);
			await page.getByRole('dialog').getByRole('button', { name: 'Kur', exact: true }).click();
			await expect(job).toBeVisible();
		};
		const stream = '**/api/jobs/*/stream';
		const answer = (body: string) =>
			page.route(stream, (r) => r.fulfill({ contentType: 'text/event-stream', body }));

		const error = 'docker compose pull exited with 1';
		await answer(`event: end\ndata: ${JSON.stringify({ status: 'failed', error })}\n\n`);
		await install('e2e-store-failed');
		await expect(job).toContainText(error);
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(result).toContainText('Grafana kurulamadı');
		await expect(result.getByTestId('store-result-failed')).toContainText('Docker › Yığınlar');
		await expect(result).not.toContainText('Grafana kuruldu');
		await expect(result).toContainText('Üretilen parolalar bir daha gösterilmez');
		await result.getByRole('button', { name: 'Parolaları aldım, kapat' }).click();

		// started, and a service has not said yet that it is well
		await page.unroute(stream);
		const slow = { status: 'ok', error: null, notReady: ['grafana'] };
		await answer(`event: end\ndata: ${JSON.stringify(slow)}\n\n`);
		await install('e2e-store-slow');
		await expect(job).toContainText('Bitti, hazır değil');
		await expect(job.getByTestId('job-not-ready')).toContainText('sonuçlanmadı: grafana');
		await noHorizontalOverflow(page);
		// (an answer without the field: a window open since before an update)
		await expect(job.getByTestId('job-incomplete')).toHaveCount(0);
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await result.getByRole('button', { name: 'Parolaları aldım, kapat' }).click();

		// the job's window closed before its end: neither the one nor the other is known
		await page.unroute(stream);
		await answer('event: line\ndata: "pulling"\n\n');
		await install('e2e-store-running');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(result).toContainText('Grafana kuruluyor');
		await expect(result.getByTestId('store-result-running')).toBeVisible();
		await page.unroute(stream);
		cleanUp();
	}
);
