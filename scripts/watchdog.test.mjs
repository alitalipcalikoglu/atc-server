import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import http from 'node:http';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
	askAgent,
	askPanel,
	decide,
	MISSES,
	round,
	SETTLE_SEC,
	unitLook
} from '../install/watchdog.mjs';

const running = { active: true, uptimeSec: SETTLE_SEC + 60 };
const listen = (server, where) => new Promise((done) => server.listen(where, () => done(server)));
const close = (server) => new Promise((done) => server.close(done));

// regression: a panel or an agent that hung was left hanging; only one that ended came back
test('a unit is ended after minutes in a row without an answer, not before', () => {
	let misses = 0;
	for (let minute = 1; minute < MISSES; minute++) {
		const d = decide(misses, { ...running, answer: 'silent' });
		assert.equal(d.restart, false);
		misses = d.misses;
	}
	assert.deepEqual(decide(misses, { ...running, answer: 'silent' }), { misses: 0, restart: true });
});

// regression: counted from /proc/uptime, which a container has of its own: started a month after the
// machine, every unit in it was "just started" for a month, and one that hung was left hanging
test('the age of a unit is counted on the clock systemd stamps with', async () => {
	// (half the age of the machine, which may have started a minute ago)
	const since = Math.round(Number(process.hrtime.bigint()) / 2000);
	const shown = async () => ({
		ok: true,
		stdout: `ActiveState=active\nSubState=running\nActiveEnterTimestampMonotonic=${since}\n`
	});
	const look = await unitLook('atc-panel', shown);
	assert.equal(look.active, true);
	assert.ok(Math.abs(look.uptimeSec - since / 1e6) < 5, String(look.uptimeSec));
	assert.doesNotMatch(
		readFileSync(new URL('../install/watchdog.mjs', import.meta.url), 'utf8'),
		/readFile\('\/proc\/uptime'/
	);
});

test('one answer in between, and the count starts again', () => {
	const first = decide(MISSES - 1, { ...running, answer: 'answered' });
	assert.deepEqual(first, { misses: 0, restart: false });
	assert.equal(decide(first.misses, { ...running, answer: 'silent' }).restart, false);
});

// the usual slowness under load and what is no hang at all must never end a process
test('a unit that is stopped, only just started or not listening yet is left alone', () => {
	const most = MISSES - 1;
	for (const look of [
		{ active: false, uptimeSec: 0, answer: 'silent' },
		{ active: true, uptimeSec: SETTLE_SEC - 1, answer: 'silent' },
		// the panel moves its database before it listens
		{ ...running, answer: 'closed' }
	])
		assert.deepEqual(decide(most, look), { misses: 0, restart: false });
});

test('the agent is asked over its socket: answered, silent or not there', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wd-'));
	try {
		const answering = await listen(
			createServer((sock) =>
				sock.once('data', (line) => {
					assert.equal(JSON.parse(String(line)).op, 'agent.ping');
					sock.write('{"id":"watchdog","ok":true,"result":{}}\n');
				})
			),
			join(dir, 'a.sock')
		);
		assert.equal(await askAgent(join(dir, 'a.sock'), 2000), 'answered');
		await close(answering);
		// takes the question and says nothing, as a process whose loop stands still
		const held = [];
		const silent = await listen(
			createServer((sock) => held.push(sock)),
			join(dir, 's.sock')
		);
		assert.equal(await askAgent(join(dir, 's.sock'), 300), 'silent');
		for (const sock of held) sock.destroy();
		await close(silent);
		assert.equal(await askAgent(join(dir, 'none.sock'), 300), 'closed');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('the panel is asked over HTTP: any answer counts, also one that says it is unwell', async () => {
	const unwell = await listen(
		http.createServer((req, res) => {
			assert.equal(req.url, '/api/health');
			res.writeHead(503).end('{"ok":false}');
		}),
		{ port: 0, host: '127.0.0.1' }
	);
	assert.equal(await askPanel(unwell.address().port, 2000), 'answered');
	await close(unwell);
	// at its own socket, which no hosted app can take (server/listen.mjs)
	const dir = mkdtempSync(join(tmpdir(), 'wd-'));
	try {
		const own = await listen(
			http.createServer((req, res) => res.end()),
			join(dir, 'p.sock')
		);
		assert.equal(await askPanel(join(dir, 'p.sock'), 2000), 'answered');
		await close(own);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	const held = [];
	const silent = await listen(
		createServer((sock) => held.push(sock)),
		{ port: 0, host: '127.0.0.1' }
	);
	const port = silent.address().port;
	assert.equal(await askPanel(port, 300), 'silent');
	for (const sock of held) sock.destroy();
	await close(silent);
	// nothing listens there any more
	assert.equal(await askPanel(port, 300), 'closed');
});

test('a round counts between its runs, ends only the silent unit and notes when', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wd-'));
	try {
		const killed = [];
		const o = {
			stateFile: join(dir, 'state/misses.json'),
			lastFile: join(dir, 'state/last.json'),
			unitLook: async () => running,
			kill: async (unit) => (killed.push(unit), { ok: true })
		};
		const targets = [
			{ unit: 'agent.service', ask: async () => 'answered' },
			{ unit: 'panel.service', ask: async () => 'silent' }
		];
		for (let minute = 1; minute < MISSES; minute++) {
			assert.deepEqual(await round(targets, o), []);
			assert.deepEqual(JSON.parse(readFileSync(o.stateFile, 'utf8')), { 'panel.service': minute });
		}
		assert.deepEqual(await round(targets, o), ['panel.service']);
		assert.deepEqual(killed, ['panel.service']);
		assert.deepEqual(JSON.parse(readFileSync(o.stateFile, 'utf8')), {});
		const last = JSON.parse(readFileSync(o.lastFile, 'utf8'));
		assert.deepEqual(Object.keys(last), ['panel.service']);
		assert.ok(Math.abs(Date.parse(last['panel.service']) - Date.now()) < 5000);
		// a unit that is not up long enough is not even asked
		let asked = 0;
		await round([{ unit: 'new.service', ask: async () => (asked++, 'silent') }], {
			...o,
			unitLook: async () => ({ active: true, uptimeSec: 5 })
		});
		assert.equal(asked, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// regression: the unit starts the script through the link `current`; it took itself for an import
// and ended without a question, in every release that had it
test('started through a link, as the unit does, it makes its round', () => {
	const dir = mkdtempSync(join(tmpdir(), 'wd-'));
	try {
		symlinkSync(fileURLToPath(new URL('..', import.meta.url)), join(dir, 'current'));
		const state = join(dir, 'misses.json');
		const r = spawnSync(process.execPath, [join(dir, 'current/install/watchdog.mjs')], {
			encoding: 'utf8',
			env: {
				PATH: process.env.PATH,
				ATC_PANEL_ENV: join(dir, 'none.env'),
				ATC_PANEL_SOCKET: join(dir, 'p.sock'),
				ATC_AGENT_SOCKET: join(dir, 'a.sock'),
				ATC_AGENT_UNIT: 'atc-test-none-a.service',
				ATC_PANEL_UNIT: 'atc-test-none-p.service',
				ATC_WATCHDOG_STATE: state,
				ATC_WATCHDOG_LAST: join(dir, 'last.json')
			}
		});
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')), {});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// regression: a process that hangs under traffic has its queue of connections full; the question
// was refused at the door and counted as "not listening", so the hang was never ended
test('a process whose queue of connections is full is silent, not gone', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wd-'));
	const path = join(dir, 'full.sock');
	const child = spawn(
		process.execPath,
		[
			'-e',
			`require('net').createServer().listen({ path: ${JSON.stringify(path)}, backlog: 1 }, () => { process.stdout.write('up'); setTimeout(() => { for (;;); }, 50); })`
		],
		{ stdio: ['ignore', 'pipe', 'inherit'] }
	);
	const waiting = [];
	try {
		await new Promise((done) => child.stdout.once('data', done));
		await new Promise((done) => setTimeout(done, 200));
		for (let i = 0; i < 8; i++) {
			const sock = createConnection(path);
			sock.on('error', () => undefined);
			waiting.push(sock);
		}
		await new Promise((done) => setTimeout(done, 200));
		assert.equal(await askAgent(path, 500), 'silent');
		assert.equal(await askPanel(path, 500), 'silent');
	} finally {
		for (const sock of waiting) sock.destroy();
		child.kill('SIGKILL');
		rmSync(dir, { recursive: true, force: true });
	}
});
