// The size of request bodies (server/body-limit.mjs), over a real HTTP server.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { hasOwnLimit, tooLarge } from '../server/body-limit.mjs';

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
