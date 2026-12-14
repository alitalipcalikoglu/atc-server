// A long-lived agent call on its own socket: closing the socket makes the agent abort the op.
// (The shared client socket cannot cancel one call without dropping every other call.)
import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { ops, type OpName, type OpParams, type OpResult } from '#lib/shared/agent/ops.js';
import { AgentError, MAX_FRAME_BYTES, serverFrame } from '#lib/shared/agent/protocol.js';
import { config } from '#lib/server/config.js';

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
	const id = randomUUID();
	const sock = createConnection(config.AGENT_SOCKET);
	sock.setEncoding('utf8');
	let buffer = '';
	let settled = false;
	let fail: (e: Error) => void = () => {};
	const done = new Promise<OpResult<N>>((resolve, reject) => {
		fail = (e) => {
			if (settled) return;
			settled = true;
			reject(e);
		};
		sock.once('connect', () => sock.write(JSON.stringify({ id, op, params }) + '\n'));
		sock.on('error', (e) =>
			fail(new AgentError('internal', `agent socket unavailable: ${e.message}`))
		);
		sock.on('close', () => fail(new AgentError('internal', 'agent connection closed')));
		sock.on('data', (chunk: string) => {
			buffer += chunk;
			if (buffer.length > MAX_FRAME_BYTES) {
				sock.destroy();
				return;
			}
			let nl: number;
			while ((nl = buffer.indexOf('\n')) >= 0) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				if (!line.trim()) continue;
				let frame;
				try {
					frame = serverFrame.safeParse(JSON.parse(line));
				} catch {
					continue;
				}
				if (!frame.success || frame.data.id !== id) continue;
				if ('event' in frame.data) {
					onEvent(frame.data.event, frame.data.data);
				} else if (!settled) {
					settled = true;
					if (frame.data.ok) resolve(ops[op].result.parse(frame.data.result) as OpResult<N>);
					else
						reject(
							new AgentError(
								frame.data.error.code,
								frame.data.error.message,
								frame.data.error.detail
							)
						);
					sock.destroy();
				}
			}
		});
	});
	// the caller may only call close(); never leave a rejection unhandled
	done.catch(() => {});
	return { done, close: () => sock.destroy() };
}
