// File calls on a disk that does not answer (an NFS share mounted `hard` by hand, a FUSE mount that
// hangs) neither end nor can be taken back: each holds one of the agent's threads, and the request
// that made it its place among the heavy ones, until the agent is started again. Audit 2026-12-23:
// four clicks on a dead folder stopped every heavy read of the panel.
// So a request that reads a path somebody typed asks first whether the disk answers (the question
// of disk-ask.ts: few threads, a time limit, a rest for a disk that was late), and a short read is
// given up after a time: its call may hang on, but the request ends and gives its place back.
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import type { OpName, OpParams } from '../../src/lib/shared/agent/ops.ts';
import { askDisk, type DiskAsk } from '../../src/lib/shared/node/disk-ask.ts';

/** How long a read that is over in milliseconds on a working disk may take. */
export const READ_DEADLINE_MS = 60_000;

type Reads = { [N in OpName]?: (p: OpParams<N>) => { paths: string[]; deadline?: boolean } };
/**
 * The requests that read a path of the user's. `deadline`: over at once on a disk that works; the
 * others (a count of a tree, a search, a download) take as long as there is to read, and are only
 * asked about their disk before they begin.
 */
export const USER_READS: Reads = {
	'fs.stat': (p) => ({ paths: [p.path], deadline: true }),
	'fs.realpath': (p) => ({ paths: p.paths, deadline: true }),
	'fs.list': (p) => ({ paths: [p.path], deadline: true }),
	'fs.read': (p) => ({ paths: [p.path], deadline: true }),
	'fs.hashes': (p) => ({ paths: p.paths, deadline: true }),
	'fs.strayLinks': (p) => ({ paths: [p.path] }),
	'fs.download': (p) => ({ paths: [p.path] }),
	'fs.du': (p) => ({ paths: [p.path] }),
	'fs.search': (p) => ({ paths: [p.path] })
};

const dead = (path: string): AgentError =>
	new AgentError('timeout', `${path}: the disk it is on does not answer`, { deadDisk: path });

/** Rejects when the disk `path` lies on does not answer; a path that is not there is no dead disk. */
export async function diskAnswers(path: string, ask: DiskAsk = askDisk): Promise<void> {
	const answer = await ask(path).catch(() => undefined);
	if (answer === null) throw dead(path);
}

/** `work`, given up after `ms`: what it waits for cannot be stopped, the wait for it can. */
export function within<T>(ms: number, work: Promise<T>, late: () => Error): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(late()), ms);
		timer.unref();
	});
	// what ends after the limit ends unheard
	work.catch(() => undefined);
	return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/** Runs a request as its reads of the user's paths allow; every other request as it is. */
export async function onLiveDisk<N extends OpName, T>(
	op: N,
	params: OpParams<N>,
	run: () => Promise<T>,
	{ ask, deadlineMs = READ_DEADLINE_MS }: { ask?: DiskAsk; deadlineMs?: number } = {}
): Promise<T> {
	const reads = USER_READS[op]?.(params);
	if (!reads) return run();
	for (const path of reads.paths.slice(0, 8)) await diskAnswers(path, ask);
	if (!reads.deadline) return run();
	return within(deadlineMs, run(), () => dead(reads.paths[0] ?? ''));
}
