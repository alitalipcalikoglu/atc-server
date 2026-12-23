// The terminal's WebSocket upgrade, up to the point where the session is known. Nobody has signed in
// when this runs, so nothing a client sends may end the process: there is no handler for an uncaught
// exception here, and a restart of the panel cuts every job that is running.
import { isOwnOrigin } from './origin.mjs';

export const TERMINAL_PATH = '/ws/terminal';

/**
 * The path and the session id of a request line, or null for one that is no path. `new URL` throws
 * on `//`, on a backslash and on a bare scheme; thrown in an `upgrade` listener that ended the panel.
 * @param {string | undefined} target
 * @returns {{ pathname: string, session: string | null } | null}
 */
export function upgradeTarget(target) {
	try {
		const url = new URL(target ?? '/', 'http://localhost');
		return { pathname: url.pathname, session: url.searchParams.get('session') };
	} catch {
		return null;
	}
}

/**
 * The listener for the server's `upgrade` event.
 * @param {{
 *   own: (req: import('node:http').IncomingMessage) => { origin?: string, host?: string | null, secure?: boolean },
 *   authorize: (req: import('node:http').IncomingMessage, signal: AbortSignal) => Promise<unknown>,
 *   accept: (req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer, session: string | null) => void
 * }} o `authorize` is given up (its signal) when the client leaves before it answers; `accept` takes
 *   the socket over (the WebSocket handshake)
 */
export function terminalUpgrade({ own, authorize, accept }) {
	return (req, socket, head) => {
		// Node takes its own listener off the socket before it emits `upgrade`: a connection reset while
		// the session is asked for was an 'error' event nobody listened to, which ends the process
		const gone = () => socket.destroy();
		socket.on('error', gone);
		const refuse = (status) => {
			socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
			socket.destroy();
		};
		const target = upgradeTarget(req.url);
		if (target?.pathname !== TERMINAL_PATH) return socket.destroy();
		if (!isOwnOrigin(req.headers.origin, own(req))) return refuse('403 Forbidden');
		// nobody waits for the answer of a client that has left
		const asking = new AbortController();
		const left = () => asking.abort();
		socket.once('close', left);
		authorize(req, asking.signal)
			.then((auth) => {
				// left while the session was asked for
				if (socket.destroyed) return;
				if (!auth) return refuse('401 Unauthorized');
				// the WebSocket listens for itself from here on
				socket.removeListener('close', left);
				socket.removeListener('error', gone);
				accept(req, socket, head, target.session);
			})
			.catch(() => socket.destroy());
	};
}
