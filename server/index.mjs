// Production entry: SvelteKit's adapter-node handler plus a WebSocket endpoint for the root terminal.
// SvelteKit has no WebSocket support, so the upgrade is handled here; auth is delegated to the app
// (GET /api/terminal/auth with the browser's cookies) so session logic lives in one place.
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';
// before the handler, which reads its limit when it is loaded
import { MAX_CONNECTIONS, SERVER_OPTIONS, tooLarge, watchBody } from './body-limit.mjs';
import { handler } from '../build/handler.js';
import { connectAgent } from './agent.mjs';
import { bridge } from './terminal-bridge.mjs';
import { sessionWatch } from './session-watch.mjs';
import { terminalUpgrade } from './upgrade.mjs';
import { eventStreams } from './event-streams.mjs';
import { guardProcess } from './process-guard.mjs';
import { listen, openAnswers } from './listen.mjs';
import { sessionSecure } from '../scripts/lib/env.mjs';
import { askPanel } from '../scripts/lib/panel-http.mjs';
import {
	PROXY_HEADER,
	forwardedAddress,
	proxyToken,
	withClientAddress
} from './client-address.mjs';

const HOST = process.env.HOST ?? '127.0.0.1';
const PORT = Number(process.env.PORT ?? 3900);
/** The panel's own socket, where Caddy and the scripts reach it (scripts/lib/panel-http.mjs). */
const SOCKET = process.env.PANEL_SOCKET;
/** What reaches the socket has no address: it came from this machine. */
const addressOf = (socket) => socket.remoteAddress ?? '127.0.0.1';
const AGENT_SOCKET = process.env.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
const ORIGIN = process.env.ORIGIN;
const SESSION_SECURE = sessionSecure(process.env.SESSION_SECURE);
const SHUTDOWN_MS = Number(process.env.SHUTDOWN_TIMEOUT ?? 10) * 1000;
/** What Caddy sends to vouch for X-Forwarded-For (see client-address.mjs). */
const PROXY_TOKEN = proxyToken(process.env.APP_KEY);

// E2E seam (fake engine only): while `$DATA_DIR/e2e-next-worker` exists the service worker comes with
// other bytes, as the next release brings it, so the update test needs no second build. A file and
// not a cookie: browsers send no cookies with the worker script.
const nextWorker =
	process.env.ATC_E2E_FAKE_STATS === '1'
		? (req, res) => {
				if (
					req.url !== '/service-worker.js' ||
					!existsSync(`${process.env.DATA_DIR}/e2e-next-worker`)
				)
					return false;
				const body = `${readFileSync(new URL('../build/client/service-worker.js', import.meta.url), 'utf8')}\n// next build\n`;
				res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
				res.end(body);
				return true;
			}
		: () => false;

const streams = eventStreams();
const answers = openAnswers();
const answer = (req, res) => {
	withClientAddress(req.headers, addressOf(req.socket), PROXY_TOKEN);
	watchBody(req, res);
	streams.watch(req, res);
	answers.watch(req, res);
	if (tooLarge(req, res) || nextWorker(req, res)) return;
	handler(req, res);
};
/** One for the port and, installed, one for the socket. */
const servers = [HOST, SOCKET].filter(Boolean).map(() => http.createServer(SERVER_OPTIONS, answer));
for (const s of servers) s.maxConnections = MAX_CONNECTIONS;
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

async function ask(req, path, { signal, ...init } = {}) {
	const limit = AbortSignal.timeout(5000);
	// never over the port when there is a socket: this carries the session of the one who asks
	const at = SOCKET ? { socketPath: SOCKET } : { host: '127.0.0.1', port: PORT };
	const res = await askPanel(at, `/api/terminal/${path}`, {
		...init,
		headers: {
			...init.headers,
			cookie: req.headers.cookie ?? '',
			'x-forwarded-for': forwardedAddress(req.headers, addressOf(req.socket)),
			// the address was settled when the upgrade came in (terminalUpgrade); vouch for it as Caddy does
			...(PROXY_TOKEN ? { [PROXY_HEADER]: PROXY_TOKEN } : {})
		},
		signal: signal ? AbortSignal.any([signal, limit]) : limit
	});
	if (res.status === 401 || res.status === 403) return null;
	if (!res.ok) throw new Error(`${path}: ${res.status}`);
	return res.json();
}
const authorize = (req, signal) => ask(req, 'auth', { signal });
/** A new shell goes into the audit log, with who opened it, as whom and from where. */
const opened = async (req, what) => {
	const noted = await ask(req, 'opened', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(what)
	});
	if (!noted) throw new Error('sign-in required');
	return noted;
};
/** Whether this account goes on with a shell: its own, or another one's it asked to take over. */
const mayResume = async (req, id) => {
	const take = new URL(req.url, 'http://panel').searchParams.get('take') === '1';
	const said = await ask(req, 'resumed', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ id, take })
	});
	if (!said) throw new Error('sign-in required');
	return said.ok;
};
/** The variables and PATH of an app's account; nothing for any other one. */
const shellOf = async (req, user) => {
	const shell = await ask(req, `env?user=${encodeURIComponent(user)}`);
	if (!shell) throw new Error('sign-in required');
	return shell;
};

const upgrade = terminalUpgrade({
	token: PROXY_TOKEN,
	own: (req) => ({ origin: ORIGIN, host: req.headers.host, secure: SESSION_SECURE }),
	authorize,
	accept: (req, socket, head, session) =>
		wss.handleUpgrade(req, socket, head, (ws) => bridgeTo(ws, req, session))
});
for (const s of servers) s.on('upgrade', upgrade);

// Signing out, a revoked session or a changed password also ends the terminals opened with it, the
// ones whose page was left included.
const open = new Set();
const watch = sessionWatch({
	open,
	authorize: (entry) => authorize(entry.req),
	closeShell: async (id) => {
		const agent = connectAgent(AGENT_SOCKET);
		await agent.ready.then(() => agent.call('terminal.close', { id })).catch(() => {});
		agent.close();
	}
});

function bridgeTo(ws, req, resumeId) {
	const entry = {
		req,
		// the bridge names the shell once this account may have it: the end of a sign-in closes the
		// shell of its connections, and until then it is somebody else's
		id: null,
		leftAt: 0,
		okAt: Date.now(),
		end: () => undefined,
		drop: () => undefined
	};
	open.add(entry);
	watch.wake();
	bridge(ws, {
		agent: connectAgent(AGENT_SOCKET),
		resumeId,
		entry,
		open,
		shellOf: (user) => shellOf(req, user),
		opened: (what) => opened(req, what),
		mayResume: (id) => mayResume(req, id)
	});
}

listen({ servers, port: PORT, host: HOST, socket: SOCKET });

let stopping = false;
function shutdown(signal, code = 0) {
	if (stopping) return;
	stopping = true;
	console.log(`${signal}: shutting down`);
	for (const ws of wss.clients) ws.close(1001, 'server restart');
	void answers.closeAll(servers).then(() => process.exit(code));
	streams.end();
	setTimeout(() => {
		for (const s of servers) s.closeAllConnections();
		process.exit(code);
	}, SHUTDOWN_MS).unref();
}
// what nothing else caught: written down as one JSON line like the rest of the panel's log, a
// rejected promise survived, an error out of a listener answered with an orderly end and a failure
guardProcess({
	error: ({ err, origin }, msg) =>
		console.error(
			JSON.stringify({
				level: 60,
				time: Date.now(),
				msg,
				...(origin ? { origin } : {}),
				err:
					err instanceof Error
						? { type: err.name, message: err.message, stack: err.stack }
						: { message: String(err) }
			})
		),
	shutdown: (code) => shutdown('uncaught error', code)
});
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
