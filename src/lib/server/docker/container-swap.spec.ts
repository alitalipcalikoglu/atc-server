import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	recoverSwaps,
	removeLeftovers,
	swapContainer,
	tendSwaps,
	type SwapEntry
} from './container-swap.js';
import { type Db } from '#lib/server/db/index.js';
import { withUnnamedVolumes } from './docker.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { testDb } from '#lib/server/db/db-testing.js';

let db: Db;
beforeEach(() => {
	db = testDb();
});

/** Containers by name with their state; renames and actions work on them like the engine does. */
function engine(start: Record<string, string>, mounts: Record<string, string> = {}) {
	const c = new Map(Object.entries(start));
	const removedVolumes: string[] = [];
	/** Containers the engine will not stop or remove (a hung process, a busy disk). */
	const stuck = new Set<string>();
	const down = { now: false };
	const take = (name: string) => {
		const state = c.get(name);
		if (state === undefined) throw new AgentError('not_found', `no such container: ${name}`);
		return state;
	};
	const run = (op: string, p: { id: string; name: string; action: string }) => {
		if (down.now) throw new AgentError('internal', 'agent socket unavailable');
		if (stuck.has(p.id) && (p.action === 'stop' || p.action === 'remove'))
			throw new AgentError('exec_failed', 'container is busy');
		if (op === 'docker.containers')
			return { containers: [...c].map(([name, state]) => ({ name, state })) };
		if (op === 'docker.volume.remove') {
			removedVolumes.push(p.name);
			return {};
		}
		const state = take(p.id);
		if (op === 'docker.container.inspect')
			return {
				state,
				exitCode: state === 'exited' ? 127 : 0,
				mounts: mounts[p.id] ? [{ type: 'volume', source: mounts[p.id], destination: '/d' }] : []
			};
		if (op === 'docker.logs') return { lines: [{ stream: 'err', line: 'exec: not found' }] };
		if (op === 'docker.container.rename') {
			if (c.has(p.name)) throw new Error('name in use');
			c.delete(p.id);
			c.set(p.name, state);
		} else if (p.action === 'remove') c.delete(p.id);
		else c.set(p.id, p.action === 'start' ? 'running' : 'exited');
		return {};
	};
	const call = (op: string, p: never) =>
		new Promise((done) => {
			done(run(op, p));
		});
	return { c, removedVolumes, stuck, down, agent: { call } as never };
}

describe('replacing a container', () => {
	it('leaves only the new one', async () => {
		const { c, agent } = engine({ web: 'running' });
		const create = () => {
			expect([...c.values()]).toEqual(['exited']);
			c.set('web', 'running');
			return Promise.resolve({ id: 'new' });
		};
		await swapContainer(agent, { name: 'web', state: 'running' }, create, () => undefined, { db });
		expect([...c]).toEqual([['web', 'running']]);
	});

	// regression: the old one was removed first, so a refused new one left nothing
	it('runs the old one again when the new one is refused, also half made', async () => {
		for (const halfMade of [false, true]) {
			const { c, agent } = engine({ web: 'running' });
			const create = () => {
				if (halfMade) c.set('web', 'created');
				return Promise.reject(new Error('port is already allocated'));
			};
			await expect(
				swapContainer(agent, { name: 'web', state: 'running' }, create, () => undefined, { db })
			).rejects.toThrow('already allocated');
			expect([...c]).toEqual([['web', 'running']]);
		}
	});

	it('runs the old one again when the new one ends at once, and shows why', async () => {
		const { c, agent } = engine({ web: 'running' });
		const lines: string[] = [];
		const create = () => {
			c.set('web', 'exited');
			return Promise.resolve({ id: 'new' });
		};
		await expect(
			swapContainer(agent, { name: 'web', state: 'running' }, create, (l) => lines.push(l), { db })
		).rejects.toThrow('127');
		expect([...c]).toEqual([['web', 'running']]);
		expect(lines).toContain('exec: not found');
	});

	const noted = (list: SwapEntry[]) => setSetting('container_swaps', list, db);

	// regression: recovery went by name only; a container of the user named like a set-aside one was
	// removed, and an old one was dropped while its replacement did not run
	it('ends what a stop of the panel cut short, and only that', async () => {
		const { c, agent } = engine({
			'web-atc-old-17': 'exited',
			'api-atc-old-17': 'exited',
			api: 'running',
			'job-atc-old-17': 'exited',
			job: 'exited',
			'mine-atc-old-5': 'exited',
			other: 'exited'
		});
		noted([
			{ name: 'web', aside: 'web-atc-old-17', start: true },
			{ name: 'api', aside: 'api-atc-old-17', start: true },
			{ name: 'job', aside: 'job-atc-old-17', start: true }
		]);
		expect(await recoverSwaps(agent, { db })).toBe(3);
		expect(Object.fromEntries(c)).toEqual({
			web: 'running',
			api: 'running',
			job: 'running',
			'mine-atc-old-5': 'exited',
			other: 'exited'
		});
		expect(getSetting('container_swaps', db)).toBeUndefined();
	});

	it('keeps the journal only while a replacement runs', async () => {
		const { c, agent } = engine({ web: 'running' });
		const create = () => {
			expect(getSetting('container_swaps', db)?.map((e) => e.name)).toEqual(['web']);
			c.set('web', 'running');
			return Promise.resolve({ id: 'new' });
		};
		await swapContainer(agent, { name: 'web', state: 'running' }, create, () => undefined, { db });
		expect(getSetting('container_swaps', db)).toBeUndefined();
	});

	const upgrade = { database: 'pg', image: 'postgres:17', volume: 'pg-new', oldVolume: 'pg-old' };

	// both copies run on volumes of the database: they end before it starts on the same files again
	it('undoes a version change whose new container does not run', async () => {
		const { c, agent, removedVolumes } = engine({
			'db-atc-old-17': 'exited',
			'db-atc-upgrade-from': 'running',
			'db-atc-upgrade-to-atc-old-18': 'running'
		});
		noted([
			{ name: 'db', aside: 'db-atc-old-17', start: true, upgrade },
			{ name: 'db-atc-upgrade-to', aside: 'db-atc-upgrade-to-atc-old-18', start: true }
		]);
		const finished: string[] = [];
		await recoverSwaps(agent, { db, finishUpgrade: (u) => void finished.push(u.volume) });
		expect([...c]).toEqual([['db', 'running']]);
		expect(removedVolumes).toEqual(['pg-new']);
		expect(finished).toEqual([]);
	});

	// regression: with the old container already gone and the new one not running, the recovery deleted
	// the new volume and closed the entry, leaving no database container at all
	it('makes the database again on its old volume when both containers are gone', async () => {
		const { c, agent, removedVolumes } = engine({ db: 'exited' }, { db: 'pg-new' });
		noted([{ name: 'db', aside: 'db-atc-old-17', start: true, upgrade }]);
		const rebuilt: string[] = [];
		// the first start cannot make it: everything stays as it is, the admin hears of it
		await recoverSwaps(agent, {
			db,
			rebuild: () => Promise.reject(new Error('image not pulled'))
		});
		expect(removedVolumes).toEqual([]);
		expect(getSetting('container_swaps', db)).toHaveLength(1);
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => e.kind)
		).toEqual(['docker.swap']);
		// the next one makes it again on the old volume, then lets the copy go
		await recoverSwaps(agent, {
			db,
			rebuild: (u) => {
				rebuilt.push(u.oldVolume);
				c.set('db', 'running');
				return Promise.resolve();
			}
		});
		expect(rebuilt).toEqual(['pg-old']);
		expect(removedVolumes).toEqual(['pg-new']);
		expect(getSetting('container_swaps', db)).toBeUndefined();
	});

	// regression: the container ran the new version while the row still named the old volume
	it('finishes a version change whose new container runs on the new volume', async () => {
		const { c, agent, removedVolumes } = engine(
			{ 'db-atc-old-17': 'exited', db: 'running' },
			{ db: 'pg-new' }
		);
		noted([{ name: 'db', aside: 'db-atc-old-17', start: true, upgrade }]);
		const finished: string[] = [];
		await recoverSwaps(agent, { db, finishUpgrade: (u) => void finished.push(u.volume) });
		expect([...c]).toEqual([['db', 'running']]);
		expect(finished).toEqual(['pg-new']);
		expect(removedVolumes).toEqual([]);
		expect(getSetting('container_swaps', db)).toBeUndefined();
	});

	// regression: running on the new volume counted as done, even when the load had stopped short
	// of a database that answers
	it('undoes a version change whose new container runs but does not answer', async () => {
		const { c, agent, removedVolumes } = engine(
			{ 'db-atc-old-17': 'exited', db: 'running' },
			{ db: 'pg-new' }
		);
		noted([{ name: 'db', aside: 'db-atc-old-17', start: true, upgrade }]);
		const finished: string[] = [];
		await recoverSwaps(agent, {
			db,
			finishUpgrade: (u) => void finished.push(u.volume),
			answers: () => Promise.resolve(false)
		});
		expect([...c]).toEqual([['db', 'running']]);
		expect(finished).toEqual([]);
		expect(removedVolumes).toEqual(['pg-new']);
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => e.kind)
		).toEqual(['docker.swap']);
	});

	// regression: a copy of the database that could not be stopped was ignored, and the old container
	// started on the same files beside it
	it('does not start the old database while a copy of it cannot be stopped', async () => {
		const { c, agent, stuck } = engine({
			'db-atc-old-17': 'exited',
			'db-atc-upgrade-from': 'running'
		});
		stuck.add('db-atc-upgrade-from');
		noted([{ name: 'db', aside: 'db-atc-old-17', start: true, upgrade }]);
		await recoverSwaps(agent, { db });
		expect(c.get('db-atc-old-17')).toBe('exited');
		expect(c.has('db')).toBe(false);
		expect(getSetting('container_swaps', db)).toHaveLength(1);
		const [event] = db.select().from(notificationEvent).all();
		expect(event).toMatchObject({ kind: 'docker.swap', severity: 'critical' });
		// the next start, once it can be stopped, puts the old one back
		stuck.clear();
		await recoverSwaps(agent, { db });
		expect([...c]).toEqual([['db', 'running']]);
		expect(getSetting('container_swaps', db)).toBeUndefined();
	});

	// regression: an old container that could not be removed was forgotten for good
	it('takes an old container it could not remove away at the next start', async () => {
		const { c, agent, stuck } = engine({ web: 'running' });
		const create = () => {
			c.set('web', 'running');
			stuck.add([...c.keys()].find((n) => n.startsWith('web-atc-old-'))!);
			return Promise.resolve({ id: 'new' });
		};
		await swapContainer(agent, { name: 'web', state: 'running' }, create, () => undefined, { db });
		expect(getSetting('container_swaps', db)).toBeUndefined();
		const [aside] = getSetting('container_leftovers', db) ?? [];
		expect(aside).toMatch(/^web-atc-old-/);
		stuck.clear();
		await recoverSwaps(agent, { db });
		expect([...c.keys()]).toEqual(['web']);
		expect(getSetting('container_leftovers', db)).toBeUndefined();
	});

	// regression: the old containers waited for the next start of the panel, which may be months away
	it('takes old containers away without a restart, and keeps the ones still busy', async () => {
		const { c, agent, stuck } = engine({
			web: 'running',
			'web-atc-old-1': 'exited',
			'api-atc-old-2': 'exited'
		});
		setSetting('container_leftovers', ['web-atc-old-1', 'api-atc-old-2'], db);
		stuck.add('api-atc-old-2');
		expect(await removeLeftovers(agent, db)).toBe(1);
		expect(getSetting('container_leftovers', db)).toEqual(['api-atc-old-2']);
		stuck.clear();
		expect(await removeLeftovers(agent, db)).toBe(0);
		expect([...c.keys()]).toEqual(['web']);
	});

	// regression: the cleanup wrote back the list it read before its slow removals, and dropped a name
	// added meanwhile
	it('keeps a name added to the list while it removes the others', async () => {
		const { agent } = engine({ web: 'running', 'web-atc-old-1': 'exited' });
		setSetting('container_leftovers', ['web-atc-old-1'], db);
		const real = agent as { call: (op: string, params: unknown, o?: unknown) => Promise<unknown> };
		const slow = {
			call: (op: string, params: unknown, o?: unknown) => {
				// while the engine removes the first one, another replacement leaves one behind
				if ((params as { action?: string }).action === 'remove')
					setSetting(
						'container_leftovers',
						[...(getSetting('container_leftovers', db) ?? []), 'api-atc-old-9'],
						db
					);
				return real.call(op, params, o);
			}
		} as never;
		expect(await removeLeftovers(slow, db)).toBe(1);
		expect(getSetting('container_leftovers', db)).toEqual(['api-atc-old-9']);
	});

	// regression: an engine that did not answer at the start counted as "no such container", and the
	// entries were ended without anything put right
	it('keeps its entries while the engine does not answer', async () => {
		const { agent, down } = engine({ 'web-atc-old-17': 'exited' });
		noted([{ name: 'web', aside: 'web-atc-old-17', start: true }]);
		down.now = true;
		await expect(recoverSwaps(agent, { db })).rejects.toThrow();
		expect(getSetting('container_swaps', db)).toHaveLength(1);
	});

	// regression: an engine that stopped answering in the middle of a replacement left the app down
	// until the panel was started again
	it('brings the old one back as soon as the engine answers again, and tells of it', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const { c, agent, down } = engine({ web: 'running' });
			const create = () => {
				down.now = true;
				return Promise.reject(new Error('refused'));
			};
			await expect(
				swapContainer(agent, { name: 'web', state: 'running' }, create, () => undefined, { db })
			).rejects.toThrow('refused');
			expect(getSetting('container_swaps', db)).toHaveLength(1);
			const events = () => db.select().from(notificationEvent).all();
			await vi.advanceTimersByTimeAsync(60_000);
			await tendSwaps(undefined, agent, db);
			expect(events()).toMatchObject([{ kind: 'docker.swap', state: 'firing' }]);
			down.now = false;
			await vi.advanceTimersByTimeAsync(5 * 60_000);
			await tendSwaps(undefined, agent, db);
			expect([...c]).toEqual([['web', 'running']]);
			expect(getSetting('container_swaps', db)).toBeUndefined();
			expect(events()).toMatchObject([{ state: 'resolved' }]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('leaves a replacement alone that is still going on', async () => {
		const { c, agent } = engine({ web: 'running' });
		const create = async () => {
			await tendSwaps(undefined, agent, db);
			expect([...c.values()]).toEqual(['exited']);
			c.set('web', 'running');
			return { id: 'new' };
		};
		await swapContainer(agent, { name: 'web', state: 'running' }, create, () => undefined, { db });
		expect([...c]).toEqual([['web', 'running']]);
	});

	it('gives the new one the volumes the image had made for the old one', () => {
		const anonymous = 'f'.repeat(64);
		const mounts = [
			{ type: 'volume', source: 'data', destination: '/data' },
			{ type: 'volume', source: anonymous, destination: '/cache' },
			{ type: 'volume', source: 'e'.repeat(64), destination: '/taken' }
		];
		const form = [
			{ name: 'data', path: '/data' },
			{ name: 'mine', path: '/taken' }
		];
		expect(withUnnamedVolumes(form, mounts)).toEqual([
			...form,
			{ name: anonymous, path: '/cache' }
		]);
	});
});
