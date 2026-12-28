import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from '@playwright/test';
import { FAKE_PAIR_TOKEN, FAKE_SETUP_TOKEN } from './fake-remote';
import { expectNoOverflow, ownTest, project } from './fixtures';

// The panel of another server, as its REST API answers; `key` is what it accepts now.
async function otherPanel(id: string, needsSetup = false) {
	const state = { id, key: 'atc_e2eOtherServerKey0123456789abcdefghijk', asked: 0, needsSetup };
	const figures = {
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
		const body = !known
			? { error: 'x' }
			: req.url === '/api/v1/server'
				? { ...figures, id: state.id, needsSetup: state.needsSetup }
				: alerts;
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
			const dialog = page.getByRole('dialog', { name: 'Sunucu ekle' });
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
			await details.getByRole('button', { name: 'Kapat', exact: true }).click();

			// regression: another machine behind the address went on as the one that was added
			const { id } = other.state;
			other.state.id = `${id}-replaced`;
			await menu('Şimdi sor');
			await expect(row).toContainText('Başka bir sunucu');
			await expectNoOverflow(page);
			other.state.id = id;
			await menu('Şimdi sor');
			await expect(row).toContainText('Yanıt veriyor');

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

ownTest(
	'installs the panel on a new server: the fingerprint first, then the job, then its first account',
	{ tag: '@phone' },
	async ({ own }, info) => {
		const { page } = own;
		const name = `Yeni ${project(info)}`;
		const other = await otherPanel(`e2e-new-${project(info)}`, true);
		other.state.key = FAKE_PAIR_TOKEN;
		try {
			await page.goto('/servers');
			await page.getByRole('button', { name: 'Sunucu ekle…' }).click();
			const dialog = page.getByRole('dialog', { name: 'Sunucu ekle' });
			await dialog.getByRole('radio', { name: 'Panel kurulu değil' }).click();
			await dialog.getByLabel('Ad', { exact: true }).fill(name);
			await dialog.getByLabel('Sunucu adresi').fill('asleep.test');
			await dialog.getByLabel('SSH portu').fill(new URL(other.url).port);
			await dialog.getByLabel('Parola', { exact: true }).fill('wrong');
			const next = dialog.getByRole('button', { name: 'Devam et' });
			await next.click();
			await expect(dialog).toContainText('ya da şifresiz bağlantıyı kabul edin');
			await dialog.getByLabel('Şifresiz bağlantıyı kabul et').click();
			await next.click();
			await expect(dialog).toContainText('Sunucuya SSH ile bağlanılamadı');
			await dialog.getByLabel('Sunucu adresi').fill('new.test');
			await next.click();
			await expect(dialog.getByTestId('host-key')).toContainText('SHA256:e2eFingerprint');
			// another address: what was confirmed no longer counts
			await dialog.getByLabel('Sunucu adresi').fill('new2.test');
			await expect(dialog.getByTestId('host-key')).toHaveCount(0);
			await next.click();
			const install = dialog.getByRole('button', { name: 'Parmak izi doğru, kur' });
			await install.click();
			const job = page.getByTestId('job-dialog');
			await expect(job).toContainText('Sunucu girişi kabul etmedi');
			await job.getByRole('button', { name: 'Kapat', exact: true }).last().click();

			await page.getByRole('button', { name: 'Sunucu ekle…' }).click();
			await dialog.getByRole('radio', { name: 'Panel kurulu değil' }).click();
			await dialog.getByLabel('Ad', { exact: true }).fill(name);
			await dialog.getByLabel('Sunucu adresi').fill('new2.test');
			await dialog.getByLabel('SSH portu').fill(new URL(other.url).port);
			await dialog.getByLabel('Parola', { exact: true }).fill('right');
			await dialog.getByLabel('Şifresiz bağlantıyı kabul et').click();
			await next.click();
			await install.click();
			await expect(job).toContainText('==> Paketler');
			await expect(job).not.toContainText(FAKE_SETUP_TOKEN);
			const row = page.getByTestId('server-row').filter({ hasText: name });
			await expect(row).toContainText('İlk hesap açılmadı');
			await job.getByRole('button', { name: 'Kapat', exact: true }).last().click();

			const menu = async (item: string) => {
				await row.getByRole('button', { name: `${name} için işlemler` }).click();
				await page.getByRole('menuitem', { name: item }).click();
			};
			await menu('İlk hesabı aç…');
			const setup = page
				.getByRole('dialog')
				.filter({ has: page.getByRole('button', { name: 'Kurulum anahtarını göster' }) });
			await setup.getByRole('button', { name: 'Kurulum anahtarını göster' }).click();
			await expect(setup).toContainText(FAKE_SETUP_TOKEN);
			await expect(setup.getByRole('link', { name: 'Kurulum sayfasını aç' })).toHaveAttribute(
				'href',
				`${other.url}/setup`
			);
			await setup.getByRole('button', { name: 'Vazgeç' }).click();

			other.state.needsSetup = false;
			await menu('Şimdi sor');
			await expect(row).not.toContainText('İlk hesap açılmadı');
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
