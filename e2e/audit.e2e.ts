import { createServer, type AddressInfo } from 'node:net';
import { noHorizontalOverflow, withDb } from './auth';
import { expect, hydrated, ownTest, test } from './fixtures';

// Settings › Audit log: what the panel recorded, filtered through the URL, a page at a time and as CSV.

test(
	'the audit log lists, filters, shows details and exports',
	{ tag: '@phone' },
	async ({ page }) => {
		// something to find: a rename of the panel records its own entry
		await page.goto('/settings?tab=audit');
		await hydrated(page);
		await expect(page).toHaveTitle(/Denetim günlüğü/);
		const rows = page.getByTestId('audit-row');
		await expect(rows.first()).toBeVisible();

		// the section filter goes into the URL, and only that section's actions remain
		await page.getByLabel('Bölüm').click();
		await page.getByRole('option', { name: 'Oturum ve hesap', exact: true }).click();
		await page.getByRole('button', { name: 'Süz', exact: true }).click();
		await expect(page).toHaveURL(/area=account/);
		await expect(rows.first()).toBeVisible();
		for (const action of await rows.evaluateAll((els) =>
			els.map((e) => e.getAttribute('data-action'))
		))
			expect(action).toMatch(/^(auth|setup|account)\./);

		// every record opens in a window with who, where and what (the phone hides those columns)
		await rows
			.first()
			.getByRole('button', { name: /ayrıntısı$/ })
			.click();
		const detail = page.getByTestId('audit-detail');
		for (const label of ['Kim', 'Bölüm', 'İşlem', 'Hedef', 'Adres'])
			await expect(detail.getByText(label, { exact: true })).toBeVisible();
		await detail.getByRole('button', { name: 'Kapat', exact: true }).first().click();

		// regression: on a phone the action column was squeezed to one letter a line
		const action = rows.first().locator('code');
		expect((await action.boundingBox())!.width).toBeGreaterThan(80);
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);

		// failed attempts carry a badge and can be listed on their own
		await page.goto('/settings?tab=audit&result=failed');
		await expect(page.getByLabel('Sonuç')).toContainText('Başarısız');
		for (const a of await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-action'))))
			expect(a).toMatch(/\.(failed|fail)$/);
		if (await rows.count())
			await expect(rows.first().getByText('Başarısız', { exact: true })).toBeVisible();

		// nothing matches: the empty state says so and the filter can be cleared
		await page.goto('/settings?tab=audit&q=no-such-thing-at-all');
		await expect(page.getByText('Eşleşen kayıt yok')).toBeVisible();
		await page.getByRole('link', { name: 'Süzgeci temizle' }).click();
		await expect(page).toHaveURL(/tab=audit$/);
		await expect(rows.first()).toBeVisible();

		// pages of 50, newest first
		const total = await rows.count();
		expect(total).toBeLessThanOrEqual(50);
		const pager = page.getByTestId('pagination');
		if (await pager.count()) {
			await pager.getByRole('link', { name: 'Sonraki' }).click();
			await expect(page).toHaveURL(/page=2/);
			await expect(pager).toContainText('Sayfa 2 /');
		}

		// regression: the file came, but the loading bar ran on: the link counted as a page change
		const file = page.waitForEvent('download');
		await page.getByTestId('audit-export').click();
		expect((await file).suggestedFilename()).toMatch(/^audit-.*\.csv$/);
		await expect(page.getByTestId('global-loader')).toHaveAttribute('data-state', 'idle');

		// the CSV has the filter of the page and cannot run formulas
		const res = await page.request.get('/api/audit/export?area=account');
		expect(res.status()).toBe(200);
		expect(res.headers()['content-type']).toContain('text/csv');
		expect(res.headers()['content-disposition']).toMatch(
			/attachment; filename="audit-\d{4}-\d{2}-\d{2}\.csv"/
		);
		const lines = (await res.text()).trim().split('\r\n');
		expect(lines[0]).toBe('time,actor,action,target,ip,detail');
		for (const line of lines.slice(1))
			expect(line.split(',')[2]).toMatch(/^(auth|setup|account)\./);
	}
);

ownTest('the log is sent to a log server as it is written', async ({ own }) => {
	const { page } = own;
	const got: string[] = [];
	const server = createServer((socket) => {
		socket.on('data', (d: Buffer) => got.push(d.toString()));
		socket.on('error', () => {});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const { port } = server.address() as AddressInfo;
	try {
		await page.goto('/settings?tab=audit');
		const row = page.getByTestId('audit-export-row');
		await row.getByRole('button', { name: 'Ayarla…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Sunucu', { exact: true }).fill('127.0.0.1');
		await dialog.getByLabel('Port').fill(String(port));
		await dialog.getByRole('switch', { name: 'TLS ile şifrele' }).click();
		// unencrypted to an address that is not said to be a private one
		await dialog.getByRole('button', { name: 'Dene ve kaydet' }).click();
		await expect(dialog.getByRole('alert')).toContainText('Sunucu özel ağda seçeneğini açın');
		await dialog.getByRole('switch', { name: 'Sunucu özel ağda' }).click();
		await dialog.getByRole('button', { name: 'Dene ve kaydet' }).click();
		await expect(dialog).toHaveCount(0);
		await expect(row).toContainText(`127.0.0.1:${port} adresine gönderiliyor`);
		expect(got.join('')).toContain('settings.audit_export.test');
		await page.setViewportSize({ width: 390, height: 844 });
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
		// the line that says so goes out by itself, a moment later
		await expect.poll(() => got.join('')).toContain('settings.audit_export.save');

		await row.getByRole('button', { name: 'Göndermeyi durdur…' }).click();
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Göndermeyi durdur', exact: true })
			.click();
		await expect(row.getByRole('button', { name: 'Göndermeyi durdur…' })).toHaveCount(0);
	} finally {
		server.close();
		withDb((db) => db.prepare("delete from setting where key like 'audit_export%'").run());
	}
});
