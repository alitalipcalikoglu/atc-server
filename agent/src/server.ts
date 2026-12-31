// Unix-socket server: NDJSON framing, per-request validation, dispatch to ops.
import { onLiveDisk } from './disk-alive.ts';
import { diskVerdict, guardDisk, type Guard } from './disk-guard.ts';
import { guardMemory } from './memory-guard.ts';
import { dockerRoot } from './ops/docker-engine.ts';
import { createServer, type Server, type Socket } from 'node:net';
import { chmod, chown, mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { getOp } from './ops/registry.ts';
import { claimAfterEnding, endingWork, resourcesOf } from './resource-lock.ts';
import { conflictsWithLeftovers, inLine } from './limiter.ts';
import { assertNoLeftovers } from './worker.ts';
import { WORKER_OPS } from './worker-process.ts';
import { runInWorker } from './worker-rpc.ts';
import { isOpName, type OpName } from '../../src/lib/shared/agent/ops.ts';
import {
	AgentError,
	FrameReader,
	frameLine,
	requestFrame,
	type AgentErrorCode,
	type ServerFrame
} from '../../src/lib/shared/agent/protocol.ts';
import { log } from './log.ts';
import { withSignal } from './cancel.ts';

export type ServerOptions = {
	socketPath: string;
	/** Numeric gid that may connect (the panel's group); mode becomes 0660. */
	gid?: number;
};

/** When a frame that was too long was last written down: one line a minute says enough. */
let tooLongAt = 0;

function send(sock: Socket, frame: ServerFrame) {
	if (sock.destroyed || !sock.writable) return;
	const line = frameLine(frame, () => {
		const now = Date.now();
		if (now - tooLongAt < 60_000) return;
		tooLongAt = now;
		log.warn({ id: frame.id, kind: 'event' in frame ? frame.event : 'answer' }, 'frame too long');
	});
	if (line !== null) sock.write(line);
}

/**
 * Bytes of events that may wait for the panel to read them. Events were written whatever the
 * reader did: a log that ran faster than it was read (a build, a container that prints in a loop)
 * grew in the agent's memory without a bound.
 */
export const EVENT_BACKLOG_MAX = 8 * 1024 * 1024;
/**
 * What becomes of an event while that much waits. Who follows a log is ended: the page asks again
 * and gets the last lines. Nothing of any other operation is ever left out: its events are its
 * answer (the pages of a list, the lines of a command the panel parses), and the ones that write
 * much wait for the reader themselves (output-flow.ts, `onDrain`).
 */
export const eventFate = (backlog: number, follower: boolean): 'send' | 'end' =>
	follower && backlog > EVENT_BACKLOG_MAX ? 'end' : 'send';

/**
 * Calls `fn` once when the socket has room again, and also when it closed or the operation was
 * stopped: a wait for room on a connection that went away never ended, and held the file it read
 * from open.
 */
export function whenRoom(sock: Socket, signal: AbortSignal, fn: () => void): void {
	const once = (): void => {
		sock.off('drain', once);
		sock.off('close', once);
		signal.removeEventListener('abort', once);
		fn();
	};
	if (sock.destroyed || signal.aborted) return void fn();
	sock.once('drain', once);
	sock.once('close', once);
	signal.addEventListener('abort', once, { once: true });
}

function toAgentError(err: unknown): AgentError {
	if (err instanceof AgentError) return err;
	log.error({ err }, 'unhandled error in op');
	return new AgentError('internal', 'internal error');
}

/** The answer to a request that is not served. */
function refuse(sock: Socket, id: string, code: AgentErrorCode, message: string, detail?: unknown) {
	send(sock, {
		id,
		ok: false,
		error: { code, message, ...(detail === undefined ? {} : { detail }) }
	});
}
/** The same for something that was thrown. */
function refuseWith(sock: Socket, id: string, e: AgentError): void {
	refuse(sock, id, e.code, e.message, e.detail);
}

type Request = {
	id: string;
	op: OpName;
	def: NonNullable<ReturnType<typeof getOp>>;
	data: unknown;
};

/** Reads a request and decides whether it may begin; null when it has its answer already. */
function admit(sock: Socket, line: string, inflight: Map<string, AbortController>): Request | null {
	const no = (id: string, code: AgentErrorCode, message: string, detail?: unknown): null => {
		refuse(sock, id, code, message, detail);
		return null;
	};
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return no('', 'bad_request', 'invalid JSON');
	}
	const req = requestFrame.safeParse(parsed);
	if (!req.success) {
		const given = (parsed as { id?: unknown } | null)?.id;
		return no(typeof given === 'string' ? given : '', 'bad_request', 'invalid request frame');
	}
	const { id, op, params } = req.data;
	if (op === 'agent.cancel') {
		const target = (params as { id?: unknown } | undefined)?.id;
		const ac = typeof target === 'string' ? inflight.get(target) : undefined;
		ac?.abort();
		send(sock, { id, ok: true, result: { cancelled: !!ac } });
		return null;
	}
	if (!isOpName(op)) return no(id, 'unknown_op', `unknown op ${op}`);
	const def = getOp(op);
	if (!def) return no(id, 'unknown_op', `op ${op} not implemented`);
	const p = def.params.safeParse(params ?? {});
	if (!p.success) return no(id, 'bad_request', 'invalid params', p.error.issues);
	// one id, one operation: a second one under the same id would take over the first one's cancel
	// handle, and neither could be stopped any more
	if (inflight.has(id)) return no(id, 'conflict', `id ${id} is in use`);
	if (inflight.size >= MAX_INFLIGHT)
		return no(id, 'busy', 'too many operations on this connection');
	if (conflictsWithLeftovers(op, p.data))
		try {
			assertNoLeftovers();
		} catch (err) {
			refuseWith(sock, id, toAgentError(err));
			return null;
		}
	return { id, op, def, data: p.data };
}

export async function handleLine(
	sock: Socket,
	line: string,
	inflight: Map<string, AbortController>
) {
	const request = admit(sock, line, inflight);
	if (!request) return;
	const { id, op, data } = request;
	// registered before its resources are known, so a cancel (or the panel going away) while they are
	// worked out reaches it, and it never starts for nobody
	const ac = new AbortController();
	inflight.set(id, ac);
	if (isFollower(op)) followers.add(ac);
	try {
		const resources = await resourcesOf(op, data as never);
		if (ac.signal.aborted) throw new AgentError('cancelled', 'cancelled before it began');
		const claim = await claimAfterEnding(resources);
		if (typeof claim !== 'function')
			throw new AgentError('conflict', `another operation on ${claim.busy} is running`, {
				resource: claim.busy
			});
		await perform(sock, request, ac, claim);
	} catch (err) {
		refuseWith(sock, id, toAgentError(err));
	} finally {
		inflight.delete(id);
		followers.delete(ac);
	}
}

/** Runs an operation that holds its resources, answers it, and gives them back (`release`). */
async function perform(
	sock: Socket,
	{ id, op, def, data }: Request,
	ac: AbortController,
	release: () => void
): Promise<void> {
	// told to stop, it still holds its resources until its work has really ended
	let ended: (() => void) | null = null;
	const stopping = (): void => void (ended ??= endingWork());
	if (ac.signal.aborted) stopping();
	else ac.signal.addEventListener('abort', stopping, { once: true });
	const started = process.hrtime.bigint();
	let guard: Guard | null = null;
	try {
		await guardMemory(op, data as never);
		guard = await guardDisk(op, data as never, () => ac.abort(), {
			docker: async () => [await dockerRoot(), '/var/lib/containerd']
		});
		// the wait for the resources and the guards take seconds: what was told to stop meanwhile was
		// begun all the same, and an op that writes a file by itself does not look at the signal
		if (ac.signal.aborted) throw new AgentError('cancelled', 'cancelled before it began');
		const follower = isFollower(op);
		const ctx = {
			id,
			emit: (event: 'log' | 'progress', data: unknown) => {
				if (event === 'progress') guard?.seen(data);
				if (eventFate(sock.writableLength, follower) === 'end') return ac.abort();
				send(sock, { id, event, data });
			},
			room: (bytes: number) => guard?.room(bytes) ?? Promise.resolve(),
			signal: ac.signal,
			backlog: () => sock.writableLength,
			onDrain: (fn: () => void) => whenRoom(sock, ac.signal, fn)
		};
		const run = (): Promise<unknown> =>
			withSignal(ac.signal, () =>
				WORKER_OPS.has(op)
					? runInWorker(op, data, ctx)
					: (def.handler as (a: unknown, c: unknown) => Promise<unknown>)(data, ctx)
			);
		// a read of a path the user named: not begun on a disk that does not answer, and given up
		// at its limit, so that its place in the line is free again
		const result: unknown = await inLine(op, () => onLiveDisk(op, data as never, run), ac.signal);
		const why = await diskVerdict(result, guard);
		if (why) throw why;
		const checked = def.result.safeParse(result);
		if (!checked.success) {
			log.error({ op, issues: checked.error.issues }, 'op returned a result that fails its schema');
			refuse(sock, id, 'internal', 'result failed validation');
			return;
		}
		send(sock, { id, ok: true, result: checked.data });
	} catch (err) {
		// what was stopped says "cancelled"; the disk is why
		const e = guard?.end() ?? (await guard?.why()) ?? toAgentError(err);
		refuseWith(sock, id, e);
	} finally {
		guard?.end();
		(ended as (() => void) | null)?.();
		release();
		const ms = Number(process.hrtime.bigint() - started) / 1e6;
		// Routine ops (stats every 5 s) stay out of the journal; slow ones are worth a line.
		log[ms > 1000 ? 'info' : 'debug']({ op, ms: Math.round(ms) }, 'op');
	}
}

/** Operations that follow something for as long as somebody listens, and never end by themselves. */
export const isFollower = (op: string): boolean => op.endsWith('.follow');
const followers = new Set<AbortController>();
/**
 * Ends what follows a log or the events, at the agent's stop. Each of them holds a program
 * (`journalctl -f`, `tail -F`) that only its own signal ends, and systemd ends the agent alone
 * (`KillMode=process`, so that work under way lives on): they stayed behind at every restart.
 * Returns how many were ended.
 */
export function endFollowers(): number {
	const n = followers.size;
	for (const ac of followers) ac.abort();
	followers.clear();
	return n;
}

const connections = new Set<Map<string, AbortController>>();
/** How many operations run right now, over every connection. */
export const opsRunning = (): number => {
	let n = 0;
	for (const inflight of connections) n += inflight.size;
	return n;
};

/** Operations one connection may have running at once; the panel's own stays far below. */
export const MAX_INFLIGHT = 1024;

function attach(sock: Socket) {
	sock.setEncoding('utf8');
	// every operation that waits for the panel to read listens for it (output-flow.ts)
	sock.setMaxListeners(0);
	const frames = new FrameReader();
	const inflight = new Map<string, AbortController>();
	connections.add(inflight);
	sock.on('data', (chunk: string) => {
		if (
			frames.push(
				chunk,
				(line) =>
					// it answers its own failures; what still leaves it (the answer itself could not be
					// made) is one request lost, written down, and no reason for the agent to end
					void handleLine(sock, line, inflight).catch((err: unknown) =>
						log.error({ err }, 'a request ended outside its own handling')
					)
			)
		)
			return;
		log.warn('client frame too large, closing');
		sock.destroy();
	});
	sock.on('close', () => {
		for (const ac of inflight.values()) ac.abort();
		inflight.clear();
		connections.delete(inflight);
	});
	sock.on('error', (err) => log.warn({ err }, 'client socket error'));
}

export async function startServer(opts: ServerOptions): Promise<Server> {
	await mkdir(dirname(opts.socketPath), { recursive: true, mode: 0o750 });
	await rm(opts.socketPath, { force: true });
	const server = createServer(attach);
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(opts.socketPath, () => {
			server.off('error', reject);
			resolve();
		});
	});
	if (opts.gid !== undefined) {
		await chown(opts.socketPath, 0, opts.gid);
		await chmod(opts.socketPath, 0o660);
	} else {
		await chmod(opts.socketPath, 0o600);
	}
	log.info({ socket: opts.socketPath, gid: opts.gid }, 'agent listening');
	return server;
}
