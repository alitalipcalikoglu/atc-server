import { auditActions, withDb } from './auth';
import { closeToasts, expect, expectNoOverflow, isPhone, ownTest } from './fixtures';

// Backups › Backup service on the fake engine (ATC_E2E_FAKE_STATS=1). There is one per server, so
// the whole life of it is one flow, on the desktop project.

ownTest('the backup service offers its set-up @phone', async ({ own }) => {
	const { page } = own;
	await page.goto('/backups?tab=service');
	await expect(page.getByRole('tab', { name: 'Yedek hizmeti' })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	await expectNoOverflow(page);
});

ownTest(
	'a backup service is set up, gives out a code that connects, and goes',
	async ({ own }, t) => {
		ownTest.skip(isPhone(t), 'one backup service per server');
		t.setTimeout(90_000);
		const { page } = own;
		withDb((db) => {
			db.prepare('delete from depot_client').run();
			db.prepare(`delete from setting where key = 'depot'`).run();
			db.prepare(`delete from stack where name = 'atc-depot'`).run();
			db.prepare(`delete from site where container = 'atc-depot/gateway'`).run();
		});
		const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
		const job = page.getByTestId('job-dialog');
		const closeJob = async () => {
			await expect(job).toContainText('Tamamlandı', { timeout: 20_000 });
			await job.getByRole('button', { name: 'Kapat', exact: true }).last().click();
			await expect(job).toHaveCount(0);
		};
		const row = (name: string) => page.locator(`[data-testid="depot-client"][data-name="${name}"]`);
		const rowAction = async (name: string, item: string) => {
			await page.getByRole('button', { name: `${name} işlemleri` }).click();
			await page.getByRole('menuitem', { name: item, exact: true }).click();
		};
		const service = page.getByTestId('depot-service');

		await page.goto('/backups?tab=service');
		await page.getByRole('button', { name: 'Yedek hizmetini kur…' }).click();
		await dialog.getByLabel('Alan adı').fill('yanlis ad');
		await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
		await expect(dialog).toContainText('Geçerli bir alan adı girin');
		await dialog.getByLabel('Alan adı').fill('depo.example.test');
		await dialog.getByRole('button', { name: 'Kur', exact: true }).click();
		await closeJob();
		await expect(service).toContainText('https://depo.example.test');
		await expect(service).toContainText('Çalışıyor');
		await expect(service).toContainText('/atc-depot');
		await page.getByRole('button', { name: 'Sunucu ekle…' }).click();
		await dialog.getByLabel('Sunucu', { exact: true }).fill('Ofis Sunucusu');
		// regression: megabytes were offered, and every number of them was refused
		await expect(dialog.getByLabel('Birim')).toHaveCount(0);
		await dialog.getByLabel('En çok yer').fill('5');
		await dialog.getByRole('button', { name: 'Ekle', exact: true }).click();

		// the code comes by itself once the server's services run
		const shown = page.getByTestId('depot-code');
		const text = await shown.locator('code').first().innerText();
		expect(text.trim()).toMatch(/^atc-depot-1\.[\w-]+$/);
		await shown.getByRole('button', { name: 'Kapat', exact: true }).last().click();
		await expect(row('Ofis Sunucusu')).toContainText('ofis-sunucusu');
		await expect(row('Ofis Sunucusu')).toContainText('90 gün');
		await expect(row('Ofis Sunucusu')).toContainText('Henüz ölçülmedi (sınır 5');

		await rowAction('Ofis Sunucusu', 'Düzenle…');
		await expect(dialog.getByLabel('En çok yer')).toHaveValue('5');
		await dialog.getByLabel('Yedekler ne kadar saklansın').click();
		await page.getByRole('option', { name: '30 gün', exact: true }).click();
		await dialog.getByRole('button', { name: 'Kaydet', exact: true }).click();
		await closeJob();
		await expect(row('Ofis Sunucusu')).toContainText('30 gün');

		// regression: a window closed before its job's end opened the code at the end of another job
		const add = page.getByRole('button', { name: 'Sunucu ekle…' });
		await add.click();
		await dialog.getByLabel('Sunucu', { exact: true }).fill('Depo İki');
		// (its end is not heard here: on this engine a job is over before anybody could close it)
		await page.route('**/api/jobs/*/stream*', () => undefined);
		await dialog.getByRole('button', { name: 'Ekle', exact: true }).click();
		await job.getByRole('button', { name: 'Kapat', exact: true }).last().click();
		await expect(job).toHaveCount(0);
		await page.unroute('**/api/jobs/*/stream*');
		await service.getByRole('button', { name: 'Yenile', exact: true }).click();
		await expect(row('Depo İki')).toBeVisible();
		await service.getByRole('switch').click();
		await dialog.getByRole('button', { name: 'Kapat', exact: true }).first().click();
		await expect(job).toContainText('Tamamlandı', { timeout: 20_000 });
		await expect(shown).toHaveCount(0);
		await closeJob();
		await expect(add).toBeDisabled();

		await rowAction('Ofis Sunucusu', 'Kaldır…');
		await expect(dialog).toContainText('Yedekler diskte kalır');
		await dialog.getByRole('button', { name: 'Kaldır', exact: true }).click();
		await closeJob();
		await expect(row('Ofis Sunucusu')).toHaveCount(0);

		await service.getByRole('button', { name: 'Kaldır…' }).click();
		await dialog.getByRole('button', { name: 'Yedek hizmetini kaldır', exact: true }).click();
		await closeJob();
		await expect(page.getByRole('button', { name: 'Yedek hizmetini kur…' })).toBeVisible();
		await closeToasts(page);
		const actions = auditActions();
		for (const a of ['depotInstall', 'depotAdd', 'depotCode', 'depotRemoveClient', 'depotRemove'])
			expect(actions).toContain(`depot.${a}`);
	}
);
