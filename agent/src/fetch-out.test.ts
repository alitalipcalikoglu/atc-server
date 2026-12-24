// audit 2026-12-23: with the network down the installs of Node, restic and rclone and the list of
// tags said "internal error" and nothing else
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fetchOut, fetchReason } from './fetch-out.ts';

const failing = (cause: unknown) => () =>
	Promise.reject(Object.assign(new TypeError('fetch failed'), { cause }));

describe('a request of the agent to the outside', () => {
	it('says which server could not be reached and why', async () => {
		const refused = Object.assign(new Error('connect ECONNREFUSED 1.2.3.4:443'), {
			code: 'ECONNREFUSED'
		});
		await expect(
			fetchOut('https://nodejs.org/dist/index.json', {}, failing(refused) as typeof fetch)
		).rejects.toMatchObject({
			code: 'exec_failed',
			message: 'nodejs.org could not be reached: ECONNREFUSED',
			detail: { host: 'nodejs.org', reason: 'ECONNREFUSED' }
		});
		const unknown = Object.assign(new Error('getaddrinfo ENOTFOUND x.test'), { code: 'ENOTFOUND' });
		expect(fetchReason(Object.assign(new TypeError('fetch failed'), { cause: unknown }))).toBe(
			'ENOTFOUND'
		);
		expect(
			fetchReason(
				Object.assign(new TypeError('fetch failed'), {
					cause: new AggregateError([refused, unknown], '')
				})
			)
		).toBe('ECONNREFUSED');
		expect(fetchReason(new TypeError('fetch failed'))).toBe('fetch failed');
	});

	it('tells a stop and a timeout from a failure', async () => {
		const stopped = new AbortController();
		stopped.abort();
		await expect(
			fetchOut('http://127.0.0.1:9/x', { signal: stopped.signal })
		).rejects.toMatchObject({ code: 'cancelled' });
		const late = () => Promise.reject(new DOMException('timed out', 'TimeoutError'));
		await expect(fetchOut('https://a.test/x', {}, late as typeof fetch)).rejects.toMatchObject({
			code: 'timeout'
		});
	});

	it('is the only place the agent calls fetch', () => {
		const files = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
				e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]
			);
		const here = new URL('.', import.meta.url).pathname;
		const own = files(here)
			.filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('fetch-out.ts'))
			.filter((f) => /(?<![\w.])fetch\(/.test(readFileSync(f, 'utf8')));
		expect(own.map((f) => f.slice(here.length))).toEqual([]);
	});
});
