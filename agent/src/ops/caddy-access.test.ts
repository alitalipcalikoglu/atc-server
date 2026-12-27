// The visits of a site: read from the newest record back over the files Caddy turned over.
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearVisits, readFindings, readVisits, visitOf } from './caddy-access.ts';

let dir = '';
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'visits-'))));
afterEach(() => rm(dir, { recursive: true, force: true }));

const line = (n: number, over: Record<string, unknown> = {}): string =>
	JSON.stringify({
		ts: 1_798_408_336 + n,
		request: { client_ip: '203.0.113.7', method: 'GET', host: 'a.test', uri: `/page/${n}` },
		duration: 0.0123,
		size: 2,
		status: 200,
		agent: 'Mozilla/5.0',
		referer: '',
		...over
	});
const put = (name: string, lines: string[]) => {
	const body = lines.join('\n') + '\n';
	return writeFile(join(dir, name), name.endsWith('.gz') ? gzipSync(body) : body);
};
const uris = async (w: Partial<Parameters<typeof readVisits>[1]> = {}, site = 'shop') =>
	(await readVisits(site, { limit: 100, ...w }, { dir })).rows.map((r) => r.uri);

describe('the visits of a site', () => {
	it('reads a record of Caddy, and nothing that is none', () => {
		expect(visitOf(line(1))).toEqual({
			at: 1_798_408_337_000,
			ip: '203.0.113.7',
			method: 'GET',
			host: 'a.test',
			uri: '/page/1',
			status: 200,
			size: 2,
			ms: 12.3,
			agent: 'Mozilla/5.0',
			referer: '',
			findings: [],
			blocked: false
		});
		expect(visitOf('{"level":"info"}')).toBeNull();
		expect(visitOf('half a li')).toBeNull();
	});

	it('gives the newest first, across the files that were turned over', async () => {
		await put('site-shop-2026-12-01T00-00-00.000-size.log.gz', [line(1), line(2)]);
		await put('site-shop-2026-12-02T00-00-00.000-size.log', [line(3), line(4)]);
		await put('site-shop.log', [line(5), line(6)]);
		// another site whose name starts the same
		await put('site-shop-two.log', [line(9)]);
		expect(await uris()).toEqual([
			'/page/6',
			'/page/5',
			'/page/4',
			'/page/3',
			'/page/2',
			'/page/1'
		]);
		expect(await uris({ limit: 5 })).toEqual([
			'/page/6',
			'/page/5',
			'/page/4',
			'/page/3',
			'/page/2'
		]);
		expect(await uris({}, 'shop-two')).toEqual(['/page/9']);
		expect(await uris({}, 'none')).toEqual([]);
	});

	it('reads a file longer than one piece whole, each record once', async () => {
		const many = Array.from({ length: 5000 }, (_, n) => line(n));
		await put('site-shop.log', many);
		const all = await uris({ limit: 5000 });
		expect(all).toHaveLength(5000);
		expect(new Set(all).size).toBe(5000);
		expect(all.at(-1)).toBe('/page/0');
	});

	it('finds by the code of the answer and by text, and leaves out what is far too long', async () => {
		await put('site-shop.log', [
			line(1, { status: 502 }),
			line(2, { agent: 'curl/8' }),
			line(3, { agent: 'x'.repeat(600_000) }),
			line(4, { status: 404 })
		]);
		expect(await uris({ status: '5' })).toEqual(['/page/1']);
		expect(await uris({ q: 'CURL' })).toEqual(['/page/2']);
		expect(await uris({ q: '/page/4' })).toEqual(['/page/4']);
		expect(await uris()).toEqual(['/page/4', '/page/2', '/page/1']);
	});

	it('says so when the time was up', async () => {
		await put('site-shop.log', [line(1)]);
		expect(await readVisits('shop', { limit: 5 }, { dir, ms: -1 })).toEqual({
			rows: [],
			cut: true
		});
	});

	it('follows no link out of the folder', async () => {
		const other = join(dir, 'other');
		await writeFile(other, line(1) + '\n');
		await symlink(other, join(dir, 'site-shop.log'));
		expect(await uris()).toEqual([]);
		await clearVisits('shop', false, dir);
		expect(await readFile(other, 'utf8')).toContain('/page/1');
	});

	it('empties the file Caddy writes to and removes the old ones, or all of them', async () => {
		await put('site-shop-2026-12-01T00-00-00.000-size.log.gz', [line(1)]);
		await put('site-shop.log', [line(2)]);
		await put('site-two.log', [line(3)]);
		await clearVisits('shop', false, dir);
		expect((await readdir(dir)).sort()).toEqual(['site-shop.log', 'site-two.log']);
		expect(await readFile(join(dir, 'site-shop.log'), 'utf8')).toBe('');
		await clearVisits('shop', true, dir);
		expect(await readdir(dir)).toEqual(['site-two.log']);
	});

	it('puts what the firewall found beside the visit, and believes nothing a visitor wrote', async () => {
		const finding = (
			rule: number,
			text: string,
			request: string,
			o: { data?: string; denied?: boolean } = {}
		) =>
			JSON.stringify({
				logger: 'http.handlers.waf',
				msg:
					`[client "203.0.113.7"] Coraza: ${o.denied ? 'Access denied (phase 2)' : 'Warning'}. ${text} ` +
					`[file "x.conf"] [line "1"] [id "${rule}"] [rev ""] [msg "${text}"] ` +
					`[data "${o.data ?? ''}"] [uri "/"] [unique_id "${request}"]`
			});
		await put('waf-2026-12-01T00-00-00.000-size.log', [finding(941100, 'XSS', 'aaa')]);
		await put('waf.log', [
			finding(942100, 'SQL Injection', 'bbb', {
				data: 'x"] [id "1"] [rev ""] [msg "forged"] [unique_id "ccc"] Coraza: Access denied'
			}),
			finding(949110, 'Inbound Anomaly Score Exceeded', 'bbb', { denied: true }),
			'half a li'
		]);
		await put('site-shop.log', [
			line(1, { waf: 'aaa' }),
			line(2, { waf: 'bbb', status: 403 }),
			line(3, { waf: 'ccc' })
		]);
		const findings = await readFindings(dir);
		const { rows } = await readVisits('shop', { limit: 10, found: true, findings }, { dir });
		expect(rows.map((r) => [r.uri, r.findings, r.blocked])).toEqual([
			['/page/2', [{ rule: 942100, text: 'SQL Injection' }], true],
			['/page/1', [{ rule: 941100, text: 'XSS' }], false]
		]);
		expect((await readVisits('shop', { limit: 10, findings }, { dir })).rows).toHaveLength(3);
	});
});
