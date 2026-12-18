// Production entry: SvelteKit's adapter-node handler plus a WebSocket endpoint for the root terminal.
// SvelteKit has no WebSocket support, so the upgrade is handled here; auth is delegated to the app
// (GET /api/terminal/auth with the browser's cookies) so session logic lives in one place.
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { handler } from '../build/handler.js';
import { connectAgent } from './agent.mjs';
import { forwardedAddress, withClientAddress } from './client-address.mjs';

const HOST = process.env.HOST ?? '127.0.0.1';
const PORT = Number(process.env.PORT ?? 3900);
const AGENT_SOCKET = process.env.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
const ORIGIN = process.env.ORIGIN;
const SHUTDOWN_MS = Number(process.env.SHUTDOWN_TIMEOUT ?? 10) * 1000;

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

const server = http.createServer((req, res) => {
	withClientAddress(req.headers, req.socket.remoteAddress);
	if (nextWorker(req, res)) return;
	handler(req, res);
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

function originAllowed(req) {
	const origin = req.headers.origin;
	if (!origin) return false;
	if (ORIGIN) return origin === ORIGIN;
	const proto = req.headers['x-forwarded-proto'] ?? 'http';
	const host = req.headers['x-forwarded-host'] ?? req.headers.host;
	return origin === `${proto}://${host}`;
}

async function ask(req, path) {
	const res = await fetch(`http://127.0.0.1:${PORT}/api/terminal/${path}`, {
		headers: {
			cookie: req.headers.cookie ?? '',
			'x-forwarded-for': forwardedAddress(req.headers, req.socket.remoteAddress)
		},
		signal: AbortSignal.timeout(5000)
	});
	if (res.status === 401 || res.status === 403) return null;
	if (!res.ok) throw new Error(`${path}: ${res.status}`);
	return res.json();
}
const authorize = (req) => ask(req, 'auth');
/** The variables and PATH of an app's account; nothing for any other one. */
const shellOf = async (req, user) => {
	const shell = await ask(req, `env?user=${encodeURIComponent(user)}`);
	if (!shell) throw new Error('sign-in required');
	return shell;
};

server.on('upgrade', (req, socket, head) => {
	const url = new URL(req.url ?? '/', 'http://localhost');
	if (url.pathname !== '/ws/terminal') return socket.destroy();
	if (!originAllowed(req)) {
		socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
		return socket.destroy();
	}
	authorize(req)
		.then((auth) => {
			if (!auth) {
				socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
				return socket.destroy();
			}
			wss.handleUpgrade(req, socket, head, (ws) =>
				bridge(ws, req, url.searchParams.get('session'))
			);
		})
		.catch(() => socket.destroy());
});

// Signing out, a revoked session or a changed password also ends the terminals opened with it, the
// ones whose page was left included.
const SESSION_CHECK_MS = 3000;
/** The agent closes a shell nobody looks at after ten minutes. */
const LEFT_MS = 11 * 60_000;
const open = new Set();

async function endIfSignedOut(entry) {
	if (entry.leftAt && Date.now() - entry.leftAt > LEFT_MS) return open.delete(entry);
	// no answer is not a no: the next round asks again
	if ((await authorize(entry.req).catch(() => true)) || !open.delete(entry)) return;
	entry.end();
	// taken over by another session that is still signed in
	if (!entry.id || [...open].some((o) => o.id === entry.id)) return;
	const agent = connectAgent(AGENT_SOCKET);
	await agent.ready.then(() => agent.call('terminal.close', { id: entry.id })).catch(() => {});
	agent.close();
}
setInterval(() => {
	for (const entry of open) void endIfSignedOut(entry);
}, SESSION_CHECK_MS).unref();

/** Browser ↔ agent bridge. Messages are JSON; terminal bytes travel base64 in `d`. */
function bridge(ws, req, resumeId) {
	const agent = connectAgent(AGENT_SOCKET);
	let sessionId = resumeId;
	const entry = { req, id: resumeId, leftAt: 0, end: () => undefined };
	open.add(entry);
	const send = (o) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(o));
	entry.end = () => {
		send({ t: 'signedout' });
		ws.close(1008, 'signed out');
	};
	const fail = (m) => {
		send({ t: 'err', m });
		ws.close(1011, m.slice(0, 120));
	};
	const attach = async () => {
		entry.id = sessionId;
		// the page came back to a shell it had left
		for (const o of open) if (o !== entry && o.id === sessionId && o.leftAt) open.delete(o);
		send({ t: 'opened', id: sessionId });
		const { exitCode } = await agent.call('terminal.attach', { id: sessionId }, (ev, data) => {
			if (ev === 'log') send({ t: 'out', d: data.data });
		});
		open.delete(entry);
		send({ t: 'exit', code: exitCode });
		ws.close(1000, 'exit');
	};
	agent.ready
		.then(async () => {
			if (sessionId) {
				await attach().catch((e) => {
					if (e.code === 'not_found') {
						sessionId = null;
						send({ t: 'gone' });
					} else fail(e.message);
				});
			}
		})
		.catch((e) => fail(`agent unavailable: ${e.message}`));
	ws.on('message', (raw) => {
		let m;
		try {
			m = JSON.parse(raw.toString());
		} catch {
			return;
		}
		(async () => {
			if (m.t === 'open' && !sessionId) {
				const r = await agent.call('terminal.open', {
					cols: m.cols,
					rows: m.rows,
					...(m.cwd ? { cwd: m.cwd } : {}),
					...(m.user && !m.container ? await shellOf(req, m.user) : {}),
					...(m.user ? { user: m.user } : {}),
					...(m.container ? { container: m.container } : {})
				});
				sessionId = r.id;
				void attach().catch((e) => fail(e.message));
			} else if (m.t === 'in' && sessionId)
				await agent.call('terminal.input', { id: sessionId, data: m.d });
			else if (m.t === 'resize' && sessionId)
				await agent.call('terminal.resize', { id: sessionId, cols: m.cols, rows: m.rows });
			else if (m.t === 'close' && sessionId) await agent.call('terminal.close', { id: sessionId });
		})().catch((e) => fail(e.message));
	});
	ws.on('close', () => {
		if (entry.id) entry.leftAt = Date.now();
		else open.delete(entry);
		agent.close();
	});
	ws.on('error', () => agent.close());
}

server.listen(PORT, HOST, () => console.log(`Listening on http://${HOST}:${PORT}`));

let stopping = false;
function shutdown(signal) {
	if (stopping) return;
	stopping = true;
	console.log(`${signal}: shutting down`);
	for (const ws of wss.clients) ws.close(1001, 'server restart');
	server.close(() => process.exit(0));
	setTimeout(() => {
		server.closeAllConnections();
		process.exit(0);
	}, SHUTDOWN_MS).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
