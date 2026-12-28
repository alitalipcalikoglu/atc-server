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
const server = (
	lock: number,
	data: number,
	{ asked = [], more = {} }: { asked?: [string, RequestInit][]; more?: Record<string, number> } = {}
) =>
	((url: string, init: RequestInit) => {
		asked.push([url, init]);
		const path = url.slice('https://depo.example.com/web1/'.length);
		const own = more[`${init.method} ${path.split('/')[0]}`];
		const status =
			own ?? (init.method === 'DELETE' ? (path.startsWith('locks/') ? lock : data) : data);
		return Promise.resolve(new Response(status === 200 ? 'the config' : null, { status }));
	}) as typeof fetch;

describe('a backup server', () => {
	it('is undeletable when it refuses to remove anything and still lets go of locks', async () => {
		const asked: [string, RequestInit][] = [];
		const more = { 'GET config': 200, 'POST config': 403 };
		expect(await refusesDeleting(depot(), server(200, 403, { asked, more }))).toBe(true);
		const deleted = asked.filter(([, init]) => init.method === 'DELETE').map(([url]) => url);
		// asked for files that cannot be there, and never for the config
		for (const url of deleted)
			expect(url).toMatch(
				/^https:\/\/depo\.example\.com\/web1\/(locks|data|index|snapshots|keys)\/[0-9a-f]{64}$/
			);
		expect(deleted).toHaveLength(5);
		// what is sent over it is what it holds
		const sent = asked.find(([, init]) => init.method === 'POST')![1].body as ArrayBuffer;
		expect(Buffer.from(sent).toString()).toBe('the config');
		expect(await refusesDeleting(depot(), server(200, 200))).toBe(false);
	});

	// regression: only the data was asked about; without its keys or snapshots a backup is lost too
	it('is none when any part of a backup may be removed or replaced', async () => {
		for (const kind of ['index', 'snapshots', 'keys'])
			expect(
				await refusesDeleting(depot(), server(200, 403, { more: { [`DELETE ${kind}`]: 200 } })),
				kind
			).toBe(false);
		const replaced = { 'GET config': 200, 'POST config': 200 };
		expect(await refusesDeleting(depot(), server(200, 403, { more: replaced }))).toBe(false);
		// a repository that is not there yet
		const empty = { 'GET config': 404 };
		expect(await refusesDeleting(depot(), server(200, 403, { more: empty }))).toBe(true);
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
