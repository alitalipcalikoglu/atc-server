// regression: a file was turned over by size alone, so the visits of a quiet site stayed for years
// where the panel says fourteen days.
import { mkdir, mkdtemp, open, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readVisits } from './caddy-access.ts';
import { ageLogs } from './caddy-log-age.ts';

const NOW = new Date('2026-12-28T03:00:00.000Z');
const HOUR = 3_600_000;
let dir = '';
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'log-age-'))));
afterEach(() => rm(dir, { recursive: true, force: true }));

const visit = (hoursAgo: number, uri = '/') =>
	`${JSON.stringify({ level: 'info', ts: (NOW.getTime() - hoursAgo * HOUR) / 1000, request: { host: 'a.test', uri, method: 'GET' }, status: 200 })}\n`;
const put = (name: string, text: string) => writeFile(join(dir, name), text);

describe('the age of the logs of requests', () => {
	it('puts a file with a record older than a day aside, and Caddy goes on writing to it', async () => {
		const caddy = await open(join(dir, 'site-shop.log'), 'a');
		try {
			await caddy.write(visit(30, '/old') + visit(1, '/new'));
			await put('site-young.log', visit(2));
			expect(await ageLogs(dir, NOW)).toEqual({ turned: 1, removed: 0, failed: [] });
			await caddy.write(visit(0, '/after'));
		} finally {
			await caddy.close();
		}
		expect((await readdir(dir)).sort()).toEqual([
			'site-shop-2026-12-28T03-00-00.000-age.log',
			'site-shop.log',
			'site-young.log'
		]);
		const { rows } = await readVisits('shop', { limit: 10 }, { dir });
		expect(rows.map((r) => r.uri)).toEqual(['/after', '/new', '/old']);
	});

	it('leaves the hole of a file that was emptied before out of the copy', async () => {
		await put('waf.log', '\0'.repeat(300_000) + visit(40));
		expect((await ageLogs(dir, NOW)).turned).toBe(1);
		const copy = (await readdir(dir)).find((n) => n.includes('-age'))!;
		expect(await readFile(join(dir, copy), 'utf8')).toBe(visit(40));
		// nothing but the hole: there is nothing to put aside
		await put('access.log', '\0'.repeat(300_000));
		expect((await ageLogs(dir, NOW)).turned).toBe(0);
	});

	it('removes the copies past their time, whoever made them, and nothing else', async () => {
		await put('site-shop-2026-12-10T01-00-00.000-size.log.gz', 'x');
		await put('access-2026-12-01T01-00-00.000.log', 'x');
		await put('site-shop-2026-12-25T01-00-00.000-size.log', 'x');
		await put('site-2026-12-01.log', visit(1));
		await put('notes-2026-12-01T01-00-00.000.log', 'x');
		expect(await ageLogs(dir, NOW)).toEqual({ turned: 0, removed: 2, failed: [] });
		expect((await readdir(dir)).sort()).toEqual([
			'notes-2026-12-01T01-00-00.000.log',
			'site-2026-12-01.log',
			'site-shop-2026-12-25T01-00-00.000-size.log'
		]);
	});

	it('follows no link, names what it could not do, and is quiet where there is no folder', async () => {
		await mkdir(join(dir, 'elsewhere'));
		await writeFile(join(dir, 'elsewhere', 'x'), visit(90));
		await symlink(join(dir, 'elsewhere', 'x'), join(dir, 'site-shop.log'));
		const r = await ageLogs(dir, NOW);
		expect(r.turned).toBe(0);
		expect(r.failed).toHaveLength(1);
		expect(r.failed[0]).toContain('site-shop.log');
		expect(await readFile(join(dir, 'elsewhere', 'x'), 'utf8')).toBe(visit(90));
		expect(await ageLogs(join(dir, 'none'), NOW)).toEqual({ turned: 0, removed: 0, failed: [] });
	});
});
