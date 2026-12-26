import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { test } from 'node:test';
import { eventStreams } from '../server/event-streams.mjs';

test('a stopping panel does not wait for the live streams, but for an answer on its way', async () => {
	const streams = eventStreams();
	const server = http.createServer((req, res) => {
		streams.watch(req, res);
		res.write('first');
		if (req.url === '/slow') setTimeout(() => res.end(' last'), 200);
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const get = async (path, accept) => {
		const req = http.get({ port: server.address().port, path, headers: { accept }, agent: false });
		const [res] = await once(req, 'response');
		return res;
	};
	const live = await get('/api/live', 'text/event-stream');
	live.on('error', () => undefined);
	const cut = new Promise((done) => live.resume().on('close', done));
	const slow = await get('/slow', '*/*');

	const at = Date.now();
	const closed = new Promise((done) => server.close(done));
	streams.end();
	await cut;
	let text = '';
	for await (const chunk of slow) text += chunk;
	assert.equal(text, 'first last');
	await closed;
	assert.ok(Date.now() - at < 2000);
});
