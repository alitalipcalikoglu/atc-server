// Ends what takes the last memory of the server, before the server stops answering.
//
// Without swap the kernel does not end a process when memory runs out as long as it can still throw
// away pages of programs it reads again a moment later. Measured on a server of 8 GB (2026-12-26): a
// container grew by 1.5 GB within 1.5 seconds, 28 MB were left, no process was ended, and for minutes
// every program was read from the disk a thousand times a second: no site, no panel, no SSH. Ending
// that one container brought the server back at once.
//
// So the free memory is looked at here (three small files, less than a millisecond) and at the floor
// the one that grew most in the last seconds is ended. What it belongs to starts it again: Docker by
// the container's restart rule, pm2 for an app. One that comes back and does it again is stopped.
//
// Background work (worker.ts) counts as well, a build above all: it is new memory altogether, and
// ended it harms nobody. While it was not seen, a build filled the server and one running app after
// the other was ended in its place, the mail server among them (2026-12-28: six in 25 seconds).
import { youngerThan } from '../../src/lib/shared/age.ts';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { memoryOf, type ServerMemory } from './os/memory.ts';
import { TASK_SLICE, WORKER_SLICE } from './worker.ts';

const MB = 1024 ** 2;
/** Memory and swap left at which something is ended: 4 % of the server, 48 to 400 MB. */
export const floorBytes = (total: number): number =>
	Math.min(Math.max(total * 0.04, 48 * MB), 400 * MB);
/** Looks in a row at the floor before it counts. */
const ROUNDS = 2;
/** After an end, the time the memory gets to come back before anything else is ended. */
const REST_MS = 5_000;
/** Ended this often within `AGAIN_MS`, a container is stopped and stays so. */
const AGAIN = 3;
const AGAIN_MS = 10 * 60_000;
/** How far back "grew" looks. */
const GROWTH_MS = 60_000;
/** A growth below this says nothing about who did it. */
const GROWTH_MIN = 64 * MB;
/** Who holds how much is written down this often; closer to the floor every second. */
const NOTE_MS = 3_000;
const NOTE_CLOSE_MS = 1_000;
/**
 * Ended although nobody saw them grow, at most this many within `AGAIN_MS`: when that did not help,
 * something else takes the memory, and the next one would be ended for nothing too.
 */
const GUESSES = 2;
/** How long something that was ended is given to be what it was again. */
const BACK_MS = 2 * 60_000;
const ENDS_KEPT = 20;

export type Taker = {
	kind: 'container' | 'app' | 'work';
	/** The container's id, the app's process id, or the control group of background work. */
	id: string;
	name: string;
	bytes: number;
	/** A database: ended only when nothing else is left. */
	last: boolean;
	/** A build: all it holds is new, however slowly it came to it. */
	fresh?: boolean;
};
export type MemoryEnd = {
	at: string;
	kind: 'container' | 'app';
	name: string;
	bytes: number;
	freeBytes: number;
	/** It kept coming back and was stopped for good. */
	stopped: boolean;
	/** It should have been, and still runs or may come back. */
	stopFailed?: boolean;
	/** The app filled what it may take (app-memory.ts); the server itself had memory left. */
	ownLimit?: boolean;
	/** Background work of the panel (a build, a backup), not an app. */
	work?: boolean;
	/** Nothing was ended: what takes the memory is not among what this may end. */
	unknown?: boolean;
};

/** Milliseconds to the next look: seldom while there is plenty, closely when it gets tight. */
export const nextLook = (freeShare: number): number =>
	freeShare > 0.5 ? 2_000 : freeShare > 0.15 ? 1_000 : 250;

/** Who is ended: the one that grew most, else the biggest; a database only when it is alone. */
export function chooseTaker(
	now: readonly Taker[],
	before: ReadonlyMap<string, number>
): Taker | null {
	const grown = (t: Taker): number => grownBy(t, before);
	const pick = (list: Taker[]): Taker | null => {
		const byGrowth = [...list].sort((a, b) => grown(b) - grown(a))[0];
		if (byGrowth && before.size > 0 && grown(byGrowth) >= GROWTH_MIN) return byGrowth;
		return [...list].sort((a, b) => b.bytes - a.bytes)[0] ?? null;
	};
	return pick(now.filter((t) => !t.last)) ?? pick([...now]);
}

/** How much larger it is than it was; one never seen before began at nothing. */
const grownBy = (t: Taker, before: ReadonlyMap<string, number>): number =>
	t.fresh ? t.bytes : t.bytes - (before.get(t.id) ?? 0);

/** The images of databases, by the last part of their name (`postgis/postgis`, `mongo:8`). */
const DATABASE =
	/^(?:mysql|mariadb|percona|postgres|postgis|pgvector|timescaledb|supabase-postgres|mongo|mongodb|redis|valkey|keydb|dragonfly|clickhouse|cassandra|scylla|couchdb|influxdb|elasticsearch|opensearch|cockroach|neo4j|mssql)(?:[-_.].*|server.*|db.*)?$/;
export const isDatabaseImage = (image: string): boolean =>
	DATABASE.test((image.split('@')[0]?.split('/').at(-1)?.split(':')[0] ?? '').toLowerCase());

export type WatchDeps = {
	memory: () => ServerMemory;
	takers: () => Taker[];
	/** Ends all its processes now. */
	end: (t: Taker) => void;
	/** Has it stay stopped; settles when it is, rejects when it is not. */
	stop: (t: Taker) => Promise<unknown>;
	ended: (e: MemoryEnd) => void;
	enabled: () => boolean;
	now?: () => number;
};

/** One look at a time; `look` returns the milliseconds to the next one. */
export class MemoryWatch {
	private low = 0;
	private restUntil = 0;
	private readonly seen: { at: number; bytes: Map<string, number> }[] = [];
	private readonly ends: { at: number; name: string }[] = [];
	/** When something was ended that nobody had seen grow. */
	private guesses: number[] = [];
	private toldUnknown = false;
	/** What was ended lately comes back to the size it had: that is no growth. */
	private readonly usual = new Map<string, { at: number; bytes: number }>();
	private readonly d: WatchDeps;
	constructor(d: WatchDeps) {
		this.d = d;
	}

	private time(): string {
		return new Date((this.d.now ?? Date.now)()).toISOString();
	}

	look(): number {
		// not of the clock: set back by hours, it kept the rest after an end going for hours
		const now = (this.d.now ?? (() => performance.now()))();
		const m = this.d.memory();
		const free = m.availableBytes + m.swapFreeBytes;
		const wait = nextLook(m.totalBytes > 0 ? free / m.totalBytes : 1);
		if (!this.d.enabled() || m.totalBytes === 0) return 2_000;
		if (free >= floorBytes(m.totalBytes)) {
			this.low = 0;
			// who holds how much is read only when it may be needed soon
			if (free < m.totalBytes * 0.35)
				this.remember(now, free > m.totalBytes * 0.15 ? NOTE_MS : NOTE_CLOSE_MS);
			else this.seen.length = 0;
			return wait;
		}
		if (++this.low < ROUNDS || now < this.restUntil) return wait;
		// nothing is added while the memory stays low, so nothing went either: who had grown long ago
		// was taken for the one that grows
		this.forgetOld(now);
		const before = new Map<string, number>();
		for (const s of this.seen)
			for (const [id, bytes] of s.bytes)
				before.set(id, Math.min(before.get(id) ?? Infinity, bytes));
		const takers = this.d.takers();
		for (const [name, u] of this.usual) if (u.at < now - BACK_MS) this.usual.delete(name);
		for (const t of takers) {
			const u = this.usual.get(t.name);
			if (u) before.set(t.id, Math.max(before.get(t.id) ?? 0, u.bytes));
		}
		const taker = chooseTaker(takers, before);
		this.seen.push({ at: now, bytes: new Map(takers.map((t) => [t.id, t.bytes])) });
		if (!taker) return wait;
		const grew = (before.size > 0 || taker.fresh === true) && grownBy(taker, before) >= GROWTH_MIN;
		this.guesses = this.guesses.filter((at) => at >= now - AGAIN_MS);
		if (this.guesses.length === 0) this.toldUnknown = false;
		if (!grew) {
			if (this.guesses.length >= GUESSES) {
				if (!this.toldUnknown)
					this.d.ended({
						at: this.time(),
						kind: 'app',
						name: '?',
						bytes: 0,
						freeBytes: free,
						stopped: false,
						unknown: true
					});
				this.toldUnknown = true;
				return wait;
			}
			this.guesses.push(now);
		}
		this.d.end(taker);
		this.restUntil = now + REST_MS;
		this.low = 0;
		while (this.ends[0] && this.ends[0].at < now - AGAIN_MS) this.ends.shift();
		// the biggest is ended when nobody is seen to grow: it comes back as it was, and is no reason to
		// keep it stopped (before: the database of a site, which only stood in the way of another)
		if (taker.kind !== 'work')
			this.usual.set(taker.name, {
				at: now,
				bytes: grew ? taker.bytes - grownBy(taker, before) : taker.bytes
			});
		if (grew) this.ends.push({ at: now, name: taker.name });
		const stopped =
			taker.kind === 'container' && this.ends.filter((e) => e.name === taker.name).length >= AGAIN;
		const end: MemoryEnd = {
			at: this.time(),
			// said as one of the two kinds a panel of before knows, which reads this as well
			kind: taker.kind === 'work' ? 'app' : taker.kind,
			name: taker.name,
			bytes: taker.bytes,
			freeBytes: free,
			stopped: false,
			...(taker.kind === 'work' ? { work: true } : {})
		};
		if (!stopped) this.d.ended(end);
		else {
			// told when it is known how it ended, and with that time: the panel asks for what is newer
			// than the last it heard of, and another end may be told while this one waits
			const say = (how: Partial<MemoryEnd>) => this.d.ended({ ...end, at: this.time(), ...how });
			this.d.stop(taker).then(
				() => say({ stopped: true }),
				() => say({ stopFailed: true })
			);
		}
		return wait;
	}

	private forgetOld(now: number): void {
		while (this.seen[0] && this.seen[0].at < now - GROWTH_MS) this.seen.shift();
	}

	private remember(now: number, every: number): void {
		const last = this.seen.at(-1);
		if (last && now - last.at < every) return;
		this.forgetOld(now);
		this.seen.push({ at: now, bytes: new Map(this.d.takers().map((t) => [t.id, t.bytes])) });
	}
}

// ---- the server this runs on ----------------------------------------------------------------------
// Read without waiting for anything: at the floor a promise that waits for a thread may wait long.
const CGROUP = '/sys/fs/cgroup';
const text = (path: string): string => {
	try {
		return readFileSync(path, 'utf8');
	} catch {
		return '';
	}
};
export const readMemory = (cgroup = CGROUP): ServerMemory =>
	memoryOf({
		meminfo: text('/proc/meminfo'),
		max: text(`${cgroup}/memory.max`),
		current: text(`${cgroup}/memory.current`),
		stat: text(`${cgroup}/memory.stat`),
		swapMax: text(`${cgroup}/memory.swap.max`),
		swapCurrent: text(`${cgroup}/memory.swap.current`)
	});

/** What cannot be thrown away: the page cache is nobody's fault. */
export function heldBytes(stat: string): number {
	const part = (key: string) => Number(new RegExp(`^${key} (\\d+)`, 'm').exec(stat)?.[1] ?? 0);
	return part('anon') + part('shmem');
}

const CONTAINER_DIR = /^(?:docker-)?([0-9a-f]{64})(?:\.scope)?$/;
/** How deep a container's group may lie: a compose file can choose its parent (`cgroup_parent`). */
const DEPTH = 6;
/** The control groups of the running containers, wherever they lie. */
export function containerGroups(cgroup = CGROUP): { id: string; dir: string }[] {
	const found: { id: string; dir: string }[] = [];
	const walk = (dir: string, depth: number): void => {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return; // gone meanwhile
		}
		for (const e of entries) {
			if (!e.isDirectory()) continue;
			const id = CONTAINER_DIR.exec(e.name)?.[1];
			// background work is counted for itself, the containers of a build too
			if (e.name === WORKER_SLICE) continue;
			if (id) found.push({ id, dir: `${dir}/${e.name}` });
			else if (depth < DEPTH) walk(`${dir}/${e.name}`, depth + 1);
		}
	};
	walk(cgroup, 1);
	return found;
}

/** The name pm2 gave a process, from its environment; null for pm2 itself and for a child. */
export const pm2Name = (environ: string): string | null =>
	/(?:^|\0)pm_id=\d+(?:\0|$)/.test(environ)
		? (/(?:^|\0)name=([^\0]{1,200})/.exec(environ)?.[1] ?? null)
		: null;

const PM2_GROUP = 'system.slice/pm2-root.service';
/** How long what is known of a process counts; its number may belong to another one after that. */
const KNOWN_MS = 5_000;
type Known = { name: string | null; at: number; looks: number };
/**
 * The names of the processes seen at the last look. A process keeps the environment it was started
 * with, and it was read anew every second, for every app, while memory was short. One without a name
 * is asked a second time: pm2 has just made it and it still carries pm2's own environment.
 */
const processNames = new Map<string, Known>();
function nameOf(pid: string, proc: string, now: number, names: Map<string, Known>): string | null {
	const last = names.get(pid);
	const known = last && youngerThan(last.at, KNOWN_MS, now) ? last : undefined;
	if (known && (known.name !== null || known.looks > 1)) {
		known.at = now;
		return known.name;
	}
	const name = pm2Name(text(`${proc}/${pid}/environ`));
	names.set(pid, { name, at: now, looks: (known?.looks ?? 0) + 1 });
	return name;
}
export function runningApps(
	cgroup = CGROUP,
	proc = '/proc',
	now = Date.now(),
	names = processNames
): Taker[] {
	const top = `${cgroup}/${PM2_GROUP}`;
	// pm2 and what it just started, and the groups of the apps (app-groups.ts)
	let groups: string[] = [];
	try {
		groups = readdirSync(top, { withFileTypes: true }).flatMap((d) =>
			d.isDirectory() ? [`${top}/${d.name}`] : []
		);
	} catch {
		// pm2 does not run
	}
	const pids = [top, ...groups]
		.map((dir) => text(`${dir}/cgroup.procs`))
		.join('\n')
		.split('\n')
		.filter(Boolean);
	const here = new Set(pids);
	for (const pid of names.keys()) if (!here.has(pid)) names.delete(pid);
	return pids.flatMap((pid) => {
		const name = nameOf(pid, proc, now, names);
		if (name === null) return [];
		const rss = Number(/^RssAnon:\s+(\d+)/m.exec(text(`${proc}/${pid}/status`))?.[1] ?? 0) * 1024;
		return rss > 0 ? [{ kind: 'app' as const, id: pid, name, bytes: rss, last: false }] : [];
	});
}

const folders = (dir: string): string[] => {
	try {
		return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
			e.isDirectory() ? [`${dir}/${e.name}`] : []
		);
	} catch {
		return []; // nothing of the kind has run yet
	}
};
/**
 * The background work that runs: each worker and scheduled task has a scope, each step of an image
 * build a group of its own below `buildkit`. A worker held to little memory (backups, copies) has a
 * `memory.high`; one without is a build.
 */
export function runningWork(cgroup = CGROUP): Taker[] {
	const take = (dir: string, build: boolean): Taker => ({
		kind: 'work',
		id: dir,
		name: dir.split('/').at(-1) ?? dir,
		bytes: heldBytes(text(`${dir}/memory.stat`)),
		last: false,
		fresh: build
	});
	const workers = folders(`${cgroup}/system.slice/${WORKER_SLICE}`).flatMap((dir) =>
		dir.endsWith('/buildkit')
			? folders(dir).map((step) => take(step, true))
			: [take(dir, !/^\d/.test(text(`${dir}/memory.high`)))]
	);
	const tasks = folders(`${cgroup}/system.slice/${TASK_SLICE}`).map((dir) => take(dir, false));
	return [...workers, ...tasks].filter((t) => t.bytes > 0);
}

/** Names by container id; asked for again when a container appears that is not among them. */
export type Names = {
	of: (id: string) => { name: string; image: string } | undefined;
	ask: () => void;
};
export const runningTakers = (names: Names, cgroup = CGROUP): Taker[] => {
	let unknown = false;
	const containers = containerGroups(cgroup).map(({ id, dir }): Taker => {
		const known = names.of(id);
		unknown ||= known === undefined;
		return {
			kind: 'container',
			id,
			name: known?.name ?? id.slice(0, 12),
			bytes: heldBytes(text(`${dir}/memory.stat`)),
			// one without a name yet may be a database
			last: !known || known.name.startsWith('atc-db-') || isDatabaseImage(known.image)
		};
	});
	if (unknown) names.ask();
	return [...containers, ...runningApps(cgroup), ...runningWork(cgroup)];
};

/** Ends all processes of a taker at once, without asking Docker, which may be stuck like the rest. */
export function endTaker(t: Taker, cgroup = CGROUP): void {
	if (t.kind === 'app') {
		process.kill(Number(t.id), 'SIGKILL');
		return;
	}
	if (t.kind === 'work') {
		writeFileSync(`${t.id}/cgroup.kill`, '1');
		return;
	}
	const group = containerGroups(cgroup).find((g) => g.id === t.id);
	if (group) writeFileSync(`${group.dir}/cgroup.kill`, '1');
}

// ---- the switch and what happened -------------------------------------------------------------------
export const GUARD_OFF = '/etc/atc-server/memory-guard.off';
export function guardOn(file = GUARD_OFF): boolean {
	try {
		statSync(file);
		return false;
	} catch {
		return true;
	}
}
const ENDS_FILE = '/run/atc-server/memory-ends.json';
/** What was ended since the server started; kept over a restart of the agent. */
export function memoryEnds(file = ENDS_FILE): MemoryEnd[] {
	try {
		return JSON.parse(text(file) || '[]') as MemoryEnd[];
	} catch {
		return [];
	}
}
/** Looks after the server's memory until the process ends. `onEnd` is told of each end. */
export function watchServerMemory(o: {
	names: Names;
	stop: (t: Taker) => Promise<unknown>;
	onEnd: (e: MemoryEnd) => void;
	onError: (err: unknown) => void;
}): void {
	o.names.ask(); // known before they are needed
	const watch = new MemoryWatch({
		memory: readMemory,
		takers: () => runningTakers(o.names),
		end: endTaker,
		stop: o.stop,
		ended: (e) => {
			noteEnd(e);
			o.onEnd(e);
		},
		enabled: guardOn
	});
	const next = (ms: number): void => {
		setTimeout(() => {
			let wait = 2_000;
			try {
				wait = watch.look();
			} catch (err) {
				o.onError(err);
			}
			next(wait);
		}, ms).unref();
	};
	next(2_000);
}
export function noteEnd(e: MemoryEnd, file = ENDS_FILE): void {
	writeFileSync(file, JSON.stringify([...memoryEnds(file), e].slice(-ENDS_KEPT)), { mode: 0o600 });
}
