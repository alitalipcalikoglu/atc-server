// Asks the panel on this machine. The panel listens on a TCP port and, installed, on a socket of its
// own under /run (atc-panel.service). The port is free for a moment whenever the panel restarts, and
// any program on the server can take it then; the socket's folder is made by systemd and no hosted
// app can put anything there. So whoever sends a cookie, a password or trust goes to the socket.
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { existsSync } from 'node:fs';

export const PANEL_SOCKET = '/run/atc-panel/panel.sock';

/**
 * Where to ask: the socket when the running release has one, its port otherwise (a release from
 * before it, a trial start, a test).
 * @param {number | string} port
 * @param {string} [socket]
 */
export const panelAt = (port, socket = PANEL_SOCKET) =>
	existsSync(socket) ? { socketPath: socket } : { host: '127.0.0.1', port: Number(port) };

/**
 * @param {{ socketPath: string } | { host: string, port: number }} at
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string>, body?: string, signal?: AbortSignal }} [init]
 * @returns {Promise<{ status: number, ok: boolean, headers: http.IncomingHttpHeaders, text: string, json: () => any }>}
 */
export function askPanel(at, path, { method = 'GET', headers = {}, body, signal } = {}) {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				...at,
				path,
				method,
				signal,
				agent: false,
				headers: {
					// over the socket there is no address to make a Host of
					host: '127.0.0.1',
					connection: 'close',
					...headers,
					...(body === undefined ? {} : { 'content-length': String(Buffer.byteLength(body)) })
				}
			},
			(res) => {
				/** @type {Buffer[]} */
				const parts = [];
				res.on('data', (d) => parts.push(d));
				res.on('error', reject);
				res.on('end', () => {
					const text = Buffer.concat(parts).toString('utf8');
					const status = res.statusCode ?? 0;
					resolve({
						status,
						ok: status >= 200 && status < 300,
						headers: res.headers,
						text,
						json: () => JSON.parse(text)
					});
				});
			}
		);
		req.on('error', reject);
		req.end(body);
	});
}

/** How long a panel that was just started may take: its migrations run before it answers. */
const START_SECONDS = 90;
/**
 * Waits until the panel answers; false when it did not in that time.
 * @param {Record<string, string | undefined>} panel its environment file
 */
export async function panelAnswers(panel, seconds = START_SECONDS) {
	for (let i = 0; i < seconds; i++) {
		const ok = await askPanel(panelAt(panel.PORT ?? 3900), '/api/health', {
			signal: AbortSignal.timeout(3000)
		}).then(
			(r) => r.ok,
			() => false
		);
		if (ok) return true;
		await sleep(1000);
	}
	return false;
}
