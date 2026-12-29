// The size of request bodies (server/body-limit.mjs), over a real HTTP server.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { after, before, test } from 'node:test';
import {
	BODY_MAX,
	BODY_TIMES,
	GUEST_BODY_MAX,
	MAX_CONNECTIONS,
	SERVER_OPTIONS,
	hasOwnLimit,
	isGuestForm,
	tooLarge,
	watchBody
} from '../server/body-limit.mjs';

let server, base;
before(async () => {
	server = http.createServer(async (req, res) => {
		if (tooLarge(req, res, 1000)) return;
		let n = 0;
		try {
			for await (const c of req) n += c.length;
			res.end(String(n));
		} catch {
			// cut off at the limit
		}
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const send = (path, body) => fetch(base + path, { method: 'POST', body, duplex: 'half' });
const chunked = (bytes) =>
	new ReadableStream({
		start(c) {
			for (let left = bytes; left > 0; left -= 100) c.enqueue(new Uint8Array(Math.min(100, left)));
			c.close();
		}
	});

// regression: adapter-node's 512 KB default answered 413 to every larger upload
test('uploads pass whatever their size, everything else stops at the limit', async () => {
	assert.equal(process.env.BODY_SIZE_LIMIT, 'Infinity');
	const big = new Uint8Array(3 * 1024 * 1024);
	for (const path of [
		'/api/files/upload?path=/srv/x',
		'/api/apps/shop/archive?name=a.zip',
		'/api/sites/shop/archive?name=a.zip',
		'/api/databases/main/dumps?name=a.sql'
	])
		assert.equal(await (await send(path, big)).text(), String(big.length), path);
	assert.equal((await send('/login', big)).status, 413);
	assert.equal(await (await send('/login', new Uint8Array(1000))).text(), '1000');
});
// regression: the server hung up while the client was still sending, which then saw a broken pipe
test('a client that is still sending gets to read the refusal', async () => {
	const big = new Uint8Array(20 * 1024 * 1024);
	for (let i = 0; i < 10; i++) assert.equal((await send('/login', big)).status, 413);
});
test('a body without a length is counted as it comes', async () => {
	assert.equal(await (await send('/login', chunked(900))).text(), '900');
	const cut = await send('/login', chunked(5000)).then(
		(r) => r.status,
		() => 'closed'
	);
	assert.ok(cut === 413 || cut === 'closed', String(cut));
});
test('only the exact addresses have a limit of their own', () => {
	for (const url of ['/api/files/upload/x', '/x/api/files/upload', '/api/apps/a/b/archive', '/'])
		assert.equal(hasOwnLimit(url), false, url);
});

// regression: the forms read before anybody signed in took a megabyte each
test('a form read before the sign-in is small', async () => {
	const guest = http.createServer(async (req, res) => {
		if (tooLarge(req, res)) return;
		let n = 0;
		for await (const c of req) n += c.length;
		res.end(String(n));
	});
	await new Promise((r) => guest.listen(0, '127.0.0.1', r));
	const at = `http://127.0.0.1:${guest.address().port}`;
	const post = (path, bytes) =>
		fetch(at + path, { method: 'POST', body: new Uint8Array(bytes) }).then((r) => r.status);
	try {
		assert.ok(GUEST_BODY_MAX < BODY_MAX);
		for (const path of [
			'/login',
			'/login?/default',
			'/login/totp',
			'/login/passkey',
			'/setup?/account',
			'/theme',
			'/invite',
			'/en/invite',
			'/en/login'
		]) {
			assert.equal(await post(path, GUEST_BODY_MAX), 200, path);
			assert.equal(await post(path, GUEST_BODY_MAX + 1), 413, path);
		}
		// everything else has the limit of a form; who may send it is looked at before it is read
		assert.equal(await post('/apps/new', GUEST_BODY_MAX + 1), 200);
		assert.equal(await post('/apps/new', BODY_MAX + 1), 413);
		for (const url of ['/login/x', '/x/login', '/english/login', '/setup/x', '/'])
			assert.equal(isGuestForm(url), false, url);
	} finally {
		guest.close();
	}
});

/**
 * A request sent by hand: `pieces` of the body, `gap` ms apart; resolves with what came back. With
 * more `declared` than is sent the client stays on the line and sends nothing more.
 */
function trickle(port, path, { pieces, gap, declared = pieces * 10 }) {
	return new Promise((resolve) => {
		const socket = net.connect(port, '127.0.0.1');
		let answer = '';
		let sent = 0;
		const started = Date.now();
		socket.on('data', (d) => (answer += d));
		socket.on('error', () => undefined);
		socket.on('close', () =>
			resolve({ status: Number(answer.slice(9, 12)) || 0, sent, ms: Date.now() - started })
		);
		socket.write(`POST ${path} HTTP/1.1\r\nhost: a\r\ncontent-length: ${declared}\r\n\r\n`);
		const timer = setInterval(() => {
			if (socket.destroyed) return clearInterval(timer);
			if (sent >= pieces) {
				clearInterval(timer);
				if (declared === pieces * 10) setTimeout(() => socket.end(), 150);
				return;
			}
			socket.write('0123456789');
			sent++;
		}, gap);
	});
}

// regression: Node's five minutes for a whole request cut every upload that took longer, and
// gave a body nobody had asked for the same five minutes
test('a body has the time of what it is, and an upload has all the time it needs', async () => {
	assert.equal(SERVER_OPTIONS.requestTimeout, 0);
	assert.ok(SERVER_OPTIONS.headersTimeout > 0 && SERVER_OPTIONS.headersTimeout <= 30_000);
	// regression: Node's five seconds were shorter than what the proxy in front keeps
	assert.ok(SERVER_OPTIONS.keepAliveTimeout >= 60_000);
	assert.ok(BODY_TIMES.guest < BODY_TIMES.form);
	const times = { guest: 300, form: 600, idle: 400, afterAnswer: 300 };
	const slow = http.createServer(SERVER_OPTIONS, async (req, res) => {
		watchBody(req, res, times);
		// a sign-in that ran out: answered at once, whatever still comes
		if (req.url.startsWith('/api/files/upload?expired')) return void res.writeHead(401).end();
		try {
			let n = 0;
			for await (const c of req) n += c.length;
			res.end(String(n));
		} catch {
			// cut off
		}
	});
	await new Promise((r) => slow.listen(0, '127.0.0.1', r));
	const { port } = slow.address();
	try {
		// 1.5 s of a body that never stops arriving: an upload passes, far past the time of a form
		const upload = await trickle(port, '/api/files/upload?path=/srv/x', { pieces: 15, gap: 100 });
		assert.deepEqual([upload.status, upload.sent], [200, 15]);
		assert.ok(upload.ms > times.form + times.guest, String(upload.ms));
		// the same body as a form, as a sign-in and as a webhook is ended at its time
		const form = await trickle(port, '/apps/new', { pieces: 15, gap: 100 });
		assert.equal(form.status, 408);
		assert.ok(form.sent < 10, String(form.sent));
		for (const path of ['/login', '/hooks/deploy/abcdefghijklmnop']) {
			const guest = await trickle(port, path, { pieces: 15, gap: 100 });
			assert.equal(guest.status, 408, path);
			assert.ok(guest.sent < form.sent, `${path}: ${guest.sent} of ${form.sent}`);
		}
		// in time: nothing is ended
		assert.equal((await trickle(port, '/login', { pieces: 2, gap: 50 })).status, 200);
		assert.equal((await trickle(port, '/apps/new', { pieces: 4, gap: 50 })).status, 200);
		// an upload that goes silent is ended when nothing came for its time
		const silent = await trickle(port, '/api/files/upload?path=/srv/x', {
			pieces: 2,
			gap: 50,
			declared: 1000
		});
		assert.equal(silent.status, 408);
		assert.ok(silent.ms >= times.idle && silent.ms < times.idle + 1500, String(silent.ms));
		// answered before the body ended: the rest has its own, short time
		const late = await trickle(port, '/api/files/upload?expired', { pieces: 30, gap: 100 });
		assert.equal(late.status, 401);
		assert.ok(late.sent < 10, String(late.sent));
	} finally {
		slow.closeAllConnections();
		slow.close();
	}
});

test('a request without a body is not watched, and connections have a bound', async () => {
	assert.ok(MAX_CONNECTIONS >= 256 && MAX_CONNECTIONS <= 8192);
	let timers = 0;
	const fake = (headers) => ({
		headers,
		url: '/apps/new',
		socket: { setTimeout: () => timers++ },
		once: () => timers++
	});
	const res = { once: () => timers++ };
	watchBody(fake({}), res);
	watchBody(fake({ 'content-length': '0' }), res);
	assert.equal(timers, 0);
});
