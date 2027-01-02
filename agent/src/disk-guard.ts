// Operations that make a disk fuller: which disk each one fills, whether there is room for it, and a
// look every few seconds while it runs (src/lib/shared/disk-room.ts says how much is left alone).
// Taking back, deleting, starting and stopping are never refused: they are the way out.
// Where the size is known (an upload, a copy, an update) it is held for the work from its start; where
// it is not (a backup, a build, a pull) the disk is watched. That is no promise: another program may
// fill the disk between two looks, and what is stopped writes on until it ends.
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import type { OpName, OpParams } from '../../src/lib/shared/agent/ops.ts';
import {
	floorOf,
	Holds,
	isShort,
	roomAt,
	roomsAt,
	type Hold,
	type Room
} from '../../src/lib/shared/disk-room.ts';
import type { DiskAsk } from '../../src/lib/shared/node/disk-ask.ts';
import { log } from './log.ts';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { REMOTE_DISKS_DIR } from '../../src/lib/shared/sensitive-paths.ts';
import { REMOTE_DISK_CACHE } from './mounts.ts';

/**
 * Where what is written to these paths lies first: the panel's remote disks keep every file in a
 * folder of the system disk until it is uploaded, and a link slower than the writer fills that disk,
 * not the remote one. Audit 2026-12-23: only the disk of the path was looked at.
 */
export async function uploadCaches(
	paths: readonly string[],
	names: () => Promise<string[]> = () => readdir(REMOTE_DISKS_DIR).catch(() => [])
): Promise<string[]> {
	if (!paths.some((p) => p.startsWith('/mnt/'))) return [];
	const disks = await names();
	return paths.some((p) => disks.some((n) => `${p}/`.startsWith(`/mnt/${n}/`)))
		? [REMOTE_DISK_CACHE]
		: [];
}

/** Why nothing more goes into the folder where uploads wait: its disk is below the reserve. */
export async function cachesShort(
	caches: readonly string[],
	ask?: DiskAsk
): Promise<AgentError | null> {
	if (caches.length === 0) return null;
	const short = new Holds().take(await roomsAt(caches, ask, true), 0);
	return isShort(short) ? noSpace(short) : null;
}

type Target = {
	paths: string[];
	/** What it will write, when that is known before. */
	bytes?: number;
	/**
	 * Also part of taking something back (a rollback builds nothing new, but runs the same operation):
	 * not refused, and watched only when it began with room.
	 */
	soft?: true;
	/** What is still to be written, from the work's own progress. */
	left?: (progress: unknown) => number | null;
	/** Takes nothing until it asks for its room (`Guard.room`). */
	asks?: boolean;
};
type Targets = {
	[N in OpName]?: (
		p: OpParams<N>,
		docker: () => Promise<string[]>
	) => Target | Promise<Target | null> | null;
};

const CACHE = '/var/cache/atc-server/restic';
const repoPaths = (repo: { kind: string; path?: string; mount?: string }): string[] =>
	repo.kind === 'local' && repo.path
		? [repo.path, CACHE, ...(repo.mount ? [REMOTE_DISK_CACHE] : [])]
		: [CACHE];
const sizeOf = (path: string): Promise<number> =>
	stat(path).then(
		(s) => s.size,
		() => 0
	);
/** Bytes of the plain files below a folder; 0 when it cannot be read. */
async function treeSize(dir: string): Promise<number> {
	const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
	let bytes = 0;
	for (const e of entries) if (e.isFile()) bytes += await sizeOf(join(e.parentPath, e.name));
	return bytes;
}
const system = (): Target => ({ paths: ['/', '/usr', '/var'] });
const PROGRAM = '/opt/atc-server';
/** Building a release beside the running one, at its peak; the same as in install/update.sh. */
export const RELEASE_BYTES = 900 * 1024 ** 2;
const transferLeft = (progress: unknown): number | null => {
	const p = progress as { bytes?: unknown; total?: unknown } | null;
	return typeof p?.bytes === 'number' && typeof p.total === 'number' ? p.total - p.bytes : null;
};

export const GROWING: Targets = {
	'fs.extract': (p) => ({ paths: [p.dest] }),
	'fs.compress': (p) => ({ paths: [p.archive] }),
	// it asks for its room before its first byte; a move on one disk takes nothing and never asks
	// (only trying tells: a bind mount or a subvolume may need a copy on the same disk too)
	'fs.transfer': (p) => ({ paths: [p.to], left: transferLeft, asks: p.move }),
	'sqlite.copies': (p) => ({ paths: [p.target] }),
	// a second copy of every database beside the first, until it takes its place. Part of taking a
	// backup back: not refused, but watched and stopped at the floor like the rest
	'sqlite.putBack': async (p) => ({ paths: [p.to], bytes: await treeSize(p.from), soft: true }),
	'restic.backup': (p) => ({ paths: repoPaths(p.repo) }),
	'restic.restore': (p) => ({ paths: [p.target, CACHE] }),
	'restic.dump': (p) => ({ paths: [p.outFile, CACHE] }),
	// cleaning up and checking are never refused (they are the way out of a full repository), but
	// they write: a prune what it keeps of half-used packs before it deletes them, a check the
	// metadata of the repository into a cache of its own. Watched like the rest, and stopped at
	// the floor.
	'restic.forget-snapshots': (p) => ({ paths: repoPaths(p.repo), soft: true }),
	'restic.repair': (p) => ({ paths: repoPaths(p.repo), soft: true }),
	'restic.check': () => ({ paths: [CACHE], soft: true }),
	// a file fed to a program in a container is a dump being loaded: the database grows by at least
	// its size, on Docker's disk. Audit 2026-12-23: only the way out of a container was watched,
	// and a large load filled the disk of every database of the server.
	'docker.exec': async (p, docker) =>
		p.stdoutFile
			? { paths: [p.stdoutFile] }
			: p.stdinFile
				? { paths: await docker(), bytes: await sizeOf(p.stdinFile) }
				: p.grows
					? { paths: await docker() }
					: null,
	'docker.image.pull': async (_p, docker) => ({ paths: await docker() }),
	'docker.image.build': async (_p, docker) => ({ paths: await docker() }),
	'docker.image.load': async (p, docker) => ({
		paths: await docker(),
		bytes: await sizeOf(p.path)
	}),
	'docker.compose': async (p, docker) =>
		p.verb === 'pull' || p.verb === 'build'
			? { paths: await docker() }
			: p.verb === 'up' || p.verb === 'create'
				? { paths: await docker(), soft: true }
				: null,
	'job.runSteps': (p) => ({ paths: [p.cwd], soft: true }),
	'runtime.install': () => ({ paths: [`${PROGRAM}/runtimes`] }),
	'packages.upgrade': system,
	'docker.install': system,
	'php.install': system,
	// going back to a release that is there builds nothing. The update runs on after this operation:
	// install/update.sh asks and watches all its disks itself
	'panel.update.start': (p) =>
		p.source.kind === 'release' ? null : { paths: [PROGRAM], bytes: RELEASE_BYTES }
};
/** Uploads come in many operations: they hold their room themselves, from begin to end (ops/fs.ts). */
export const HOLD_THEMSELVES: readonly OpName[] = ['fs.uploadBegin'];

/** The room promised to work running in this agent. */
export const holds = new Holds();

export const noSpace = ({ path, free, need, tight }: Room & { need: number }): AgentError =>
	new AgentError(
		'no_space',
		tight === 'inodes'
			? `${path}: the disk has almost no file entries (inodes) left`
			: `${path}: ${Math.round(free / 1e6)} MB left on the disk`,
		{ disk: { path, free, need: Math.round(need), ...(tight ? { tight } : {}) } }
	);

export type Guard = {
	/** What the work says about itself while it runs. */
	seen: (progress: unknown) => void;
	/** Before its first byte the work says how much it is: held for it, or refused (rejects). */
	room: (bytes: number) => Promise<void>;
	/** Ends the looks; the error when the disk was why the work was stopped. */
	end: () => AgentError | null;
	/** After a failure: whether the disk got full between two looks and was why. */
	why: () => Promise<AgentError | null>;
};
/**
 * Why the answer of an op is not its answer: the guard stopped the work for the disk, or the work
 * said "not ok" on a disk that got full. A cut that the work survived (it caught the abort and
 * answered `ok`, or answers in a shape of its own) used to lose that reason: the caller saw an
 * odd exit code and not "the disk is full".
 */
export async function diskVerdict(
	result: unknown,
	guard: Pick<Guard, 'end' | 'why'>
): Promise<AgentError | null> {
	const cut = guard.end();
	if (cut) return cut;
	return (result as { ok?: unknown } | null)?.ok === false ? guard.why() : null;
}

const NONE: Guard = {
	seen: () => undefined,
	room: () => Promise.resolve(),
	end: () => null,
	why: () => Promise.resolve(null)
};

/** Why work on these disks cannot go on: one of them is below its floor. */
export async function belowFloor(
	paths: readonly string[],
	ask?: DiskAsk
): Promise<AgentError | null> {
	for (const path of paths) {
		const room = await roomAt(path, ask);
		if (room && room.free < floorOf(room.total))
			return noSpace({ ...room, need: floorOf(room.total) });
	}
	return null;
}

/**
 * How often a running operation's disks are looked at. A fast disk takes a gigabyte a second, and the
 * floor of a small one is 256 MB. A look is one `statfs` per disk; the mount table behind it is read
 * once a second (`TABLE_KEEP_MS`), not for every look.
 */
export const LOOK_MS = 200;

/**
 * Refuses an operation there is no room for (throws), then watches its disks until `end`; `stop` is
 * called once when one of them gets to its floor.
 */
export async function guardDisk<N extends OpName>(
	op: N,
	params: OpParams<N>,
	stop: () => void,
	{
		docker = () => Promise.resolve(['/var/lib/docker', '/var/lib/containerd']),
		ask,
		lookMs = LOOK_MS,
		held = holds,
		remote
	}: {
		docker?: () => Promise<string[]>;
		ask?: DiskAsk;
		lookMs?: number;
		held?: Holds;
		/** Names of the panel's remote disks; tests give their own. */
		remote?: () => Promise<string[]>;
	} = {}
): Promise<Guard> {
	const of = GROWING[op];
	const target = of && (await of(params, docker));
	if (!target) return NONE;
	const { paths } = target;
	// watched, and refused below its reserve, but the size of the work is not held on it: the
	// folder is emptied while the work runs, as fast as the link uploads
	const beside = (await uploadCaches(paths, remote)).filter((c) => !paths.includes(c));
	let hold: Hold | null = null;
	let full: AgentError | null = null;
	let ended = false;
	let timer: NodeJS.Timeout | undefined;
	const stopFor = (e: AgentError) => {
		if (full || ended) return;
		full = e;
		log.warn({ op, disk: e.detail }, 'no room on the disk: the work is stopped');
		stop();
	};
	let looking = false;
	const look = async () => {
		if (looking || full) return;
		looking = true;
		const e = await belowFloor([...paths, ...beside], ask).catch(() => null);
		looking = false;
		if (e) stopFor(e);
	};
	const watch = () => {
		if (timer || ended) return;
		timer = setInterval(() => void look(), lookMs);
		timer.unref();
	};
	if (!target.asks) {
		const taken = await held.ask(paths, target.bytes ?? 0, ask);
		if (isShort(taken)) {
			if (target.soft) return NONE;
			throw noSpace(taken);
		}
		const short = await cachesShort(beside, ask);
		if (short) {
			taken.end();
			if (target.soft) return NONE;
			throw short;
		}
		hold = taken;
		watch();
	}
	let sized = target.bytes !== undefined;
	return {
		seen: (progress) => {
			const now = sized ? (target.left?.(progress) ?? null) : null;
			if (now !== null) hold?.left(now);
		},
		room: async (bytes) => {
			const taken = await held.ask(paths, bytes, ask);
			if (isShort(taken)) throw noSpace(taken);
			const short = await cachesShort(beside, ask);
			if (short) {
				taken.end();
				throw short;
			}
			hold?.end();
			hold = taken;
			sized = true;
			if (ended) taken.end();
			else watch();
		},
		end: () => {
			ended = true;
			clearInterval(timer);
			hold?.end();
			return full;
		},
		why: () => (timer ? belowFloor([...paths, ...beside], ask) : Promise.resolve(null))
	};
}
