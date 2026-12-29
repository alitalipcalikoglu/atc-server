// Heavy reads the panel asks for on demand (directory walks, disk usage, image and volume lists,
// container stats, repository stats, package lists) run at most HEAVY_PARALLEL at a time; the rest
// wait in order. Light ops (status, metrics, process control) never wait behind them, so a page that
// asks for a big directory cannot slow the minute tasks or a click. A waiting op that is cancelled
// (the panel gave up on it) leaves the line without running.
import type { OpName } from '../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { opWait } from '../../src/lib/shared/node/self-usage.ts';

export const HEAVY_OPS: ReadonlySet<OpName> = new Set<OpName>([
	'fs.list',
	'fs.du',
	'disk.parts',
	'fs.search',
	'caddy.access.read',
	'docker.containers',
	'docker.images',
	'docker.buildCache',
	'docker.volumes',
	'docker.volumeData',
	'docker.networks',
	'docker.stats',
	'docker.image.search',
	'docker.image.updates',
	'restic.snapshot',
	'restic.snapshot-list',
	'restic.stats',
	'packages.updates',
	'deps.status',
	'logs.usage',
	'quota.usage',
	'system.processes',
	// with `paths` it measures the installation, the data and the logs (three `du` at once)
	'system.selfUsage'
]);
/**
 * Changes to what a worker may be working on: files, containers and their volumes, backups, app
 * folders. Refused while workers of a previous agent still run (worker.ts); what keeps the server
 * going (services, starting and stopping apps and containers, terminals) is not.
 */
export const LEFTOVER_CONFLICTS: ReadonlySet<OpName> = new Set<OpName>([
	'fs.write',
	'fs.mkdir',
	'fs.rename',
	'fs.delete',
	'fs.chmod',
	'fs.chmodTree',
	'fs.chown',
	'fs.uploadBegin',
	'fs.uploadEnd',
	'fs.extract',
	'fs.compress',
	'fs.transfer',
	'sqlite.copies',
	'sqlite.putBack',
	'users.delete',
	'apps.secure',
	'job.runSteps',
	'runtime.install',
	'runtime.remove',
	'php.install',
	'php.remove',
	'docker.compose',
	'docker.container.create',
	'docker.container.rename',
	'docker.image.remove',
	'docker.network.remove',
	'docker.network.update',
	'docker.volume.remove',
	'docker.volume.hold',
	'docker.exec',
	'docker.prune',
	'pm2.start',
	'restic.init',
	'restic.wipe',
	'restic.unlock',
	'restic.forget-snapshots',
	'restic.backup',
	'restic.restore',
	'restic.dump',
	'restic.check',
	'restic.repair',
	'restic.cache',
	'remotedisk.remove',
	'panel.release.remove'
]);
/** Of these only some actions: an app or a container may start and stop, not go. */
const CONFLICTING_ACTIONS: Partial<Record<OpName, readonly string[]>> = {
	'docker.container.action': ['remove'],
	'pm2.action': ['delete']
};
export const conflictsWithLeftovers = (op: OpName, params: unknown): boolean =>
	LEFTOVER_CONFLICTS.has(op) ||
	(CONFLICTING_ACTIONS[op]?.includes((params as { action: string }).action) ?? false);
export const HEAVY_PARALLEL = 4;
/** Heavy ops that may wait for a slot; past it a new one is refused at once instead of piling up. */
export const HEAVY_QUEUE_MAX = 64;

export class Limiter {
	private running = 0;
	private readonly waiting: (() => void)[] = [];

	constructor(
		private readonly max: number,
		private readonly maxWaiting = Infinity
	) {}

	get active(): number {
		return this.running;
	}
	get queued(): number {
		return this.waiting.length;
	}

	/** Runs `fn` when a slot is free; rejects without running when `signal` aborts first. */
	async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		const asked = performance.now();
		if (this.running >= this.max) {
			if (this.waiting.length >= this.maxWaiting)
				throw new AgentError('busy', 'too many heavy operations are waiting');
			await new Promise<void>((resolve, reject) => {
				const go = () => {
					signal?.removeEventListener('abort', drop);
					resolve();
				};
				const drop = () => {
					const i = this.waiting.indexOf(go);
					if (i >= 0) this.waiting.splice(i, 1);
					reject(new AgentError('cancelled', 'cancelled while waiting'));
				};
				if (signal?.aborted) return drop();
				signal?.addEventListener('abort', drop, { once: true });
				this.waiting.push(go);
			});
			// the place came from the one that finished: it is counted already
		} else this.running++;
		// the wait for a slot, 0 when one was free: the Server page shows its last minute
		opWait.add(performance.now() - asked);
		try {
			return await fn();
		} finally {
			// handed to the next in line as it is, never given back first: between giving back and the
			// waiter going on, a new caller found the place free and took it too, one over the limit
			const next = this.waiting.shift();
			if (next) next();
			else this.running--;
		}
	}
}

export const heavy = new Limiter(HEAVY_PARALLEL, HEAVY_QUEUE_MAX);

/**
 * Reads of backup repositories at once, each a restic of its own with the repository's index in its
 * memory: four of them beside everything else is more than a server of 1 GB has to give.
 * They also leave places for the other heavy reads when a remote repository is slow to answer.
 */
export const RESTIC_READS = 2;
const resticReads = new Limiter(RESTIC_READS, HEAVY_QUEUE_MAX);

/**
 * Searches walking the disk at once, and how many wait. Their line is in front of the heavy one:
 * inside it, two searches that only waited held half of its places, and every list of containers
 * and packages waited with them.
 */
const SEARCHES_AT_ONCE = 2;
export const SEARCH_WAIT_MAX = 8;
const searches = new Limiter(SEARCHES_AT_ONCE, SEARCH_WAIT_MAX);

/** Runs `fn` as the op asks for: at once, or in line with the other heavy ones. */
export function inLine<T>(op: OpName, fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
	if (!HEAVY_OPS.has(op)) return fn();
	const run = () => heavy.run(fn, signal);
	if (op === 'fs.search') return searches.run(run, signal);
	return op.startsWith('restic.') ? resticReads.run(run, signal) : run();
}
