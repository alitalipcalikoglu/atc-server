import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from '@playwright/test';
import { ownTest, project } from './fixtures';

// The panel of another server, as its REST API answers; `key` is what it accepts now.
async function otherPanel(id: string) {
	const state = { key: 'atc_e2eOtherServerKey0123456789abcdefghijk', asked: 0 };
	const figures = {
		id,
		version: '9.9.9',
		hostname: 'web-2',
		at: null,
		uptimeSec: 90_061,
		cores: 4,
		cpuPct: 12,
		memory: { totalBytes: 8e9, usedBytes: 2e9 },
		disk: { totalBytes: 100e9, usedBytes: 61e9 },
		load: [0.5, 0.4, 0.3],
		openAlerts: 1,
		panelUpdate: null
	};
	const alerts = [
		{ title: 'Yedek alınamadı', severity: 'critical', since: '2026-12-27T10:00:00.000Z' }
	];
	const server = createServer((req, res) => {
		state.asked++;
		const known = req.headers.authorization === `Bearer ${state.key}`;
		const body = !known ? { error: 'x' } : req.url === '/api/v1/server' ? figures : alerts;
		res.writeHead(known ? 200 : 401, { 'content-type': 'application/json' });
		res.end(JSON.stringify(body));
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	return {
		state,
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		close: () => server.close()
	};
}

ownTest(
	'watches another server: added with its key, shown, asked again and removed',
	{ tag: '@phone' },
	async ({ own }, info) => {
		const { page } = own;
		const name = `Web ${project(info)}`;
		const other = await otherPanel(`e2e-${project(info)}`);
		try {
			await page.goto('/servers');
			await expect(page.getByTestId('server-row').first()).toContainText('Bu sunucu');

			await page.getByRole('button', { name: 'Sunucu ekle…' }).click();
			const dialog = page.getByRole('dialog');
			await dialog.getByLabel('Ad', { exact: true }).fill(name);
			await dialog.getByLabel('Panel adresi').fill(`${other.url}/login`);
			await dialog.getByLabel('API anahtarı').fill('atc_wrongwrongwrongwrongwrong');
			const save = dialog.getByRole('button', { name: 'Sunucu ekle', exact: true });
			await save.click();
			await expect(dialog).toContainText('Bu adres şifresiz');
			expect(other.state.asked).toBe(0);
			await dialog.getByLabel('Şifresiz bağlantıyı kabul et').click();
			await save.click();
			await expect(dialog).toContainText('Anahtar geçersiz, iptal edilmiş');
			await dialog.getByLabel('API anahtarı').fill(other.state.key);
			await save.click();
			await expect(dialog).toHaveCount(0);

			const row = page.getByTestId('server-row').filter({ hasText: name });
			await expect(row).toContainText('Yanıt veriyor');
			await expect(row).toContainText('1 uyarı');
			await expect(row.getByRole('link', { name: `${name} panelini aç` })).toHaveAttribute(
				'href',
				other.url
			);

			const menu = async (item: string) => {
				await row.getByRole('button', { name: `${name} için işlemler` }).click();
				await page.getByRole('menuitem', { name: item }).click();
			};
			await menu('Ayrıntılar…');
			const details = page.getByTestId('server-details');
			await expect(details).toContainText('web-2');
			await expect(details).toContainText('Yedek alınamadı');
			await details.getByRole('button', { name: 'Kapat' }).click();

			other.state.key = 'revoked';
			await menu('Şimdi sor');
			await expect(row).toContainText('Anahtar geçersiz');

			await menu('Listeden çıkar…');
			await page
				.getByRole('alertdialog')
				.getByRole('button', { name: 'Listeden çıkar', exact: true })
				.click();
			await expect(row).toHaveCount(0);
		} finally {
			other.close();
		}
	}
);
