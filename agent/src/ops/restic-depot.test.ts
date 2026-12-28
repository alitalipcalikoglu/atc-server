import { describe, expect, it } from 'vitest';
import { resticRepo, type ResticRepo } from '../../../src/lib/shared/agent/ops.ts';
import { refusesDeleting } from './restic-depot.ts';
import { repoEnv } from './restic-run.ts';

const depot = (over: Record<string, unknown> = {}) =>
	resticRepo.parse({
		kind: 'rest',
		url: 'https://depo.example.com/web1/',
		user: 'web1',
		secret: 'p@ss:word',
		password: 'x'.repeat(12),
		...over
	}) as Extract<ResticRepo, { kind: 'rest' }>;

/** A backup server that answers a deletion of a lock and of data with these. */
const server = (lock: number, data: number, asked: [string, RequestInit][] = []) =>
	((url: string, init: RequestInit) => {
		asked.push([url, init]);
		return Promise.resolve(new Response(null, { status: url.includes('/locks/') ? lock : data }));
	}) as typeof fetch;

describe('a backup server', () => {
	it('is undeletable when it refuses to remove data and still lets go of locks', async () => {
		const asked: [string, RequestInit][] = [];
		expect(await refusesDeleting(depot(), server(200, 403, asked))).toBe(true);
		// asked for files that cannot be there
		for (const [url, init] of asked) {
			expect(url).toMatch(/^https:\/\/depo\.example\.com\/web1\/(locks|data)\/[0-9a-f]{64}$/);
			expect(init.method).toBe('DELETE');
		}
		expect(await refusesDeleting(depot(), server(200, 200))).toBe(false);
	});

	it('is not taken for one when everything is refused, or when it is something else', async () => {
		await expect(refusesDeleting(depot(), server(403, 403))).rejects.toMatchObject({
			code: 'conflict'
		});
		await expect(refusesDeleting(depot(), server(308, 308))).rejects.toMatchObject({
			code: 'conflict'
		});
		await expect(refusesDeleting(depot(), server(401, 401))).rejects.toThrow(
			'refused the user or password'
		);
	});

	it('gets its user and password beside the address, never in it', () => {
		const run = repoEnv(depot());
		expect(run.repository).toBe('rest:https://depo.example.com/web1/');
		expect(run.env).toEqual({ RESTIC_REST_USERNAME: 'web1', RESTIC_REST_PASSWORD: 'p@ss:word' });
		const ok = (over: Record<string, unknown>) =>
			resticRepo.safeParse({ ...depot(), ...over }).success;
		expect(ok({ url: 'https://a:b@depo.example.com/' })).toBe(false);
		expect(ok({ url: 'file:///srv' })).toBe(false);
		expect(ok({ url: 'https://depo.example.com/?x=1' })).toBe(false);
		// what lies on another machine is always encrypted
		expect(ok({ password: '' })).toBe(false);
	});
});
