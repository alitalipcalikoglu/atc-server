import { beforeEach, describe, expect, it } from 'vitest';
import { recoverSwaps, swapContainer, type SwapEntry } from './container-swap.js';
import { createDb, MIGRATIONS_FOLDER, runMigrations, type Db } from './db/index.js';
import { withUnnamedVolumes } from './docker.js';
import { getSetting, setSetting } from './settings.js';

let db: Db;
beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db, MIGRATIONS_FOLDER);
});

/** Containers by name with their state; renames and actions work on them like the engine does. */
function engine(start: Record<string, string>, mounts: Record<string, string> = {}) {
	const c = new Map(Object.entries(start));
	const removedVolumes: string[] = [];
	const take = (name: string) => {
		const state = c.get(name);
		if (state === undefined) throw new Error(`no such container: ${name}`);
		return state;
	};
	const run = (op: string, p: { id: string; name: string; action: string }) => {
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
	return { c, removedVolumes, agent: { call } as never };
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

	// regression (audit): the old one was removed first, so a refused new one left nothing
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
