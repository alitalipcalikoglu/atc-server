// Panel-side client for the root agent. One lazily opened socket, request/response by id.
import type { AgentLike } from './agent-like.js';
import { formatBytes } from '#lib/format.js';
import { noSpaceText } from '#lib/server/platform/room.js';
import { pageReadSignal } from '#lib/server/platform/page-read.js';
import { createConnection, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { agentHooks } from '#lib/server/agent/hooks.js';
import { standInFor } from '#lib/server/agent/stand-ins.js';
import { fake } from '#lib/server/fake.js';
import { ops, type OpName, type OpParams, type OpResult } from '#lib/shared/agent/ops.js';
import {
	AgentError,
	FrameReader,
	frameIdOf,
	MAX_FRAME_BYTES,
	serverFrame
} from '#lib/shared/agent/protocol.js';
import { config } from '#lib/server/config.js';
import { log } from '#lib/server/log.js';
import * as m from '#lib/paraglide/messages.js';
import { agentCallTimes } from '#lib/server/platform/self-stats.js';

/** The agent refused an op because another one changes the same resource: said for the page. */
export function resourceBusyText(detail: unknown): string | null {
	const r = (detail as { resource?: unknown } | null | undefined)?.resource;
	if (typeof r !== 'string') return null;
	return m.agent_error_resource_busy({ name: r });
}

/** The agent refused an op it has no room for now. */
const busyText = (detail: unknown): string =>
	(detail as { leftover?: unknown } | null | undefined)?.leftover === true
		? m.agent_error_leftover()
		: m.agent_error_busy();

function spaceText(detail: unknown): string | null {
	const d = (
		detail as {
			disk?: { path?: unknown; free?: unknown; need?: unknown; tight?: unknown };
		} | null
	)?.disk;
	if (typeof d?.path !== 'string' || typeof d.free !== 'number' || typeof d.need !== 'number')
		return null;
	return noSpaceText({
		path: d.path,
		free: d.free,
		need: d.need,
		...(d.tight === 'inodes' ? { tight: 'inodes' as const } : {})
	});
}

/** The agent did not begin work the server has too little memory for (agent/src/memory-guard.ts). */
export function memoryText(detail: unknown): string | null {
	const d = (detail as { memory?: { free?: unknown; need?: unknown; total?: unknown } } | null)
		?.memory;
	if (typeof d?.free !== 'number' || typeof d.need !== 'number' || typeof d.total !== 'number')
		return null;
	return m.agent_error_no_memory({
		free: formatBytes(d.free),
		need: formatBytes(d.need),
		total: formatBytes(d.total)
	});
}

/** The agent did not read a path because the disk it is on does not answer. */
export function deadDiskText(detail: unknown): string | null {
	const path = (detail as { deadDisk?: unknown } | null)?.deadDisk;
	return typeof path === 'string' ? m.agent_error_dead_disk({ path }) : null;
}

/** The agent did not take a Node release because of the signature on its list of sums. */
export function signatureText(detail: unknown): string | null {
	const d = detail as { reason?: unknown; why?: unknown; version?: unknown; key?: unknown } | null;
	if (d?.reason !== 'signature') return null;
	const version = typeof d.version === 'string' ? d.version : '';
	if (d.why === 'unknown_key')
		return m.agent_error_node_key_unknown({
			version,
			key: typeof d.key === 'string' ? d.key : '?'
		});
	if (d.why === 'missing') return m.agent_error_node_unsigned({ version });
	if (d.why === 'no_verifier') return m.agent_error_node_no_verifier({ version });
	return m.agent_error_node_signature_bad({ version });
}

/** An account could not be deleted: whether it can sign in as before or is left shut out. */
export function accountKeptText(detail: unknown): string | null {
	const k = (detail as { accountKept?: { name: string; why: string; shut: string | null } } | null)
		?.accountKept;
	if (!k) return null;
	return k.shut === null
		? m.agent_error_account_kept({ name: k.name, why: k.why })
		: m.agent_error_account_shut({ name: k.name, why: k.why, left: k.shut });
}

/** Some of what was to be deleted is gone and some is not: which, as far as names fit in a message. */
export function partlyDeletedText(detail: unknown): string | null {
	const p = (detail as { partly?: Partly } | null | undefined)?.partly;
	if (!p) return null;
	const some = (names: string[], all: number) =>
		names.slice(0, 5).join(', ') + (all > 5 ? ` (+${all - 5})` : '');
	return m.agent_error_partly_deleted({
		deleted: p.counts.deleted ? some(p.deleted, p.counts.deleted) : '-',
		left: some(
			p.left.map((l) => l.why),
			p.counts.left
		)
	});
}
type Partly = {
	deleted: string[];
	left: { path: string; why: string }[];
	counts: { deleted: number; left: number };
};

export type { AgentLike };

type Pending = {
	resolve: (v: unknown) => void;
	reject: (e: Error) => void;
	onEvent?: (event: string, data: unknown) => void;
	timer: NodeJS.Timeout;
	/** Something came from the agent for this request (`idleMs`). */
	heard?: () => void;
};

const DEFAULT_TIMEOUT_MS = 15_000;

class AgentClient {
	private socket: Socket | null = null;
	private connecting: Promise<Socket> | null = null;
	private frames = this.reader();
	private readonly pending = new Map<string, Pending>();

	private connect(): Promise<Socket> {
		if (this.socket && !this.socket.destroyed) return Promise.resolve(this.socket);
		if (this.connecting) return this.connecting;
		this.connecting = new Promise<Socket>((resolve, reject) => {
			const sock = createConnection(config.AGENT_SOCKET);
			sock.setEncoding('utf8');
			const fail = (err: Error) => {
				this.connecting = null;
				reject(
					new AgentError('internal', `agent socket unavailable: ${err.message}`, {
						unreachable: true
					})
				);
			};
			sock.once('error', fail);
			sock.once('connect', () => {
				sock.off('error', fail);
				sock.on('error', (err) => log.warn({ err }, 'agent socket error'));
				sock.on('data', (chunk: string) => this.onData(chunk));
				sock.on('close', () => this.onClose());
				this.socket = sock;
				this.connecting = null;
				resolve(sock);
			});
		});
		return this.connecting;
	}

	private onData(chunk: string) {
		this.frames.push(chunk, (line) => this.onFrame(line));
	}

	/**
	 * A reader that leaves a frame that is too long out and keeps the connection. It used to be
	 * closed over one, and every backup and deploy that ran on it ended as failed.
	 * The request whose answer it was fails alone; an event is only left out.
	 */
	private reader(): FrameReader {
		return new FrameReader((start) => {
			const id = frameIdOf(start);
			const p = id === null ? undefined : this.pending.get(id);
			const event = /^[^,]*,"event":/.test(start);
			log.error({ id, event, known: p !== undefined }, 'agent frame too large, left out');
			if (!p || id === null || event) return;
			clearTimeout(p.timer);
			this.pending.delete(id);
			p.reject(new AgentError('internal', 'the answer of the agent is longer than a frame may be'));
		});
	}

	private onFrame(line: string) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			log.error('agent sent invalid JSON');
			return;
		}
		const frame = serverFrame.safeParse(parsed);
		if (!frame.success) {
			log.error({ issues: frame.error.issues }, 'agent sent an invalid frame');
			return;
		}
		const p = this.pending.get(frame.data.id);
		if (!p) return;
		if ('event' in frame.data) {
			p.heard?.();
			p.onEvent?.(frame.data.event, frame.data.data);
			return;
		}
		clearTimeout(p.timer);
		this.pending.delete(frame.data.id);
		if (frame.data.ok) p.resolve(frame.data.result);
		else
			p.reject(
				new AgentError(
					frame.data.error.code,
					frame.data.error.code === 'busy'
						? busyText(frame.data.error.detail)
						: frame.data.error.code === 'no_space'
							? (spaceText(frame.data.error.detail) ?? frame.data.error.message)
							: (memoryText(frame.data.error.detail) ??
								resourceBusyText(frame.data.error.detail) ??
								deadDiskText(frame.data.error.detail) ??
								signatureText(frame.data.error.detail) ??
								partlyDeletedText(frame.data.error.detail) ??
								accountKeptText(frame.data.error.detail) ??
								frame.data.error.message),
					frame.data.error.detail
				)
			);
	}

	private onClose() {
		this.socket = null;
		this.frames = this.reader();
		for (const [id, p] of this.pending) {
			clearTimeout(p.timer);
			p.reject(
				new AgentError('internal', 'agent connection closed', { unreachable: true, lost: true })
			);
			this.pending.delete(id);
		}
	}

	async call<N extends OpName>(
		op: N,
		params: OpParams<N>,
		opts: {
			timeoutMs?: number;
			/**
			 * Gives up when the agent sent nothing for this request for this long, instead of after
			 * `timeoutMs` in all: for work that has no fair limit on its whole time but says how it is
			 * getting on (a stack that brings big images over a slow line).
			 */
			idleMs?: number;
			onEvent?: (event: string, data: unknown) => void;
			/** Aborting sends agent.cancel for this op and rejects with code 'cancelled'. */
			signal?: AbortSignal;
		} = {}
	): Promise<OpResult<N>> {
		const def = ops[op];
		def.params.parse(params);
		const id = randomUUID();
		const line = JSON.stringify({ id, op, params }) + '\n';
		// the agent ends the connection over a longer line, and with it every other request on it
		if (line.length > MAX_FRAME_BYTES || Buffer.byteLength(line) > MAX_FRAME_BYTES)
			throw new AgentError('bad_request', `agent op ${op}: request too large`);
		// a page read the browser gave up on stops its agent work too (page-read.ts)
		opts = { ...opts, signal: opts.signal ?? pageReadSignal() };
		const standIn = fake() ? standInFor(op) : null;
		if (standIn) {
			const answer = await (await standIn).call(op, params, opts);
			for (const hook of agentHooks.done) hook(op);
			return answer;
		}
		const sock = await this.connect();
		const sent = performance.now();
		const onAbort = () => {
			const p = this.pending.get(id);
			if (!p) return;
			clearTimeout(p.timer);
			this.pending.delete(id);
			p.reject(new AgentError('cancelled', `agent op ${op} cancelled`));
			if (this.socket === sock && !sock.destroyed)
				sock.write(JSON.stringify({ id: randomUUID(), op: 'agent.cancel', params: { id } }) + '\n');
		};
		if (opts.signal?.aborted) throw new AgentError('cancelled', `agent op ${op} cancelled`);
		opts.signal?.addEventListener('abort', onAbort, { once: true });
		const raw = await new Promise<unknown>((resolve, reject) => {
			const giveUp = (): void => {
				this.pending.delete(id);
				reject(new AgentError('timeout', `agent op ${op} timed out`));
				// the agent stops the work too, instead of finishing it for nobody
				if (this.socket === sock && !sock.destroyed)
					sock.write(
						JSON.stringify({ id: randomUUID(), op: 'agent.cancel', params: { id } }) + '\n'
					);
			};
			const waiting: Pending = {
				resolve,
				reject,
				onEvent: opts.onEvent,
				timer: setTimeout(giveUp, opts.idleMs ?? opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
			};
			const { idleMs } = opts;
			if (idleMs !== undefined)
				waiting.heard = () => {
					clearTimeout(waiting.timer);
					waiting.timer = setTimeout(giveUp, idleMs);
				};
			this.pending.set(id, waiting);
			sock.write(line);
		}).finally(() => opts.signal?.removeEventListener('abort', onAbort));
		const result = def.result.parse(raw) as OpResult<N>;
		// ordinary calls only: streams and long work (builds, backups) are slow by design
		if (!opts.onEvent && (opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) <= DEFAULT_TIMEOUT_MS)
			agentCallTimes.add(performance.now() - sent);
		for (const hook of agentHooks.done) hook(op);
		return result;
	}

	/** True when the agent answers a ping; never throws. */
	async available(): Promise<boolean> {
		try {
			await this.call('agent.ping', {}, { timeoutMs: 2000 });
			return true;
		} catch {
			return false;
		}
	}
}

export const agent = new AgentClient();
