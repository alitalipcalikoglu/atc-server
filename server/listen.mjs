// Where the panel listens: its port, and installed (atc-panel.service: PANEL_SOCKET) a socket in a
// folder systemd made for it. Caddy sends the panel's visitors to the socket: the port is free for a
// moment whenever the panel restarts, and a hosted app that waited for it got the panel's visitors,
// their passwords with them.
import { rmSync } from 'node:fs';
import { Server as NetServer } from 'node:net';

const TRY_AGAIN_MS = 30_000;

/**
 * With a socket the port is a convenience (an SSH tunnel, a look from the server): one that another
 * program holds is said and tried again, and the panel runs. Without one it is the only way in, and
 * the start fails as ever.
 * @param {{ servers: import('node:http').Server[], port: number, host: string, socket?: string, log?: (line: string) => void, againMs?: number }} o
 */
export function listen({
	servers: [tcp, own],
	port,
	host,
	socket,
	log = console.log,
	againMs = TRY_AGAIN_MS
}) {
	const open = () => tcp.listen(port, host, () => log(`Listening on http://${host}:${port}`));
	if (own && socket) {
		// left by a run that was killed; systemd removes the folder, a start by hand does not
		rmSync(socket, { force: true });
		own.listen({ path: socket, readableAll: true, writableAll: true }, () =>
			log(`Listening on ${socket}`)
		);
		tcp.on('error', (err) => {
			if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EADDRINUSE') throw err;
			log(
				JSON.stringify({
					level: 50,
					time: Date.now(),
					msg: `port ${port} is held by another program; the panel answers through Caddy`
				})
			);
			setTimeout(open, againMs).unref();
		});
	}
	open();
}

/**
 * The answers on their way, and the end of a server that waits for them and for nothing else. Node's
 * own `close()` ends the connections that are idle at that moment. One whose answer was still going
 * out stayed open after it, and a stopping panel waited for it until its time was up; and one whose
 * answer was handed over counts as idle, so a slow reader lost the end of a download.
 */
export function openAnswers() {
	/** @type {Map<import('node:http').ServerResponse, import('node:net').Socket>} */
	const open = new Map();
	/** @type {import('node:http').Server[]} */
	let stopping = [];
	/** The last answer of its connection. */
	const last = (res, socket) => {
		if (!res.headersSent) res.setHeader('connection', 'close');
		else res.once('finish', () => socket.destroySoon());
	};
	const closeIdle = () => {
		for (const res of open.keys()) if (res.writableEnded) return;
		for (const s of stopping) s.closeIdleConnections();
	};
	return {
		/** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
		watch(req, res) {
			open.set(res, req.socket);
			res.once('close', () => {
				open.delete(res);
				closeIdle();
			});
			if (stopping.length) last(res, req.socket);
		},
		/**
		 * Takes no new connection any more; resolves when the last answer is out.
		 * @param {import('node:http').Server[]} servers
		 */
		closeAll(servers) {
			stopping = servers;
			for (const [res, socket] of open) last(res, socket);
			// the one of `net`: that of `http` ends the idle connections, the handed over ones with them
			const closed = servers.map(
				(s) => new Promise((done) => NetServer.prototype.close.call(s, () => done(undefined)))
			);
			closeIdle();
			return Promise.all(closed);
		}
	};
}
