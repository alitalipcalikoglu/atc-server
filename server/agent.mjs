// Minimal NDJSON client for the agent socket, used by the custom server (plain JS: it runs outside the Vite build).
// The panel's typed client is src/lib/server/agent/client.ts; this one only needs call + event streaming.
import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';

/** Same as MAX_FRAME_BYTES in src/lib/shared/agent/protocol.ts (a test keeps them equal). */
export const MAX_FRAME_BYTES = 1024 * 1024;
/** A call without an answer by then fails (and is cancelled on the agent); 0 waits for ever. */
export const CALL_TIMEOUT_MS = 15_000;

export function connectAgent(socketPath, { connect = createConnection } = {}) {
	const pending = new Map();
	let buffer = '';
	const sock = connect(socketPath);
	sock.setEncoding('utf8');
	const failAll = (msg, code = 'internal') => {
		for (const p of pending.values()) {
			clearTimeout(p.timer);
			p.reject(Object.assign(new Error(msg), { code }));
		}
		pending.clear();
	};
	sock.on('data', (chunk) => {
		buffer += chunk;
		// a line that never ends would grow without limit: the connection is dropped instead
		if (buffer.length > MAX_FRAME_BYTES && buffer.indexOf('\n') < 0) {
			buffer = '';
			failAll('agent frame too large', 'bad_request');
			sock.destroy();
			return;
		}
		let nl;
		while ((nl = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, nl);
			buffer = buffer.slice(nl + 1);
			if (!line.trim()) continue;
			if (line.length > MAX_FRAME_BYTES) continue;
			let frame;
			try {
				frame = JSON.parse(line);
			} catch {
				continue;
			}
			const p = pending.get(frame.id);
			if (!p) continue;
			if ('event' in frame) {
				p.onEvent?.(frame.event, frame.data);
				continue;
			}
			pending.delete(frame.id);
			clearTimeout(p.timer);
			if (frame.ok) p.resolve(frame.result);
			else
				p.reject(
					Object.assign(
						new Error(
							`${p.op}: ${frame.error.message}${frame.error.detail ? ' ' + JSON.stringify(frame.error.detail).slice(0, 300) : ''}`
						),
						{
							code: frame.error.code
						}
					)
				);
		}
	});
	sock.on('close', () => failAll('agent connection closed'));
	sock.on('error', (e) => failAll(`agent socket: ${e.message}`));
	const write = (frame) => {
		if (!sock.destroyed) sock.write(JSON.stringify(frame) + '\n');
	};
	return {
		ready: new Promise((resolve, reject) => {
			sock.once('connect', resolve);
			sock.once('error', reject);
		}),
		/** `timeoutMs`: 0 for a call that lasts as long as the shell (terminal.attach). */
		call(op, params = {}, onEvent, { timeoutMs = CALL_TIMEOUT_MS } = {}) {
			const id = randomUUID();
			return new Promise((resolve, reject) => {
				const timer =
					timeoutMs > 0
						? setTimeout(() => {
								if (!pending.delete(id)) return;
								write({ id: randomUUID(), op: 'agent.cancel', params: { id } });
								reject(
									Object.assign(new Error(`${op}: no answer from the agent`), { code: 'timeout' })
								);
							}, timeoutMs)
						: undefined;
				pending.set(id, { resolve, reject, onEvent, op, timer });
				write({ id, op, params });
			});
		},
		/** Stops reading the agent's output (the browser lags); `resume` reads on. */
		pause() {
			sock.pause();
		},
		resume() {
			sock.resume();
		},
		close() {
			sock.destroy();
		}
	};
}
