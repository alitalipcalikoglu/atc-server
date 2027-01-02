import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { withDb } from './auth';
import { expect, expectNoOverflow, ownTest, project, rowMenu } from './fixtures';

const KEY = 'atc_e2eStandbyKey0123456789abcdefghijklmno';
const TOKEN = 'e2eGuardToken0123456789abcdefghijklmnopqrs';

// The panel of the server that has the database, as its REST API answers.
async function otherPanel(id: string) {
	const asked: [string, unknown][] = [];
	const server = createServer((req, res) => {
		let text = '';
		req.on('data', (c) => (text += c));
		req.on('end', () => {
			const at = (req.url ?? '').replace(/^\/api\/v1\/|\?.*$/g, '');
			const body = (text ? JSON.parse(text) : null) as { on?: boolean } | null;
			if (req.method === 'POST') asked.push([at, body]);
			const none = { pieces: [], histories: [], more: false, gap: false };
			const answers: Record<string, unknown> = {
				server: {
					...{ id, version: '9.9.9', hostname: 'db-1', at: null, uptimeSec: 60, cores: 2 },
					...{ cpuPct: 5, memory: null, disk: { totalBytes: 100, usedBytes: 50 }, load: null },
					...{ openAlerts: 0, panelUpdate: null, needsSetup: false, scopes: ['databases:write'] }
				},
				alerts: [],
				databases: [
					{ id: 'crm', name: 'CRM', engine: 'mysql', image: 'mysql:9', ready: false },
					{ id: 'shop', name: 'Depo', engine: 'postgres', image: 'postgres:18', ready: true }
				],
				'databases/shop/log': {
					...{ arch: process.arch, engine: 'postgres', image: 'postgres:18', volume: 'v1' },
					...{ dbName: 'shop', dbUser: 'shop', memoryMb: null, movedTo: null, logged: true },
					...{ movedBy: null, busy: false },
					...{ running: true, problem: null, base: null, ...none }
				},
				'databases/shop/guard': { ok: true, token: body?.on ? TOKEN : null },
				'hooks/guard/shop': { error: 'unknown' }
			};
			const known = req.headers.authorization === `Bearer ${KEY}` && at in answers;
			res.writeHead(known ? 200 : 401, { 'content-type': 'application/json' });
			res.end(JSON.stringify(known ? answers[at] : { error: 'unknown' }));
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return { asked, url, close: () => server.close() };
}

ownTest(
	'keeps a copy of a database of another server, and offers to take its place',
	{ tag: '@phone' },
	async ({ own }, info) => {
		const { page } = own;
		const other = await otherPanel(`standby-${project(info)}`);
		const names = [`Veri ${project(info)}`, `Tanık ${project(info)}`];
		try {
			await page.goto('/servers');
			await page.getByRole('button', { name: 'Sunucu ekle…' }).click();
			const add = page.getByRole('dialog', { name: 'Sunucu ekle' });
			await add.getByLabel('Ad', { exact: true }).fill(names[0]);
			await add.getByLabel('Panel adresi').fill(other.url);
			await add.getByLabel('API anahtarı').fill(KEY);
			await add.getByLabel('Şifresiz bağlantıyı kabul et').click();
			await add.getByRole('button', { name: 'Sunucu ekle', exact: true }).click();
			await expect(add).toHaveCount(0);
			// the third one is only chosen here, never asked
			withDb((db) =>
				db
					.prepare(
						`insert into remote_server (id, name, url, key_secret, created_at)
						 select ?, ?, 'https://witness.example.test', key_secret, created_at
						 from remote_server where name = ?`
					)
					.run(crypto.randomUUID(), names[1], names[0])
			);

			await page.goto('/databases');
			await expect(page.getByRole('heading', { name: 'Yedek veritabanları' })).toBeVisible();
			await page.getByRole('button', { name: 'Yedek ekle…' }).click();
			const dialog = page.getByRole('dialog', { name: 'Yedek veritabanı ekle' });
			await dialog.getByRole('combobox', { name: 'Sunucu' }).click();
			await page.getByRole('option', { name: names[0] }).click();
			// only what can be followed is offered, and the first of it chosen
			const which = dialog.getByRole('combobox', { name: 'Veritabanı' });
			await expect(which).toHaveText('Depo (postgres:18)');
			await expectNoOverflow(page);
			await dialog.getByRole('button', { name: 'Kopyala', exact: true }).click();
			const job = page.getByTestId('job-dialog');
			await expect(job).toContainText('henüz bitmiş bir tam kopya yok');
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();

			const row = page.getByTestId('standby-row').filter({ hasText: `${names[0]} sunucusundan` });
			await expect(row).toContainText('İzlemiyor');
			await expect(row).toContainText('henüz bitmiş bir tam kopya yok');
			await expectNoOverflow(page);

			// a second one of the same database is refused beside its field
			await page.getByRole('button', { name: 'Yedek ekle…' }).click();
			await dialog.getByRole('combobox', { name: 'Sunucu' }).click();
			await page.getByRole('option', { name: names[0] }).click();
			await expect(which).toHaveText('Depo (postgres:18)');
			await dialog.getByRole('button', { name: 'Kopyala', exact: true }).click();
			await expect(dialog).toContainText('burada zaten bir yedeği var');
			await dialog.getByRole('button', { name: 'Vazgeç' }).click();

			// as it is once the copy was made
			withDb((db) =>
				db
					.prepare(
						`update db_standby set state = 'following', error = null, synced_at = ?
						 where server_id = (select id from remote_server where name = ?)`
					)
					.run(new Date().toISOString(), names[0])
			);
			await page.reload();
			await expect(row).toContainText('İzliyor');
			await rowMenu(row, 'Devral…');
			const take = page.getByRole('dialog', { name: 'Depo bu sunucuda devralınsın mı?' });
			await expect(take.getByLabel('Ad', { exact: true })).toHaveValue('Depo');
			await expect(take).not.toContainText('ayrı ayrı değişir');
			await take.getByLabel(`${names[0]} kapalı; ona sormadan devral`).click();
			await expect(take).toContainText('ayrı ayrı değişir');
			await expectNoOverflow(page);
			await take.getByRole('button', { name: 'Vazgeç' }).click();

			await rowMenu(row, 'Kendiliğinden devralmayı aç…');
			const auto = page.getByRole('dialog', { name: 'Depo kendiliğinden devralınsın mı?' });
			await auto.getByRole('combobox', { name: 'Tanık sunucu' }).click();
			await expect(page.getByRole('option', { name: names[0] })).toHaveCount(0);
			await page.getByRole('option', { name: names[1] }).click();
			await expectNoOverflow(page);
			await auto.getByRole('button', { name: 'Kendiliğinden devralmayı aç', exact: true }).click();
			// the witness cannot be reached: the guard is taken back
			await expect(job).toContainText('Başarısız', { timeout: 30_000 });
			await job.getByRole('button', { name: 'Kapat', exact: true }).click();
			expect(other.asked.filter(([at]) => at === 'databases/shop/guard')).toEqual([
				['databases/shop/guard', { on: true, token: null }],
				['databases/shop/guard', { on: false, token: TOKEN }]
			]);

			// a server with a copy of it is not taken from the list
			await page.goto('/servers');
			const server = page.getByTestId('server-row').filter({ hasText: names[0] });
			await rowMenu(server, 'Listeden çıkar…');
			const confirm = page.getByRole('alertdialog');
			await confirm.getByRole('button', { name: 'Listeden çıkar', exact: true }).click();
			await expect(confirm).toContainText('veritabanının yedeği bu sunucuya bağlı');

			await page.goto('/databases');
			await rowMenu(row, 'Yedeği kaldır…');
			await page
				.getByRole('alertdialog')
				.getByRole('button', { name: 'Kaldır', exact: true })
				.click();
			await expect(row).toHaveCount(0);
		} finally {
			withDb((db) => {
				for (const name of names) {
					const of = '(select id from remote_server where name = ?)';
					db.prepare(`delete from db_standby where server_id = ${of}`).run(name);
					db.prepare('delete from remote_server where name = ?').run(name);
				}
			});
			other.close();
		}
	}
);

ownTest(
	'says that another server runs a database now, and brings it back',
	{ tag: '@phone' },
	async ({ own }, info) => {
		const { page } = own;
		const id = `e2e-moved-${project(info)}`;
		await page.goto('/databases');
		await page.getByRole('button', { name: 'Yeni veritabanı…' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Ad', { exact: true }).fill(id);
		await dialog.getByRole('button', { name: 'Veritabanını oluştur' }).click();
		const job = page.getByTestId('job-dialog');
		await expect(job).toContainText('Tamamlandı');
		const set = (column: 'guard' | 'moved_to', value: string) =>
			withDb((db) => db.prepare(`update database set ${column} = ? where id = ?`).run(value, id));
		set('guard', JSON.stringify({ tokenHash: 'a'.repeat(64), armed: false }));
		await page.goto(`/databases/${id}?tab=overview`);
		const notice = page.getByTestId('database-place');
		await expect(notice).toContainText('Başka bir sunucu kendiliğinden devralabilir');
		await expectNoOverflow(page);
		// stopping it by hand would only have the panel start it again
		await page.getByRole('button', { name: 'Durdur…' }).click();
		const stop = page.getByRole('alertdialog');
		await stop.getByRole('button', { name: 'Durdur', exact: true }).click();
		await expect(stop).toContainText('panel onu yeniden başlatır');
		await stop.getByRole('button', { name: 'Vazgeç' }).click();

		set('moved_to', 'db-2');
		await page.reload();
		await expect(notice).toContainText('db-2 bu veritabanını devraldı');
		await expectNoOverflow(page);
		await notice.getByRole('button', { name: 'Burada çalıştır…' }).click();
		const back = page.getByRole('alertdialog');
		await expect(back).toContainText('iki veritabanı ayrı ayrı değişir');
		await back.getByRole('button', { name: 'Burada çalıştır', exact: true }).click();
		await expect(job).toContainText('Tamamlandı');
		await job.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(notice).toHaveCount(0);
		withDb((db) => db.prepare('delete from database where id = ?').run(id));
	}
);
