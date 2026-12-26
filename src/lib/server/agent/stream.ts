// A long-lived agent call on its own socket: closing the socket makes the agent abort the op.
// (The shared client socket cannot cancel one call without dropping every other call.)
import { errMessage } from '#lib/shared/error-message.js';
import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { ops, type OpName, type OpParams, type OpResult } from '#lib/shared/agent/ops.js';
import { AgentError, FrameReader, frameIdOf, serverFrame } from '#lib/shared/agent/protocol.js';
import { config } from '#lib/server/config.js';
import { standInFor } from '#lib/server/agent/stand-ins.js';
import { fake } from '#lib/server/fake.js';

export type AgentStream<N extends OpName> = {
	/** Settles when the op ends (or the stream is closed, which rejects with `internal`). */
	done: Promise<OpResult<N>>;
	close: () => void;
};

export function streamOp<N extends OpName>(
	op: N,
	params: OpParams<N>,
	onEvent: (event: string, data: unknown) => void
): AgentStream<N> {
	ops[op].params.parse(params);
	const standIn = fake() ? standInFor(op) : null;
	if (standIn) {
		const stop = new AbortController();
		const { signal } = stop;
		const done = standIn.then((a) =>
			a.call(op, params, { signal, onEvent: (e, d) => void (signal.aborted || onEvent(e, d)) })
		);
		done.catch(() => {});
		return { done, close: () => stop.abort() };
	}
	const id = randomUUID();
	const sock = createConnection(config.AGENT_SOCKET);
	sock.setEncoding('utf8');
	let settled = false;
	let fail: (e: Error) => void = () => {};
	// an event that is too long is left out and the stream goes on; an answer that long ends it
	const frames = new FrameReader((start) => {
		if (frameIdOf(start) !== id || /^[^,]*,"event":/.test(start)) return;
		fail(new AgentError('internal', 'the answer of the agent is longer than a frame may be'));
		sock.destroy();
	});
	const done = new Promise<OpResult<N>>((resolve, reject) => {
		fail = (e) => {
			if (settled) return;
			settled = true;
			reject(e);
		};
		sock.once('connect', () => sock.write(JSON.stringify({ id, op, params }) + '\n'));
		sock.on('error', (e) =>
			fail(
				new AgentError('internal', `agent socket unavailable: ${e.message}`, { unreachable: true })
			)
		);
		sock.on('close', () =>
			fail(new AgentError('internal', 'agent connection closed', { unreachable: true, lost: true }))
		);
		const onLine = (line: string): void => {
			let frame;
			try {
				frame = serverFrame.safeParse(JSON.parse(line));
			} catch {
				return;
			}
			if (!frame.success || frame.data.id !== id) return;
			if ('event' in frame.data) {
				onEvent(frame.data.event, frame.data.data);
			} else if (!settled) {
				settled = true;
				if (frame.data.ok) resolve(ops[op].result.parse(frame.data.result) as OpResult<N>);
				else
					reject(
						new AgentError(frame.data.error.code, frame.data.error.message, frame.data.error.detail)
					);
				sock.destroy();
			}
		};
		sock.on('data', (chunk: string) => void frames.push(chunk, onLine));
	});
	// the caller may only call close(); never leave a rejection unhandled
	done.catch(() => {});
	return { done, close: () => sock.destroy() };
}

/** Why a followed stream is over, for the page that showed it. */
export type FollowEnd = { reason: 'ended' | 'failed'; message?: string };

/**
 * Follows a stream of the agent for a page. `onEnd` when the agent ends it on its own (the
 * container or the app stopped, the agent restarted): the three log pages only ever got the way to
 * close it, so a stream that was over stayed open towards the browser, silent, and the browser
 * had no reason to ask again (audit 2026-12-23). Not called after `close()`.
 */
export function followOp<N extends OpName>(
	op: N,
	params: OpParams<N>,
	onEvent: (event: string, data: unknown) => void,
	onEnd?: (end: FollowEnd) => void,
	open: typeof streamOp = streamOp
): () => void {
	let closed = false;
	const stream = open(op, params, onEvent);
	void stream.done.then(
		() => !closed && onEnd?.({ reason: 'ended' }),
		(err: unknown) => !closed && onEnd?.({ reason: 'failed', message: errMessage(err) })
	);
	return () => {
		closed = true;
		stream.close();
	};
}
