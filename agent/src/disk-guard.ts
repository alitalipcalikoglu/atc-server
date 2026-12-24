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
	type Hold,
	type Room
} from '../../src/lib/shared/disk-room.ts';
import type { DiskAsk } from '../../src/lib/shared/node/disk-ask.ts';
import { log } from './log.ts';
import { REMOTE_DISK_CACHE } from './mounts.ts';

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
	'restic.backup': (p) => ({ paths: repoPaths(p.repo) }),
	'restic.restore': (p) => ({ paths: [p.target, CACHE] }),
	'restic.dump': (p) => ({ paths: [p.outFile, CACHE] }),
	// cleaning up and checking are never refused (they are the way out of a full repository), but
	// they write: a prune what it keeps of half-used packs before it deletes them, a check the
	// metadata of the repository into a cache of its own. Watched like the rest, and stopped at
	// the floor (audit 2026-12-23).
	'restic.forget': (p) => (p.dryRun ? null : { paths: repoPaths(p.repo), soft: true }),
	'restic.forget-snapshots': (p) => ({ paths: repoPaths(p.repo), soft: true }),
	'restic.repair': (p) => ({ paths: repoPaths(p.repo), soft: true }),
	'restic.check': () => ({ paths: [CACHE], soft: true }),
	'docker.exec': (p) => (p.stdoutFile ? { paths: [p.stdoutFile] } : null),
	'docker.image.pull': async (_p, docker) => ({ paths: await docker() }),
	'docker.compose': async (p, docker) =>
		p.verb === 'pull'
			? { paths: await docker() }
			: p.verb === 'up' || p.verb === 'create'
				? { paths: await docker(), soft: true }
				: null,
	'job.runSteps': (p) => ({ paths: [p.cwd], soft: true }),
	'runtime.install': () => ({ paths: [`${PROGRAM}/runtimes`] }),
	'packages.upgrade': system,
	'docker.install': system,
	// going back to a release that is there builds nothing. The update runs on after this operation:
	// install/update.sh asks and watches all its disks itself
	'panel.update.start': (p) =>
		p.source.kind === 'release' ? null : { paths: [PROGRAM], bytes: RELEASE_BYTES }
};
/** Uploads come in many operations: they hold their room themselves, from begin to end (ops/fs.ts). */
export const HOLD_THEMSELVES: readonly OpName[] = ['fs.uploadBegin'];

/** The room promised to work running in this agent. */
export const holds = new Holds();

export const noSpace = ({ path, free, need }: Room & { need: number }): AgentError =>
	new AgentError('no_space', `${path}: ${Math.round(free / 1e6)} MB left on the disk`, {
		disk: { path, free, need: Math.round(need) }
	});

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
 * floor of a small one is 256 MB; a look costs a few microseconds.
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
		held = holds
	}: {
		docker?: () => Promise<string[]>;
		ask?: DiskAsk;
		lookMs?: number;
		held?: Holds;
	} = {}
): Promise<Guard> {
	const of = GROWING[op];
	const target = of && (await of(params, docker));
	if (!target) return NONE;
	const { paths } = target;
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
		const e = await belowFloor(paths, ask).catch(() => null);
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
		why: () => (timer ? belowFloor(paths, ask) : Promise.resolve(null))
	};
}
