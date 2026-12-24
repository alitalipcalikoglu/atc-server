// Unix-socket server: NDJSON framing, per-request validation, dispatch to ops.
import { onLiveDisk } from './disk-alive.ts';
import { guardDisk, type Guard } from './disk-guard.ts';
import { dockerRoot } from './ops/docker-engine.ts';
import { createServer, type Server, type Socket } from 'node:net';
import { chmod, chown, mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { getOp } from './ops/registry.ts';
import { claimAfterEnding, endingWork, resourcesOf } from './resource-lock.ts';
import { conflictsWithLeftovers, inLine } from './limiter.ts';
import { assertNoLeftovers } from './worker.ts';
import { runInWorker, WORKER_OPS } from './worker-process.ts';
import { isOpName } from '../../src/lib/shared/agent/ops.ts';
import {
	AgentError,
	FrameReader,
	frameLine,
	requestFrame,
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

function toAgentError(err: unknown): AgentError {
	if (err instanceof AgentError) return err;
	log.error({ err }, 'unhandled error in op');
	return new AgentError('internal', 'internal error');
}

export async function handleLine(
	sock: Socket,
	line: string,
	inflight: Map<string, AbortController>
) {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		send(sock, { id: '', ok: false, error: { code: 'bad_request', message: 'invalid JSON' } });
		return;
	}
	const req = requestFrame.safeParse(parsed);
	if (!req.success) {
		const id =
			typeof (parsed as { id?: unknown })?.id === 'string' ? (parsed as { id: string }).id : '';
		send(sock, { id, ok: false, error: { code: 'bad_request', message: 'invalid request frame' } });
		return;
	}
	const { id, op, params } = req.data;
	if (op === 'agent.cancel') {
		const target = (params as { id?: unknown } | undefined)?.id;
		const ac = typeof target === 'string' ? inflight.get(target) : undefined;
		ac?.abort();
		send(sock, { id, ok: true, result: { cancelled: !!ac } });
		return;
	}
	if (!isOpName(op)) {
		send(sock, { id, ok: false, error: { code: 'unknown_op', message: `unknown op ${op}` } });
		return;
	}
	const def = getOp(op);
	if (!def) {
		send(sock, {
			id,
			ok: false,
			error: { code: 'unknown_op', message: `op ${op} not implemented` }
		});
		return;
	}
	const p = def.params.safeParse(params ?? {});
	if (!p.success) {
		send(sock, {
			id,
			ok: false,
			error: { code: 'bad_request', message: 'invalid params', detail: p.error.issues }
		});
		return;
	}
	// one id, one operation: a second one under the same id would take over the first one's cancel
	// handle, and neither could be stopped any more (review)
	if (inflight.has(id)) {
		send(sock, { id, ok: false, error: { code: 'conflict', message: `id ${id} is in use` } });
		return;
	}
	if (inflight.size >= MAX_INFLIGHT) {
		send(sock, {
			id,
			ok: false,
			error: { code: 'busy', message: 'too many operations on this connection' }
		});
		return;
	}
	if (conflictsWithLeftovers(op, p.data))
		try {
			assertNoLeftovers();
		} catch (err) {
			const { code, message, detail } = toAgentError(err);
			send(sock, { id, ok: false, error: { code, message, detail } });
			return;
		}
	// review: registered before its resources are known, so a cancel (or the panel going away) while
	// they are worked out reaches it, and it never starts for nobody
	const ac = new AbortController();
	inflight.set(id, ac);
	let resources: Awaited<ReturnType<typeof resourcesOf>>;
	try {
		resources = await resourcesOf(op, p.data);
	} catch (err) {
		inflight.delete(id);
		const e = toAgentError(err);
		send(sock, { id, ok: false, error: { code: e.code, message: e.message, detail: e.detail } });
		return;
	}
	if (ac.signal.aborted) {
		inflight.delete(id);
		send(sock, {
			id,
			ok: false,
			error: { code: 'cancelled', message: 'cancelled before it began' }
		});
		return;
	}
	const claim = await claimAfterEnding(resources);
	if (typeof claim !== 'function') {
		inflight.delete(id);
		send(sock, {
			id,
			ok: false,
			error: {
				code: 'conflict',
				message: `another operation on ${claim.busy} is running`,
				detail: { resource: claim.busy }
			}
		});
		return;
	}
	// told to stop, it still holds its resources until its work has really ended
	let ended: (() => void) | null = null;
	const stopping = (): void => void (ended ??= endingWork());
	if (ac.signal.aborted) stopping();
	else ac.signal.addEventListener('abort', stopping, { once: true });
	const started = process.hrtime.bigint();
	let guard: Guard | null = null;
	try {
		guard = await guardDisk(op, p.data as never, () => ac.abort(), {
			docker: async () => [await dockerRoot(), '/var/lib/containerd']
		});
		const ctx = {
			id,
			emit: (event: 'log' | 'progress', data: unknown) => {
				if (event === 'progress') guard?.seen(data);
				send(sock, { id, event, data });
			},
			room: (bytes: number) => guard?.room(bytes) ?? Promise.resolve(),
			signal: ac.signal,
			backlog: () => sock.writableLength,
			onDrain: (fn: () => void) => void sock.once('drain', fn)
		};
		const run = (): Promise<unknown> =>
			withSignal(ac.signal, () =>
				WORKER_OPS.has(op)
					? runInWorker(op, p.data, ctx)
					: (def.handler as (a: unknown, c: unknown) => Promise<unknown>)(p.data, ctx)
			);
		// a read of a path the user named: not begun on a disk that does not answer, and given up
		// at its limit, so that its place in the line is free again
		const result: unknown = await inLine(op, () => onLiveDisk(op, p.data as never, run), ac.signal);
		// stopped for the disk: a job that says "not ok" was not at fault itself
		const full = guard.end();
		if ((result as { ok?: unknown } | null)?.ok === false) {
			const why = full ?? (await guard.why());
			if (why) throw why;
		}
		const checked = def.result.safeParse(result);
		if (!checked.success) {
			log.error({ op, issues: checked.error.issues }, 'op returned a result that fails its schema');
			send(sock, {
				id,
				ok: false,
				error: { code: 'internal', message: 'result failed validation' }
			});
			return;
		}
		send(sock, { id, ok: true, result: checked.data });
	} catch (err) {
		// what was stopped says "cancelled"; the disk is why
		const e = guard?.end() ?? (await guard?.why()) ?? toAgentError(err);
		send(sock, { id, ok: false, error: { code: e.code, message: e.message, detail: e.detail } });
	} finally {
		guard?.end();
		(ended as (() => void) | null)?.();
		claim();
		inflight.delete(id);
		const ms = Number(process.hrtime.bigint() - started) / 1e6;
		// Routine ops (stats every 5 s) stay out of the journal; slow ones are worth a line.
		log[ms > 1000 ? 'info' : 'debug']({ op, ms: Math.round(ms) }, 'op');
	}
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
