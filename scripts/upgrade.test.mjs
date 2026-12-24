import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { test } from 'node:test';
import { TERMINAL_PATH, terminalUpgrade, upgradeTarget } from '../server/upgrade.mjs';

const ORIGIN = 'https://panel.example';
const TOKEN = 'what-only-caddy-knows';

/** A server with the panel's upgrade listener; `auth` decides who is signed in. */
async function panel(auth = () => Promise.resolve({ user: 'root' })) {
	const seen = { asked: 0, accepted: [], sockets: [], signals: [], headers: [] };
	const server = http.createServer((_req, res) => res.end('alive'));
	server.on('upgrade', (_req, socket) => seen.sockets.push(socket));
	server.on(
		'upgrade',
		terminalUpgrade({
			token: TOKEN,
			own: (req) => ({ origin: ORIGIN, host: req.headers.host, secure: false }),
			authorize: (req, signal) => {
				seen.asked++;
				seen.signals.push(signal);
				seen.headers.push({ ...req.headers });
				return auth(req);
			},
			accept: (_req, socket, _head, session) => {
				seen.accepted.push(session);
				// as the WebSocket server does when it takes the socket over
				socket.on('error', () => undefined);
				socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n');
			}
		})
	);
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const { port } = server.address();
	return {
		seen,
		port,
		close: () => new Promise((done) => (server.closeAllConnections(), server.close(done))),
		alive: async () => (await fetch(`http://127.0.0.1:${port}/`)).text()
	};
}

/** Waits until a socket is gone (`events.once` would reject with the socket's own error). */
const closed = (socket) =>
	socket.destroyed ? Promise.resolve() : new Promise((resolve) => socket.once('close', resolve));

/** Sends an upgrade request as written (no client would let these targets through) and reads the answer. */
function upgrade(port, target, { origin = ORIGIN, then, extra = '' } = {}) {
	return new Promise((resolve) => {
		let answer = '';
		const c = net.connect(port, '127.0.0.1', () => {
			c.write(
				`GET ${target} HTTP/1.1\r\nHost: panel.example\r\nOrigin: ${origin}\r\n${extra}` +
					'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
					'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'
			);
			then?.(c);
		});
		c.on('data', (d) => (answer += d));
		c.on('error', () => undefined);
		c.on('close', () => resolve(answer.split('\r\n')[0]));
	});
}

test('the path of a request line; one that is no path says so and does not throw', () => {
	assert.deepEqual(upgradeTarget(`${TERMINAL_PATH}?session=abc`), {
		pathname: TERMINAL_PATH,
		session: 'abc'
	});
	assert.deepEqual(upgradeTarget(undefined), { pathname: '/', session: null });
	for (const target of ['//', '/\\', 'http://', '//[', 'http://[::1'])
		assert.equal(upgradeTarget(target), null, target);
});

// audit 2026-12-23: `new URL` threw in the upgrade listener, before anybody was asked who they are;
// one request with `//` as its address ended the panel, and with it every running job
test('an address that is no path closes the connection and the server lives on', async () => {
	const p = await panel();
	try {
		for (const target of ['//', '/\\', 'http://', '//[']) {
			assert.equal(await upgrade(p.port, target), '', target);
			assert.equal(await p.alive(), 'alive', target);
		}
		assert.equal(p.seen.asked, 0, 'nobody was asked about a request that goes nowhere');
	} finally {
		await p.close();
	}
});

test('another path, another origin and no session are refused; the own page with a session gets in', async () => {
	let signedIn = false;
	const p = await panel(() => Promise.resolve(signedIn ? { user: 'root' } : null));
	try {
		assert.equal(await upgrade(p.port, '/ws/other'), '');
		assert.match(
			await upgrade(p.port, TERMINAL_PATH, { origin: 'https://elsewhere.example' }),
			/403/
		);
		assert.equal(p.seen.asked, 0);
		assert.match(await upgrade(p.port, TERMINAL_PATH), /401/);
		signedIn = true;
		assert.match(await upgrade(p.port, `${TERMINAL_PATH}?session=s1`), /101/);
		assert.deepEqual(p.seen.accepted, ['s1']);
		// a session that was answered is not given up when the terminal closes later
		assert.equal(p.seen.signals.at(-1).aborted, false);
	} finally {
		await p.close();
	}
});

// audit 2026-12-23: Node takes its own error listener off the socket before `upgrade`; a connection
// reset while the session was asked for was an 'error' event without a listener, which ends the process
test('a connection reset while the session is asked for ends nothing', async () => {
	let answer;
	const asked = new Promise((resolve) => (answer = resolve));
	let waiting;
	const p = await panel(() => new Promise((resolve) => ((waiting = resolve), answer())));
	try {
		const left = upgrade(p.port, TERMINAL_PATH, {
			then: (c) => asked.then(() => c.resetAndDestroy())
		});
		await left;
		await closed(p.seen.sockets[0]);
		// nobody waits for the answer any more: the question is given up
		assert.equal(p.seen.signals[0].aborted, true);
		// what the listener writes to a socket that is gone must not throw either
		waiting(null);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(await p.alive(), 'alive');
		assert.deepEqual(p.seen.accepted, []);
		// and a session that turns out fine is not handed a dead socket
		let again;
		const askedAgain = new Promise((resolve) => (again = resolve));
		answer = again;
		await upgrade(p.port, TERMINAL_PATH, {
			then: (c) => askedAgain.then(() => c.resetAndDestroy())
		});
		await closed(p.seen.sockets[1]);
		waiting({ user: 'root' });
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(p.seen.accepted, []);
		assert.equal(await p.alive(), 'alive');
	} finally {
		await p.close();
	}
});

// review 2026-12-24: an upgrade does not pass the request listener, so the address it named was
// believed from anybody: a program on the server opened a terminal with a session bound to the
// administrator's address by naming that address
test('the address an upgrade names counts only with the token of the proxy', async () => {
	const p = await panel();
	try {
		await upgrade(p.port, TERMINAL_PATH, { extra: 'X-Forwarded-For: 203.0.113.9\r\n' });
		await upgrade(p.port, TERMINAL_PATH, {
			extra: 'X-Forwarded-For: 203.0.113.9\r\nX-Atc-Proxy: guessed\r\nX-Atc-Direct: 0\r\n'
		});
		await upgrade(p.port, TERMINAL_PATH, {
			extra: `X-Forwarded-For: 203.0.113.9\r\nX-Atc-Proxy: ${TOKEN}\r\n`
		});
		const [bare, guessed, vouched] = p.seen.headers;
		for (const h of [bare, guessed]) {
			assert.equal(h['x-forwarded-for'], '127.0.0.1');
			assert.equal(h['x-atc-direct'], '1');
		}
		assert.equal(vouched['x-forwarded-for'], '203.0.113.9');
		assert.equal(vouched['x-atc-direct'], undefined);
		for (const h of p.seen.headers) assert.equal(h['x-atc-proxy'], undefined);
	} finally {
		await p.close();
	}
});
