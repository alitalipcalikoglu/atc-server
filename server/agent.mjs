// Minimal NDJSON client for the agent socket, used by the custom server (plain JS: it runs outside the Vite build).
// The panel's typed client is src/lib/server/agent/client.ts; this one only needs call + event streaming.
import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';

export function connectAgent(socketPath) {
	const pending = new Map();
	let buffer = '';
	const sock = createConnection(socketPath);
	sock.setEncoding('utf8');
	sock.on('data', (chunk) => {
		buffer += chunk;
		let nl;
		while ((nl = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, nl);
			buffer = buffer.slice(nl + 1);
			if (!line.trim()) continue;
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
	const failAll = (msg) => {
		for (const p of pending.values()) p.reject(new Error(msg));
		pending.clear();
	};
	sock.on('close', () => failAll('agent connection closed'));
	sock.on('error', (e) => failAll(`agent socket: ${e.message}`));
	return {
		ready: new Promise((resolve, reject) => {
			sock.once('connect', resolve);
			sock.once('error', reject);
		}),
		call(op, params = {}, onEvent) {
			const id = randomUUID();
			return new Promise((resolve, reject) => {
				pending.set(id, { resolve, reject, onEvent, op });
				sock.write(JSON.stringify({ id, op, params }) + '\n');
			});
		},
		close() {
			sock.destroy();
		}
	};
}
