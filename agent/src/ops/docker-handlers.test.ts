// regression: the handlers of the containers, images, volumes and networks ran in no test of
// their own; only their helpers did. Here each is called as the panel calls it, against an engine
// that answers from a script and writes down what it was asked.
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

type Asked = { method: string; path: string; query: Record<string, string>; body: unknown };
type Answer = { status?: number; body?: unknown } | Error;
const engine = vi.hoisted(() => ({
	asked: [] as Asked[],
	answers: [] as [string, RegExp, Answer][]
}));
vi.mock('./docker-engine.ts', async (actual) => ({
	...(await actual<typeof import('./docker-engine.ts')>()),
	// eslint-disable-next-line @typescript-eslint/require-await -- the engine's call is a promise
	api: async (method: string, path: string, body?: unknown) => {
		const [plain = '', search = ''] = path.split('?');
		engine.asked.push({
			method,
			path: plain,
			query: Object.fromEntries(new URLSearchParams(search)),
			body
		});
		const at = engine.answers.findIndex(([m, p]) => m === method && p.test(plain));
		const hit = at < 0 ? undefined : engine.answers[at]?.[2];
		// an answer is given once: the next question of the same kind gets the next one
		if (at >= 0) engine.answers.splice(at, 1);
		if (hit instanceof Error) throw hit;
		return { status: hit?.status ?? 200, body: JSON.stringify(hit?.body ?? {}), headers: {} };
	}
}));

const { callOp } = await import('./op-call.ts');
await import('./docker-containers.ts');
await import('./docker-images.ts');
await import('./docker-prune.ts');
await import('./docker-networks.ts');

const answer = (method: string, path: RegExp, a: Answer) => engine.answers.push([method, path, a]);
const asked = () => engine.asked.map((a) => `${a.method} ${a.path}`);
const engineSays = (status: number, code: AgentError['code'], message: string) =>
	new AgentError(code, message, { status });
const ID = 'a'.repeat(64);

beforeEach(() => {
	engine.asked = [];
	engine.answers = [];
});

describe('container actions', () => {
	// regression: a container that ends with a code of failure when it is stopped was told as crashed
	it('says whether somebody asked for the end of a container', async () => {
		answer('GET', /\/web\/json$/, { body: { State: { Status: 'running' } } });
		answer('GET', /^\/events$/, { body: { Type: 'container', Action: 'kill' } });
		await expect(callOp('docker.container.stopAsked', { id: 'web' })).resolves.toEqual({
			asked: true
		});
		const { query } = engine.asked.at(-1)!;
		expect(JSON.parse(query.filters!)).toEqual({ container: ['web'], event: ['kill', 'stop'] });
		// without an end the engine would go on sending what happens from now on
		expect(Number(query.until) - Number(query.since)).toBe(600);
		await expect(callOp('docker.container.stopAsked', { id: 'web' })).resolves.toEqual({
			asked: false
		});
	});

	// regression: one that was stopped by hand while the panel was off is judged by the time it ended
	it('looks for that wish before the end of the container, not before now', async () => {
		const ended = Math.floor(Date.now() / 1000) - 3 * 3600;
		const State = { Status: 'exited', FinishedAt: new Date(ended * 1000).toISOString() };
		answer('GET', /\/web\/json$/, { body: { State } });
		await callOp('docker.container.stopAsked', { id: 'web' });
		expect(Number(engine.asked.at(-1)!.query.since)).toBe(ended - 600);
	});

	// regression: cancelled during the stop, the engine carried it through and nobody started it again
	it('starts a container again whose restart was cancelled at the stop', async () => {
		const notes = mkdtempSync(join(tmpdir(), 'atc-notes-'));
		vi.stubEnv('ATC_RESTART_NOTES', notes);
		answer('POST', /\/stop$/, new AgentError('cancelled', 'cancelled'));
		await expect(
			callOp('docker.container.action', { id: 'web', action: 'restart', timeoutSec: 1 })
		).rejects.toMatchObject({ code: 'cancelled' });
		expect(asked().slice(-1)).toEqual(['POST /containers/web/start']);
		vi.unstubAllEnvs();
		rmSync(notes, { recursive: true });
	});

	it('removes with force and keeps the volumes', async () => {
		await expect(
			callOp('docker.container.action', { id: ID, action: 'remove', timeoutSec: 10 })
		).resolves.toEqual({ ok: true });
		expect(engine.asked).toMatchObject([
			{ method: 'DELETE', path: `/containers/${ID}`, query: { v: 'false', force: 'true' } }
		]);
	});

	it('stops with the time it was given, and kills without one', async () => {
		await callOp('docker.container.action', { id: ID, action: 'stop', timeoutSec: 25 });
		await callOp('docker.container.action', { id: ID, action: 'kill', timeoutSec: 10 });
		expect(engine.asked).toMatchObject([
			{ method: 'POST', path: `/containers/${ID}/stop`, query: { t: '25' } },
			{ method: 'POST', path: `/containers/${ID}/kill`, query: {} }
		]);
	});

	it('takes "already so" for done, and hands every other refusal on', async () => {
		answer('POST', /\/start$/, engineSays(304, 'exec_failed', 'not modified'));
		await expect(
			callOp('docker.container.action', { id: ID, action: 'start', timeoutSec: 10 })
		).resolves.toEqual({ ok: true });
		answer('POST', /\/start$/, engineSays(500, 'exec_failed', 'driver failed'));
		await expect(
			callOp('docker.container.action', { id: ID, action: 'start', timeoutSec: 10 })
		).rejects.toMatchObject({ code: 'exec_failed', message: 'driver failed' });
		answer('DELETE', /./, engineSays(404, 'not_found', 'no such container'));
		await expect(
			callOp('docker.container.action', { id: ID, action: 'remove', timeoutSec: 10 })
		).rejects.toMatchObject({ code: 'not_found' });
	});

	// security review of 1.68.11: only the restart of a whole stack looked at its mounts, and only at
	// the bind mounts
	it('starts no container of a stack whose mount has come to lead out of its folder', async () => {
		const top = realpathSync(mkdtempSync(join(tmpdir(), 'atc-stray-')));
		try {
			const dir = join(top, 'stacks/shop');
			mkdirSync(join(dir, 'data'), { recursive: true });
			symlinkSync('/etc', join(dir, 'conf'));
			const is = (mounts: unknown[], at = dir) => ({
				body: {
					Mounts: mounts,
					Config: {
						Labels: {
							'com.docker.compose.project': 'shop',
							'com.docker.compose.project.working_dir': at
						}
					}
				}
			});
			const act = (action: string, more = {}) =>
				callOp('docker.container.action', { id: ID, action, timeoutSec: 10, ...more } as never);
			const bind = { Type: 'bind', Source: join(dir, 'conf') };
			for (const [action, more] of [
				['start', {}],
				['restart', {}],
				['stop', { comesBack: true }]
			] as const) {
				engine.asked = [];
				answer('GET', /json$/, is([bind]));
				await expect(act(action, more)).rejects.toMatchObject({ code: 'forbidden' });
				expect(asked()).toEqual([`GET /containers/${ID}/json`]);
			}
			// a named volume that stands for a folder of the stack
			answer('GET', /json$/, is([{ Type: 'volume', Name: 'v', Source: '/var/lib/docker/v' }]));
			answer('GET', /^\/volumes\/v$/, {
				body: { Driver: 'local', Options: { type: 'none', o: 'bind', device: join(dir, 'conf') } }
			});
			await expect(act('start')).rejects.toMatchObject({ code: 'forbidden' });
			// put there while it was stopping
			engine.asked = [];
			answer('GET', /json$/, is([]));
			answer('GET', /json$/, is([bind]));
			await expect(act('restart')).rejects.toMatchObject({ code: 'forbidden' });
			expect(asked().filter((a) => a.startsWith('POST'))).toEqual([`POST /containers/${ID}/stop`]);
			// a folder that is one, a plain stop, and a project the panel did not start
			answer('GET', /json$/, is([{ Type: 'bind', Source: join(dir, 'data') }]));
			await expect(act('start')).resolves.toEqual({ ok: true });
			await expect(act('stop')).resolves.toEqual({ ok: true });
			answer('GET', /json$/, is([bind], '/home/ops/shop'));
			await expect(act('start')).resolves.toEqual({ ok: true });
		} finally {
			rmSync(top, { recursive: true, force: true });
		}
	});

	// regression: a container run with --rm is deleted by its stop, and no start brought it back
	it('does not stop for a while what Docker deletes when it ends', async () => {
		const once = { body: { HostConfig: { AutoRemove: true }, State: { Running: true } } };
		for (const more of [{ action: 'restart' }, { action: 'stop', comesBack: true }] as const) {
			engine.asked = [];
			answer('GET', /json$/, once);
			await expect(
				callOp('docker.container.action', { id: ID, timeoutSec: 10, ...more })
			).rejects.toMatchObject({ code: 'conflict', detail: { reason: 'auto_remove' } });
			expect(asked()).toEqual([`GET /containers/${ID}/json`]);
		}
		// nothing is stopped by a start of one that runs
		answer('GET', /json$/, once);
		await expect(
			callOp('docker.container.action', { id: ID, action: 'start', timeoutSec: 10 })
		).resolves.toEqual({ ok: true });
	});

	it('forgets the cut restart of what is stopped by its id and was restarted by its name', async () => {
		const notes = mkdtempSync(join(tmpdir(), 'atc-notes-'));
		vi.stubEnv('ATC_RESTART_NOTES', notes);
		try {
			const note = { kind: 'container', id: 'shop-db', at: Date.now() };
			writeFileSync(join(notes, 'a'), JSON.stringify(note));
			writeFileSync(join(notes, 'b'), JSON.stringify({ ...note, id: 'other' }));
			answer('GET', /json$/, { body: { Id: ID, Name: '/shop-db' } });
			await callOp('docker.container.action', { id: ID, action: 'stop', timeoutSec: 10 });
			expect(readdirSync(notes)).toEqual(['b']);
		} finally {
			vi.unstubAllEnvs();
			rmSync(notes, { recursive: true, force: true });
		}
	});

	it('renames under the new name, and a name that is taken is the engine’s refusal', async () => {
		await callOp('docker.container.rename', { id: ID, name: 'web-2' });
		expect(engine.asked[0]).toMatchObject({
			path: `/containers/${ID}/rename`,
			query: { name: 'web-2' }
		});
		answer('POST', /\/rename$/, engineSays(409, 'conflict', 'name is in use'));
		await expect(
			callOp('docker.container.rename', { id: ID, name: 'web-2' })
		).rejects.toMatchObject({ code: 'conflict' });
	});

	it('refuses an id that could be a path of the engine', async () => {
		// the table of operations refuses it before any handler runs
		await expect(
			callOp('docker.container.action', { id: '../images', action: 'remove', timeoutSec: 10 })
		).rejects.toThrow();
		expect(engine.asked).toEqual([]);
	});
});

describe('images and volumes', () => {
	it('removes an image without force: one in use stays, and the panel hears why', async () => {
		await callOp('docker.image.remove', { id: 'nginx:1' });
		expect(engine.asked[0]).toMatchObject({
			method: 'DELETE',
			path: '/images/nginx%3A1',
			query: { force: 'false' }
		});
		answer('DELETE', /^\/images\//, engineSays(409, 'conflict', 'image is being used'));
		await expect(callOp('docker.image.remove', { id: 'nginx:1' })).rejects.toMatchObject({
			code: 'conflict',
			message: 'image is being used'
		});
	});

	it('lists volumes with whether a container holds them, without asking per container', async () => {
		answer('GET', /^\/volumes$/, {
			body: {
				Volumes: [
					{ Name: 'data', Driver: 'local', Mountpoint: '/v/data', Options: { type: 'nfs' } },
					{ Name: 'spare', Driver: 'local', Mountpoint: '/v/spare', Labels: null }
				]
			}
		});
		answer('GET', /^\/containers\/json$/, {
			body: [{ Id: ID, Names: ['/db'], Mounts: [{ Type: 'volume', Name: 'data' }] }]
		});
		const { volumes } = await callOp('docker.volumes', {});
		expect(volumes).toMatchObject([
			{ name: 'data', inUse: true, options: { type: 'nfs' } },
			{ name: 'spare', inUse: false, labels: {} }
		]);
		expect(asked()).toEqual(['GET /volumes', 'GET /containers/json']);
	});

	it('an engine without volumes answers an empty list', async () => {
		answer('GET', /^\/volumes$/, { body: { Volumes: null } });
		answer('GET', /^\/containers\/json$/, { body: [] });
		await expect(callOp('docker.volumes', {})).resolves.toEqual({ volumes: [] });
	});

	it('makes and removes a volume', async () => {
		answer('POST', /^\/volumes\/create$/, { body: { Name: 'data' } });
		await expect(callOp('docker.volume.create', { name: 'data' })).resolves.toEqual({
			ok: true,
			name: 'data'
		});
		expect(engine.asked[0]?.body).toEqual({ Name: 'data', Driver: 'local' });
		answer('POST', /^\/volumes\/create$/, { body: { Name: 'shop_data' } });
		await callOp('docker.volume.create', { name: 'shop_data', stack: 'shop' });
		expect(engine.asked[1]?.body).toEqual({
			Name: 'shop_data',
			Driver: 'local',
			Labels: { 'com.docker.compose.project': 'shop', 'com.docker.compose.volume': 'data' }
		});
		answer('DELETE', /^\/volumes\//, engineSays(409, 'conflict', 'volume is in use'));
		await expect(callOp('docker.volume.remove', { name: 'data' })).rejects.toMatchObject({
			code: 'conflict'
		});
	});

	it('cleans up: stopped containers but the panel’s databases, and counts what went', async () => {
		const box = (n: string, State: string, more = {}) => ({
			Id: n.repeat(64),
			State,
			SizeRw: 1024,
			...more
		});
		answer('GET', /^\/containers\/json$/, {
			body: [
				box('a', 'exited'),
				box('b', 'exited'),
				box('c', 'running'),
				box('d', 'exited', { Labels: { 'atc.database': 'shop' } }),
				// stopped since the owner looked
				box('e', 'exited')
			]
		});
		answer('DELETE', /^\/containers\/a+$/, { body: '' });
		answer('DELETE', /^\/containers\/b+$/, engineSays(409, 'conflict', 'removal in progress'));
		const names = ['a', 'b', 'c', 'd'].map((n) => n.repeat(12));
		await expect(callOp('docker.prune', { what: 'containers', names })).resolves.toEqual({
			ok: true,
			reclaimedBytes: 1024,
			deleted: 1,
			failed: [
				{ name: 'b'.repeat(12), reason: expect.stringContaining('removal in progress') as string }
			]
		});
	});

	// regression: the engine's own clean-up took every unused image, one that came after the look too
	it('removes the images named and still unused, one by one', async () => {
		const id = (n: string) => `sha256:${n.repeat(64)}`;
		const image = (n: string, ...RepoTags: string[]) => ({ Id: id(n), RepoTags });
		const use = { body: [{ Id: 'x', ImageID: id('b') }] };
		for (let i = 0; i < 4; i++) answer('GET', /^\/containers\/json$/, use);
		const list = {
			body: [
				image('a', 'old/app:1'),
				image('b', 'in/use:1'),
				image('c', 'other/name:1', 'more/name:1'),
				image('d', 'localhost/atc-build/blog:20261228-101500'),
				image('e', 'late/one:1'),
				image('f', 'stuck/one:1')
			]
		};
		for (let i = 0; i < 3; i++) answer('GET', /^\/images\/json$/, list);
		answer('GET', /^\/system\/df$/, { body: { LayersSize: 1000 } });
		answer('GET', /^\/system\/df$/, { body: { LayersSize: 900 } });
		answer('DELETE', /^\/images\/sha256(:|%3A)c+$/, engineSays(409, 'conflict', 'must be forced'));
		const broken = engineSays(500, 'exec_failed', 'disk error');
		for (let i = 0; i < 2; i++) answer('DELETE', /^\/images\/sha256(:|%3A)f+$/, broken);
		for (const name of ['other', 'more'])
			answer('GET', new RegExp(`^/images/${name}/`), { body: { Id: id('c') } });
		const names = ['a', 'b', 'c', 'd', 'f'].map((n) => n.repeat(12));
		await expect(callOp('docker.prune', { what: 'unusedImages', names })).resolves.toEqual({
			ok: true,
			reclaimedBytes: 100,
			deleted: 2,
			failed: [{ name: 'stuck/one:1', reason: expect.stringContaining('disk error') as string }]
		});
		const gone = engine.asked.filter((a) => a.method === 'DELETE').map((a) => a.path);
		expect(gone.map((path) => decodeURIComponent(path))).toEqual([
			`/images/${id('a')}`,
			`/images/${id('c')}`,
			'/images/other/name:1',
			'/images/more/name:1',
			`/images/${id('f')}`,
			`/images/${id('f')}`
		]);
		// untagged ones only, and nothing at all without names
		engine.asked.length = 0;
		await callOp('docker.prune', { what: 'images', names });
		await callOp('docker.prune', { what: 'unusedImages' });
		expect(engine.asked.filter((a) => a.method !== 'GET')).toEqual([]);
	});

	// regression: a name was taken off whatever image had it by then, also a new one
	it('leaves a name that stands for another image since the list was read', async () => {
		const id = (n: string) => `sha256:${n.repeat(64)}`;
		const tags = ['gone/app:1', 'mine/app:1', 'moved/app:1'];
		answer('GET', /^\/images\/json$/, { body: [{ Id: id('a'), RepoTags: tags }] });
		for (let i = 0; i < 2; i++) {
			answer('GET', /^\/containers\/json$/, { body: [] });
			answer('DELETE', /^\/images\/sha256/, engineSays(409, 'conflict', 'must be forced'));
		}
		answer('GET', /^\/images\/gone\//, engineSays(404, 'not_found', 'no such image'));
		answer('GET', /^\/images\/mine\//, { body: { Id: id('a') } });
		answer('GET', /^\/images\/moved\//, { body: { Id: id('b') } });
		const names = ['a'.repeat(12)];
		await expect(callOp('docker.prune', { what: 'unusedImages', names })).resolves.toMatchObject({
			deleted: 0,
			failed: [{ reason: expect.stringContaining('moved/app:1: another image') as string }]
		});
		const gone = engine.asked.filter((a) => a.method === 'DELETE').map((a) => a.path);
		expect(gone.map((p) => decodeURIComponent(p)).slice(1)).toEqual(['/images/mine/app:1']);
	});

	it('counts the build cache nothing uses', async () => {
		answer('GET', /^\/system\/df$/, {
			body: {
				BuildCache: [
					{ Size: 100, InUse: false },
					{ Size: 50, InUse: true },
					{ Size: -1 },
					{ Size: 70, Shared: true }
				]
			}
		});
		await expect(callOp('docker.buildCache', {})).resolves.toEqual({ count: 3, bytes: 100 });
		// regression: without `all` the engine leaves what images share, and the clean-up never ended
		answer('POST', /^\/build\/prune$/, { body: { CachesDeleted: ['a'], SpaceReclaimed: 100 } });
		await callOp('docker.prune', { what: 'buildCache' });
		expect(engine.asked[1]?.query.all).toBe('true');
	});
});

describe('networks', () => {
	it('makes a network of the panel bound to the server itself', async () => {
		answer('POST', /^\/networks\/create$/, { body: { Id: 'f'.repeat(64) } });
		await expect(
			callOp('docker.network.create', { name: 'shop', internal: true })
		).resolves.toEqual({ ok: true, id: 'f'.repeat(12) });
		expect(engine.asked[0]?.body).toMatchObject({
			Name: 'shop',
			Internal: true,
			Options: { 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' },
			Labels: { 'atc.managed': 'true' }
		});
	});

	it('never makes, removes or changes Docker’s own networks or the panel’s', async () => {
		await expect(
			callOp('docker.network.create', { name: 'bridge', internal: false })
		).rejects.toMatchObject({ code: 'conflict' });
		for (const name of ['host', 'atc']) {
			await expect(callOp('docker.network.remove', { name })).rejects.toMatchObject({
				code: 'forbidden'
			});
			await expect(
				callOp('docker.network.update', { name, newName: 'x', internal: false })
			).rejects.toMatchObject({
				code: 'forbidden'
			});
		}
		expect(engine.asked).toEqual([]);
	});

	it('finds a network that is there and makes one that is not', async () => {
		answer('GET', /^\/networks\/shop$/, { body: { Id: 'e'.repeat(64) } });
		await expect(callOp('docker.network.ensure', { name: 'shop' })).resolves.toEqual({
			ok: true,
			id: 'e'.repeat(12),
			created: false
		});
		answer('GET', /^\/networks\/shop$/, engineSays(404, 'not_found', 'no such network'));
		answer('POST', /^\/networks\/create$/, { body: { Id: 'd'.repeat(64) } });
		await expect(callOp('docker.network.ensure', { name: 'shop' })).resolves.toMatchObject({
			created: true
		});
		// an engine that does not answer is not "no such network"
		answer('GET', /^\/networks\/shop$/, engineSays(500, 'exec_failed', 'engine is down'));
		await expect(callOp('docker.network.ensure', { name: 'shop' })).rejects.toMatchObject({
			code: 'exec_failed'
		});
	});

	it('changes no network that has containers, and takes no name that is in use', async () => {
		// regression: the engine names no stopped container as a user of a network. One that only such
		// a container used was removed, and the container never started again
		answer('GET', /^\/networks$/, {
			body: [
				{ Id: 'e'.repeat(64), Name: 'shop', Driver: 'bridge', Scope: 'local', Containers: {} },
				{ Id: 'f'.repeat(64), Name: 'free', Driver: 'bridge', Scope: 'local' }
			]
		});
		const used = {
			body: [
				{
					...{ Id: ID, Names: ['/web'], Image: 'x', State: 'exited', Status: 'Exited', Created: 1 },
					NetworkSettings: { Networks: { shop: { IPAddress: '' } } }
				}
			]
		};
		answer('GET', /^\/containers\/json$/, used);
		answer('GET', /^\/networks\/shop$/, { body: { Name: 'shop', Containers: {} } });
		await expect(callOp('docker.networks', { containers: true })).resolves.toMatchObject({
			networks: [
				{ name: 'free', containers: [] },
				{ name: 'shop', containers: ['web'] }
			]
		});
		expect(engine.asked.at(-1)?.query.all).toBe('true');
		const taken = { code: 'conflict', message: 'shop has containers attached: web' };
		answer('GET', /^\/containers\/json$/, used);
		await expect(
			callOp('docker.network.update', { name: 'shop', internal: true })
		).rejects.toMatchObject(taken);
		answer('GET', /^\/containers\/json$/, used);
		await expect(callOp('docker.network.remove', { name: 'shop' })).rejects.toMatchObject(taken);
		answer('GET', /^\/networks\/shop$/, { body: { Name: 'shop', Containers: {} } });
		answer('GET', /^\/containers\/json$/, { body: [] });
		answer('GET', /^\/networks\/store$/, { body: { Name: 'store' } });
		await expect(
			callOp('docker.network.update', { name: 'shop', newName: 'store', internal: false })
		).rejects.toMatchObject({ code: 'conflict', message: 'store already exists' });
		expect(asked().filter((a) => a.startsWith('DELETE'))).toEqual([]);
	});

	it('puts the old network back when the new one is refused', async () => {
		answer('GET', /^\/containers\/json$/, { body: [] });
		answer('GET', /^\/networks\/shop$/, {
			body: { Name: 'shop', Driver: 'bridge', Containers: {} }
		});
		answer('GET', /^\/networks\/store$/, engineSays(404, 'not_found', 'no such network'));
		answer('POST', /^\/networks\/create$/, engineSays(500, 'exec_failed', 'pool overlaps'));
		// afterwards neither name is there
		answer('GET', /^\/networks\/store$/, engineSays(404, 'not_found', 'no such network'));
		answer('GET', /^\/networks\/shop$/, engineSays(404, 'not_found', 'no such network'));
		answer('POST', /^\/networks\/create$/, { body: { Id: 'c'.repeat(64) } });
		await expect(
			callOp('docker.network.update', { name: 'shop', newName: 'store', internal: false })
		).rejects.toMatchObject({ message: 'pool overlaps' });
		const made = engine.asked.filter((a) => a.path === '/networks/create');
		expect(made).toHaveLength(2);
		expect(made[1]?.body).toMatchObject({ Name: 'shop' });
	});
});
