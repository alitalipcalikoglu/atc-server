// Where the panel listens (server/listen.mjs) and how the scripts ask it (scripts/lib/panel-http.mjs).
import { tempDir } from './lib/temp-dir.mjs';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { listen, openAnswers } from '../server/listen.mjs';
import { askPanel, panelAt } from './lib/panel-http.mjs';

const answering = (text) => http.createServer((req, res) => res.end(`${text} ${req.url}`));
const until = async (seen) => {
	for (let i = 0; i < 200 && !seen(); i++) await sleep(10);
	assert.ok(seen());
};

// regression: an app that waited for the panel's port took it while the panel restarted. The panel
// did not start any more, and Caddy sent its visitors, passwords and all, to that app
test('a port another program took does not stop the panel or get its visitors', async () => {
	const dir = tempDir('listen-');
	const socket = join(dir, 'panel.sock');
	const thief = answering('thief');
	await new Promise((done) => thief.listen(0, '127.0.0.1', () => done()));
	const port = thief.address().port;
	const servers = [answering('panel'), answering('panel')];
	const lines = [];
	try {
		const log = (line) => lines.push(line);
		listen({ servers, port, host: '127.0.0.1', socket, log, againMs: 20 });
		await until(() => lines.length >= 2);
		assert.ok(lines.some((l) => l.includes('is held by another program')));
		const at = panelAt(port, socket);
		assert.deepEqual(at, { socketPath: socket });
		assert.equal((await askPanel(at, '/login')).text, 'panel /login');
		// and it takes its port when the other one leaves
		thief.closeAllConnections();
		await openAnswers().closeAll([thief]);
		await until(() => lines.some((l) => l.startsWith('Listening on http')));
		const tcp = panelAt(port, join(dir, 'none.sock'));
		assert.equal((await askPanel(tcp, '/login')).text, 'panel /login');
	} finally {
		for (const s of servers) s.closeAllConnections();
		await openAnswers().closeAll(servers);
		rmSync(dir, { recursive: true });
	}
});

/** A server of its own, stopped as the panel is while its answer to one kept connection goes out. */
async function stopped(give, read) {
	const answers = openAnswers();
	let asked = false;
	const server = http.createServer((req, res) => {
		answers.watch(req, res);
		asked = true;
		give(res);
	});
	await new Promise((done) => server.listen(0, '127.0.0.1', () => done()));
	const agent = new http.Agent({ keepAlive: true });
	try {
		const answer = new Promise((done, fail) =>
			http
				.get({ agent, port: server.address().port, host: '127.0.0.1' }, (res) => done(read(res)))
				.on('error', fail)
		);
		answer.catch(() => {});
		await until(() => asked);
		await sleep(50);
		const closed = answers.closeAll([server]).then(() => 'closed');
		const bytes = await answer;
		return [bytes, await Promise.race([closed, sleep(2000, 'waits', { ref: false })])];
	} finally {
		agent.destroy();
		server.closeAllConnections();
	}
}
const size = async (res, pause = 0) => {
	let bytes = 0;
	for await (const part of res) {
		bytes += part.length;
		if (pause) await sleep(pause);
	}
	return bytes;
};

// regression: a connection whose answer was on its way as the panel stopped stayed open after it, and
// the restart took the ten seconds a stopping panel has
test('a stopping panel gives the answers that are on their way and waits for nothing else', async () => {
	const late = (res) => setTimeout(() => res.end('whole'), 200);
	assert.deepEqual(await stopped(late, size), [5, 'closed']);
	const begun = (res) => {
		res.write('wh');
		setTimeout(() => res.end('ole'), 200);
	};
	assert.deepEqual(await stopped(begun, size), [5, 'closed']);
});

// regression: the end of a download that was handed over but not read yet was cut off
test('a slow reader gets the whole answer of a stopping panel', async () => {
	const SIZE = 16 * 1024 * 1024;
	const all = (res) => res.end(Buffer.alloc(SIZE));
	assert.deepEqual(await stopped(all, (res) => size(res, 2)), [SIZE, 'closed']);
});

test('Caddy, the scripts and the unit mean the same socket, in a folder systemd makes', () => {
	const unit = readFileSync(new URL('../install/atc-panel.service', import.meta.url), 'utf8');
	assert.match(unit, /^RuntimeDirectory=atc-panel$/m);
	assert.match(unit, /^Environment=PANEL_SOCKET=\/run\/atc-panel\/panel\.sock$/m);
	for (const file of ['install.sh', 'install/update.sh', 'install/watchdog.mjs'])
		assert.ok(
			readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').includes(
				'/run/atc-panel/panel.sock'
			),
			file
		);
});
