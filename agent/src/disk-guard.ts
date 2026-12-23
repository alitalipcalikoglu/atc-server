// Operations that make a disk fuller: which disk each one fills, whether there is room for it, and a
// look every few seconds while it runs (src/lib/shared/disk-room.ts says how much is left alone).
// Taking back, deleting, starting and stopping are never refused: they are the way out.
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import type { OpName, OpParams } from '../../src/lib/shared/agent/ops.ts';
import { floorOf, lacking, roomAt, type Room } from '../../src/lib/shared/disk-room.ts';
import { log } from './log.ts';

type Target = {
	paths: string[];
	/** What it will write, when that is known before. */
	bytes?: number;
	/**
	 * Also part of taking something back (a rollback builds nothing new, but runs the same operation):
	 * not refused, and watched only when it began with room.
	 */
	soft?: true;
};
type Targets = {
	[N in OpName]?: (
		p: OpParams<N>,
		docker: () => Promise<string[]>
	) => Target | Promise<Target | null> | null;
};

const CACHE = '/var/cache/atc-server/restic';
const repoPaths = (repo: { kind: string; path?: string }): string[] =>
	repo.kind === 'local' && repo.path ? [repo.path, CACHE] : [CACHE];
const system = (): Target => ({ paths: ['/', '/var'] });

export const GROWING: Targets = {
	'fs.uploadBegin': (p) => ({ paths: [p.path], bytes: p.size }),
	'fs.extract': (p) => ({ paths: [p.dest] }),
	'fs.compress': (p) => ({ paths: [p.archive] }),
	// a move on one disk takes nothing, and a restore is taken back with moves
	'fs.transfer': (p) => (p.move ? null : { paths: [p.to] }),
	'sqlite.copies': (p) => ({ paths: [p.target] }),
	'restic.backup': (p) => ({ paths: repoPaths(p.repo) }),
	'restic.restore': (p) => ({ paths: [p.target, CACHE] }),
	'restic.dump': (p) => ({ paths: [p.outFile, CACHE] }),
	'docker.exec': (p) => (p.stdoutFile ? { paths: [p.stdoutFile] } : null),
	'docker.image.pull': async (_p, docker) => ({ paths: await docker() }),
	'docker.compose': async (p, docker) =>
		p.verb === 'pull'
			? { paths: await docker() }
			: p.verb === 'up' || p.verb === 'create'
				? { paths: await docker(), soft: true }
				: null,
	'job.runSteps': (p) => ({ paths: [p.cwd], soft: true }),
	'runtime.install': system,
	'packages.upgrade': system,
	'docker.install': system,
	'panel.update.start': system
};

export const noSpace = ({ path, free, need }: Room & { need: number }): AgentError =>
	new AgentError('no_space', `${path}: ${Math.round(free / 1e6)} MB left on the disk`, {
		disk: { path, free, need: Math.round(need) }
	});

export type Guard = {
	/** Ends the looks; the error when the disk was why the work was stopped. */
	end: () => AgentError | null;
	/** After a failure: whether the disk got full between two looks and was why. */
	why: () => Promise<AgentError | null>;
};
const NONE: Guard = { end: () => null, why: () => Promise.resolve(null) };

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
		stat,
		lookMs = LOOK_MS
	}: {
		docker?: () => Promise<string[]>;
		stat?: Parameters<typeof roomAt>[1];
		lookMs?: number;
	} = {}
): Promise<Guard> {
	const of = GROWING[op];
	const target = of && (await of(params, docker));
	if (!target) return NONE;
	const short = await lacking(target.paths, target.bytes, stat);
	if (short) {
		if (target.soft) return NONE;
		throw noSpace(short);
	}
	let full: AgentError | null = null;
	let looking = false;
	const look = async () => {
		if (looking || full) return;
		looking = true;
		try {
			for (const path of target.paths) {
				const room = await roomAt(path, stat);
				if (!room || room.free >= floorOf(room.total) || full) continue;
				full = noSpace({ ...room, need: floorOf(room.total) });
				log.warn({ op, path, free: room.free }, 'the disk is nearly full: the work is stopped');
				stop();
			}
		} finally {
			looking = false;
		}
	};
	const timer = setInterval(() => void look(), lookMs);
	timer.unref();
	return {
		end: () => {
			clearInterval(timer);
			return full;
		},
		why: async () => {
			for (const path of target.paths) {
				const room = await roomAt(path, stat);
				if (room && room.free < floorOf(room.total))
					return noSpace({ ...room, need: floorOf(room.total) });
			}
			return null;
		}
	};
}
