// Where the panel listens: its port, and installed (atc-panel.service: PANEL_SOCKET) a socket in a
// folder systemd made for it. Caddy sends the panel's visitors to the socket: the port is free for a
// moment whenever the panel restarts, and a hosted app that waited for it got the panel's visitors,
// their passwords with them.
import { rmSync } from 'node:fs';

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

/** How often a stopping server looks for connections whose answer is out. */
const IDLE_LOOK_MS = 50;

/**
 * Takes no new connection any more; resolves when the last answer is out. Node closes the idle
 * connections once, as it stops listening: one whose answer was still on its way then stayed open
 * after it, and the panel waited for it until its time was up.
 * @param {import('node:http').Server[]} servers
 */
export const closeAll = (servers) =>
	Promise.all(
		servers.map(
			(s) =>
				new Promise((done) => {
					const look = setInterval(() => s.closeIdleConnections(), IDLE_LOOK_MS);
					s.close(() => {
						clearInterval(look);
						done(undefined);
					});
				})
		)
	);
