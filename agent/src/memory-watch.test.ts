import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	chooseTaker,
	isDatabaseImage,
	containerGroups,
	endTaker,
	floorBytes,
	guardOn,
	heldBytes,
	memoryEnds,
	type MemoryEnd,
	MemoryWatch,
	nextLook,
	noteEnd,
	pm2Name,
	runningTakers,
	runningWork,
	type Taker,
	runningApps
} from './memory-watch.ts';

const MB = 1024 ** 2;
const GB = 1024 * MB;
const taker = (name: string, mb: number, last = false): Taker => ({
	kind: 'container',
	id: name,
	name,
	bytes: mb * MB,
	last
});

/** A server of 8 GB whose free memory and containers the test sets. */
function server() {
	const s = {
		at: 0,
		free: 3000,
		swap: 0,
		on: true,
		list: [taker('mysql', 473), taker('pdf', 735)],
		killed: [] as string[],
		stopped: [] as string[],
		stopFails: false,
		ends: [] as MemoryEnd[]
	};
	const watch = new MemoryWatch({
		memory: () => ({
			totalBytes: 8 * GB,
			availableBytes: s.free * MB,
			swapTotalBytes: s.swap * MB,
			swapFreeBytes: s.swap * MB,
			limited: true
		}),
		takers: () => s.list,
		end: (t) => void s.killed.push(t.name),
		stop: (t) => {
			s.stopped.push(t.name);
			return s.stopFails ? Promise.reject(new Error('no answer')) : Promise.resolve();
		},
		ended: (e) => void s.ends.push(e),
		enabled: () => s.on,
		now: () => s.at
	});
	return { s, look: (free: number) => ((s.free = free), (s.at += watch.look())) };
}

describe('the memory of the server runs out', () => {
	// measured 2026-12-26: 1544, 856, 478, 97 and 28 MB free, half a second apart, then a server that
	// answered nobody for minutes
	it('ends the container that grew, not the one that is bigger', () => {
		const { s, look } = server();
		s.list = [taker('mysql', 2500), taker('pdf', 735)];
		for (const free of [1544, 1544, 1544]) look(free);
		s.list = [taker('mysql', 2500), taker('pdf', 2191)];
		look(97);
		expect(s.killed).toEqual([]);
		look(28);
		expect(s.killed).toEqual(['pdf']);
		expect(s.ends[0]).toMatchObject({ name: 'pdf', freeBytes: 28 * MB, stopped: false });
	});

	it('looks closely once it gets tight, and waits less than a second to act', () => {
		expect(nextLook(0.8)).toBe(2000);
		expect(nextLook(0.2)).toBe(1000);
		expect(nextLook(0.1)).toBe(250);
	});

	it('gives the memory time to come back before it ends another', () => {
		const { s, look } = server();
		for (let i = 0; i < 10; i++) look(28);
		expect(s.killed).toHaveLength(1);
		for (let i = 0; i < 16; i++) look(28);
		expect(s.killed).toHaveLength(2);
	});

	it('forgets who grew more than a minute ago, however long the memory stays low', () => {
		const { s, look } = server();
		s.list = [taker('mysql', 2500), taker('pdf', 100)];
		look(1000);
		// it grew then, and rests since; mysql takes the memory now
		s.list = [taker('mysql', 2500), taker('pdf', 900)];
		s.on = false;
		s.at += 61_000;
		s.on = true;
		look(28);
		look(28);
		expect(s.killed).toEqual(['mysql']);
	});

	it.each([false, true])(
		'stops for good what does it a third time (refused: %s)',
		async (fails) => {
			const { s, look } = server();
			s.stopFails = fails;
			for (let round = 0; round < 3; round++) {
				s.list = [taker('mysql', 473), taker('pdf', 100)];
				look(1000);
				s.list = [taker('mysql', 473), taker('pdf', 2191)];
				for (let i = 0; i < 3; i++) look(28);
				s.at += 180_000;
			}
			expect(s.killed).toEqual(['pdf', 'pdf', 'pdf']);
			expect(s.stopped).toEqual(['pdf']);
			// told once it is known, not before
			expect(s.ends).toHaveLength(2);
			await Promise.resolve();
			await Promise.resolve();
			expect(s.ends.map((e) => [e.stopped, e.stopFailed ?? false])).toEqual([
				[false, false],
				[false, false],
				[!fails, fails]
			]);
		}
	);

	// regression (seen live 2026-12-27): the database of a site was started again after an end, was
	// taken for the one that grows, and after the third time it stayed stopped, while another
	// container took the memory
	it('neither takes what comes back for what grows, nor stops the biggest for good', () => {
		const { s, look } = server();
		for (let round = 0; round < 4; round++) {
			// ended as the biggest: nobody was seen to grow
			s.list = [taker('shop-search', 480), taker('leak', 100)];
			for (let i = 0; i < 3; i++) look(28);
			expect(s.killed.splice(0)).toEqual(['shop-search']);
			// it starts again, and beside it something else takes the memory
			s.at += 6_000;
			s.list = [taker('shop-search', 20), taker('leak', 100)];
			look(1000);
			s.list = [taker('shop-search', 480), taker('leak', 400)];
			for (let i = 0; i < 3; i++) look(28);
			expect(s.killed.splice(0)).toEqual(['leak']);
			s.at += 300_000;
		}
		expect(s.stopped).not.toContain('shop-search');
	});

	it('ends nothing for one low look, with swap left, or when it is switched off', () => {
		const one = server();
		for (const free of [100, 2000, 100, 2000]) one.look(free);
		const swap = server();
		swap.s.swap = 2000;
		for (let i = 0; i < 5; i++) swap.look(28);
		const off = server();
		off.s.on = false;
		for (let i = 0; i < 5; i++) off.look(28);
		expect([one, swap, off].map((x) => x.s.killed)).toEqual([[], [], []]);
	});

	// regression (seen live 2026-12-28): an image build filled the server, was not looked at, and six
	// apps that had not grown were ended one after the other within 25 seconds
	it('ends the build that fills the server, not the apps beside it', () => {
		const { s, look } = server();
		const build = (mb: number): Taker => ({ ...taker('step', mb), kind: 'work', fresh: true });
		for (const mb of [300, 900, 1500]) {
			s.list = [taker('mail', 900), taker('n8n', 700), build(mb)];
			look(1000);
		}
		// it grew more than a minute ago and rests at that size
		s.at += 90_000;
		for (let i = 0; i < 3; i++) look(200);
		expect(s.killed).toEqual(['step']);
		expect(s.ends).toMatchObject([{ kind: 'app', work: true }]);
		expect(s.stopped).toEqual([]);
	});

	it('ends no third app for nothing, says so once, and still ends one that grows', () => {
		const { s, look } = server();
		s.list = ['a', 'b', 'c', 'd'].map((n, i) => taker(n, 500 - i));
		for (let i = 0; i < 100; i++) look(200);
		expect(s.killed).toHaveLength(2);
		expect(s.ends.map((e) => e.unknown ?? false)).toEqual([false, false, true]);
		s.list = [...s.list, taker('new', 600)];
		for (let i = 0; i < 3; i++) look(200);
		expect(s.killed.at(-1)).toBe('new');
	});

	it('has a floor that fits small and big servers', () => {
		expect(floorBytes(1 * GB)).toBe(48 * MB);
		expect(Math.round(floorBytes(8 * GB) / MB)).toBe(328);
		expect(floorBytes(64 * GB)).toBe(400 * MB);
	});
});

describe('who is ended', () => {
	it('is the biggest when nobody is known to have grown', () => {
		expect(chooseTaker([taker('a', 100), taker('b', 900)], new Map())?.name).toBe('b');
	});
	it('knows a database by its image, whoever started it', () => {
		for (const image of [
			'mysql:8.4',
			'docker.io/library/postgres:17-alpine',
			'postgis/postgis:17-3.5',
			'pgvector/pgvector:pg17',
			'mongo@sha256:abc',
			'registry.test:5000/x/redis-stack:7',
			'mcr.microsoft.com/mssql/server'
		])
			expect([image, isDatabaseImage(image)]).toEqual([
				image,
				image !== 'mcr.microsoft.com/mssql/server'
			]);
		for (const image of ['ghost:5', 'redisinsight', 'adminer', 'mongo-express:1', 'sha256:abc'])
			expect([image, isDatabaseImage(image)]).toEqual([image, image === 'mongo-express:1']);
	});
	it('is a database only when nothing else runs', () => {
		const db = taker('atc-db-shop', 3000, true);
		expect(chooseTaker([db, taker('a', 100)], new Map())?.name).toBe('a');
		expect(chooseTaker([db], new Map())?.name).toBe('atc-db-shop');
		expect(chooseTaker([], new Map())).toBeNull();
	});
});

describe('the control groups', () => {
	let dir: string;
	const id = 'a'.repeat(64);
	beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'cg-'))));
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it('are found in both layouts, and a container is ended through its own', () => {
		mkdirSync(join(dir, `system.slice/docker-${id}.scope`), { recursive: true });
		mkdirSync(join(dir, 'system.slice/ssh.service'));
		mkdirSync(join(dir, `docker/${'b'.repeat(64)}`), { recursive: true });
		// a parent chosen in the compose file: such a container was not seen, and another was ended
		mkdirSync(join(dir, `own.slice/own-sub.slice/docker-${'c'.repeat(64)}.scope/init`), {
			recursive: true
		});
		const ids = containerGroups(dir).map((g) => g.id[0]);
		expect(ids.sort()).toEqual(['a', 'b', 'c']);
		endTaker({ ...taker('x', 1), id }, dir);
		const kill = join(dir, `system.slice/docker-${id}.scope/cgroup.kill`);
		expect(readFileSync(kill, 'utf8')).toBe('1');
	});

	it('of a container whose name is not known yet is not ended before the others', () => {
		mkdirSync(join(dir, `docker/${id}`), { recursive: true });
		let asked = 0;
		const names = (name?: string, image = 'node:26') => ({
			of: () => (name ? { name, image } : undefined),
			ask: () => void asked++
		});
		expect(runningTakers(names(), dir)[0]).toMatchObject({ last: true, name: 'a'.repeat(12) });
		expect(asked).toBe(1);
		expect(runningTakers(names('atc-db-shop'), dir)[0]?.last).toBe(true);
		expect(runningTakers(names('shop'), dir)[0]?.last).toBe(false);
		expect(runningTakers(names('ghost-db-1', 'mysql:8.4'), dir)[0]?.last).toBe(true);
		expect(asked).toBe(1);
	});

	it('hold the background work: a build is new memory, a backup is judged by its growth', () => {
		const work = 'system.slice/system-atcworker.slice';
		const group = (path: string, high: string, mb = 200) => {
			mkdirSync(join(dir, path), { recursive: true });
			writeFileSync(join(dir, path, 'memory.stat'), `anon ${mb * MB}\n`);
			writeFileSync(join(dir, path, 'memory.high'), `${high}\n`);
		};
		group(`${work}/buildkit/step1`, 'max');
		group(`${work}/run-build.scope`, 'max');
		group(`${work}/run-backup.scope`, '536870912');
		group(`${work}/docker-${id}.scope`, 'max');
		group(`${work}/run-over.scope`, 'max', 0);
		group('system.slice/system-atctask.slice/task.scope', 'max');
		expect(runningWork(dir).map((t) => [t.name, t.fresh])).toEqual(
			expect.arrayContaining([
				['step1', true],
				['run-build.scope', true],
				['run-backup.scope', false],
				[`docker-${id}.scope`, true],
				['task.scope', false]
			])
		);
		expect(runningWork(dir)).toHaveLength(5);
		// not a second time as a container
		expect(containerGroups(dir)).toEqual([]);
		endTaker(
			runningWork(dir).find((t) => t.name === 'step1')!,
			dir
		);
		expect(readFileSync(join(dir, `${work}/buildkit/step1/cgroup.kill`), 'utf8')).toBe('1');
	});

	it('count what cannot be thrown away, not the page cache', () => {
		expect(heldBytes('anon 100\nfile 900\nshmem 20\nactive_file 900\n')).toBe(120);
	});

	it('name an app of pm2, and not pm2 itself or a child of the app', () => {
		expect(pm2Name('PATH=/bin\0name=app-shop\0pm_id=3\0')).toBe('app-shop');
		expect(pm2Name('PATH=/bin\0name=app-shop\0')).toBeNull();
	});

	it('keep what was ended for the panel, the last twenty', () => {
		const file = join(dir, 'ends.json');
		expect(memoryEnds(file)).toEqual([]);
		const end = { at: '', kind: 'app' as const, bytes: 1, freeBytes: 1, stopped: false };
		for (let i = 0; i < 25; i++) noteEnd({ ...end, name: `n${i}` }, file);
		expect(memoryEnds(file).map((e) => e.name)).toEqual(
			Array.from({ length: 20 }, (_, i) => `n${i + 5}`)
		);
		writeFileSync(file, 'cut o');
		expect(memoryEnds(file)).toEqual([]);
	});

	it('are left alone while the switch is off', () => {
		const file = join(dir, 'off');
		expect(guardOn(file)).toBe(true);
		writeFileSync(file, '');
		expect(guardOn(file)).toBe(false);
	});
});

// the environment of every app was read every second while memory was short, though it never changes
describe('the names of the running apps', () => {
	let base: string;
	const environ = (pid: number, name: string | null) =>
		writeFileSync(
			join(base, `proc/${pid}/environ`),
			name === null ? 'HOME=/root\0' : `pm_id=1\0name=${name}\0`
		);
	const start = (pid: number, name: string | null) => {
		mkdirSync(join(base, `proc/${pid}`), { recursive: true });
		writeFileSync(join(base, `proc/${pid}/status`), 'RssAnon:\t 100 kB\n');
		environ(pid, name);
	};
	const group = () => join(base, 'system.slice/pm2-root.service');
	const listed = (...pids: number[]) =>
		writeFileSync(join(group(), 'cgroup.procs'), pids.join('\n') + '\n');
	beforeEach(() => {
		base = mkdtempSync(join(tmpdir(), 'atc-names-'));
		mkdirSync(group(), { recursive: true });
	});
	afterEach(() => rmSync(base, { recursive: true, force: true }));

	it('are read once for as long as the process is seen', () => {
		const names: Parameters<typeof runningApps>[3] = new Map();
		const look = (now: number) =>
			runningApps(base, join(base, 'proc'), now, names).map((t) => t.name);
		start(10, null);
		start(20, 'shop');
		listed(10, 20);
		expect(look(0)).toEqual(['shop']);
		environ(20, 'not read again');
		expect(look(1000)).toEqual(['shop']);
		// pm2 had just made it: it gets its name a moment later
		start(30, null);
		listed(10, 20, 30);
		expect(look(2000)).toEqual(['shop']);
		environ(30, 'blog');
		expect(look(3000)).toEqual(['shop', 'blog']);
		// one that went leaves its number to somebody else
		listed(10, 30);
		look(4000);
		start(20, 'mail');
		listed(10, 20, 30);
		expect(look(5000)).toEqual(['mail', 'blog']);
		// nothing was looked at for a while: nothing is known any more
		environ(20, 'news');
		expect(look(60_000)).toEqual(['news', 'blog']);
	});
});
