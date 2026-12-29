// The terminal WebSocket bridge (server/terminal-bridge.mjs) and its agent client (server/agent.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridge, closeReason, MOVED_CLOSE, SLOW_CLIENT_CLOSE } from '../server/terminal-bridge.mjs';
import { connectAgent, MAX_FRAME_BYTES } from '../server/agent.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

class FakeWs extends EventEmitter {
	OPEN = 1;
	readyState = 1;
	bufferedAmount = 0;
	sent = [];
	closed = null;
	send(text) {
		this.sent.push(JSON.parse(text));
	}
	close(code, reason) {
		if (this.closed) return;
		this.closed = { code, reason };
		this.readyState = 3;
		this.emit('close');
	}
}

function fakeAgent(onCall) {
	const a = {
		calls: [],
		paused: 0,
		resumed: 0,
		ready: Promise.resolve(),
		call(op, params, onEvent, opts) {
			a.calls.push({ op, params, opts });
			return onCall(op, params, onEvent);
		},
		pause: () => a.paused++,
		resume: () => a.resumed++,
		close: () => undefined
	};
	return a;
}

const start = (ws, agent, limits) =>
	bridge(ws, {
		agent,
		resumeId: null,
		entry: { id: null, leftAt: 0, end: () => undefined },
		open: new Set(),
		shellOf: async () => ({}),
		opened: async () => ({ username: 'ali' }),
		mayResume: async () => true,
		...(limits ? { limits } : {})
	});

// regression: two "open" messages on one connection started two shells
test('a second open on the same connection while the first is under way opens no second shell', async () => {
	let opened;
	const agent = fakeAgent((op) => {
		if (op === 'terminal.open') return new Promise((r) => (opened = () => r({ id: 's1' })));
		return new Promise(() => undefined);
	});
	const ws = new FakeWs();
	start(ws, agent);
	const msg = Buffer.from(JSON.stringify({ t: 'open', cols: 80, rows: 24 }));
	ws.emit('message', msg);
	ws.emit('message', msg);
	await tick();
	opened();
	await tick();
	ws.emit('message', msg);
	await tick();
	assert.equal(agent.calls.filter((c) => c.op === 'terminal.open').length, 1);
	assert.equal(ws.sent.filter((f) => f.t === 'opened').length, 1);
	// the attach lasts as long as the shell: no request timeout
	assert.deepEqual(agent.calls.find((c) => c.op === 'terminal.attach').opts, { timeoutMs: 0 });
});

// regression: a shell continued from a second tab ended the first one's call with nothing said
test('a shell continued elsewhere is told to the browser, which is not told that the shell ended', async () => {
	let moveOn;
	const agent = fakeAgent((op) => {
		if (op === 'terminal.attach') return new Promise((r) => (moveOn = r));
		return Promise.resolve({ ok: true });
	});
	const ws = new FakeWs();
	const entry = { id: null, leftAt: 0, end: () => undefined };
	const open = new Set([entry]);
	bridge(ws, {
		agent,
		resumeId: 's1',
		entry,
		open,
		shellOf: async () => ({}),
		opened: async () => ({ username: 'ali' }),
		mayResume: async () => true
	});
	await tick();
	assert.deepEqual(ws.sent, [{ t: 'opened', id: 's1' }]);
	moveOn({ exitCode: null, moved: true });
	await tick();
	assert.deepEqual(ws.sent.at(-1), { t: 'moved' });
	assert.equal(
		ws.sent.some((f) => f.t === 'exit'),
		false
	);
	assert.deepEqual(ws.closed, MOVED_CLOSE);
	// this connection holds no shell any more: it is not kept as one that was left
	assert.equal(open.has(entry), false);
	assert.equal(entry.leftAt, 0);
});

// regression: output for a browser that took nothing piled up without limit
test('a lagging browser pauses the agent output, resumes it once caught up, and a stalled one is dropped', async () => {
	let emit;
	const agent = fakeAgent((op, _p, onEvent) => {
		if (op === 'terminal.open') return Promise.resolve({ id: 's1' });
		emit = onEvent;
		return new Promise(() => undefined);
	});
	const ws = new FakeWs();
	const limits = { high: 1000, low: 100, max: 100_000, stallMs: 80, checkMs: 5 };
	start(ws, agent, limits);
	ws.emit('message', Buffer.from(JSON.stringify({ t: 'open', cols: 80, rows: 24 })));
	await tick();
	ws.bufferedAmount = 2000;
	emit('log', { data: 'eA==' });
	assert.equal(agent.paused, 1);
	emit('log', { data: 'eA==' });
	assert.equal(agent.paused, 1, 'paused once, not per chunk');
	ws.bufferedAmount = 50;
	await tick(20);
	assert.equal(agent.resumed, 1);
	assert.equal(ws.closed, null);
	ws.bufferedAmount = 2000;
	emit('log', { data: 'eA==' });
	await tick(150);
	assert.deepEqual(ws.closed, SLOW_CLIENT_CLOSE);
});

test('a backlog past the hard limit ends the connection at once', async () => {
	let emit;
	const agent = fakeAgent((op, _p, onEvent) => {
		if (op === 'terminal.open') return Promise.resolve({ id: 's1' });
		emit = onEvent;
		return new Promise(() => undefined);
	});
	const ws = new FakeWs();
	start(ws, agent, { high: 1000, low: 100, max: 5000, stallMs: 60_000, checkMs: 5 });
	ws.emit('message', Buffer.from(JSON.stringify({ t: 'open', cols: 80, rows: 24 })));
	await tick();
	ws.bufferedAmount = 6000;
	emit('log', { data: 'eA==' });
	assert.deepEqual(ws.closed, SLOW_CLIENT_CLOSE);
});

test('the bridge client and the agent protocol share one frame limit', () => {
	const proto = readFileSync(join(root, 'src/lib/shared/agent/protocol.ts'), 'utf8');
	const m = /export const MAX_FRAME_BYTES = ([\d* _]+);/.exec(proto);
	assert.ok(m);
	assert.equal(MAX_FRAME_BYTES, Function(`return ${m[1].replace(/_/g, '')}`)());
});

/** A unix-socket agent stand-in: `answer(line, sock)` for every request line. */
async function fakeSocket(answer) {
	const dir = mkdtempSync(join(tmpdir(), 'atc-bridge-'));
	const path = join(dir, 'agent.sock');
	const lines = [];
	const server = createServer((sock) => {
		let buf = '';
		sock.setEncoding('utf8');
		sock.on('data', (d) => {
			buf += d;
			let nl;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = JSON.parse(buf.slice(0, nl));
				buf = buf.slice(nl + 1);
				lines.push(line);
				answer(line, sock);
			}
		});
		sock.on('error', () => undefined);
	});
	await new Promise((r) => server.listen(path, r));
	return {
		path,
		lines,
		close: () => {
			server.close();
			rmSync(dir, { recursive: true, force: true });
		}
	};
}

// regression: a call the agent never answered waited for ever
test('a call without an answer fails after its timeout and is cancelled on the agent', async () => {
	const s = await fakeSocket(() => undefined);
	const agent = connectAgent(s.path);
	await agent.ready;
	await assert.rejects(agent.call('terminal.input', { id: 'x' }, undefined, { timeoutMs: 50 }), {
		code: 'timeout'
	});
	await tick(20);
	assert.ok(s.lines.some((l) => l.op === 'agent.cancel'));
	agent.close();
	s.close();
});

// regression: a line without an end grew the client's buffer without limit
test('a frame past the limit drops the connection and fails what waits', async () => {
	const s = await fakeSocket((_line, sock) => sock.write('x'.repeat(MAX_FRAME_BYTES + 10)));
	const agent = connectAgent(s.path);
	await agent.ready;
	await assert.rejects(agent.call('terminal.list', {}), /frame too large/);
	agent.close();
	s.close();
});

// regression: the reason was cut to 120 characters, the limit is 123 bytes; a
// long message with letters outside ASCII was more than that and the close itself threw
test('the reason of a close fits in its bytes whatever the letters, and no character is cut in two', () => {
	assert.equal(closeReason('short'), 'short');
	const turkish = 'ş'.repeat(200);
	const cut = closeReason(turkish);
	assert.ok(Buffer.byteLength(cut) <= 123);
	assert.equal(Buffer.byteLength(cut), 122);
	assert.equal(cut, 'ş'.repeat(61));
	const mixed = closeReason(`${'a'.repeat(121)}😀 and more`);
	assert.equal(mixed, 'a'.repeat(121));
	assert.equal(closeReason('a'.repeat(500)).length, 123);
	assert.equal(closeReason(undefined), 'undefined');
});

// regression: another administrator's shell was gone on with, scrollback and all, and no word of it
test('a shell the panel does not let this account go on with is not attached', async () => {
	const agent = fakeAgent(() => new Promise(() => undefined));
	const ws = new FakeWs();
	const entry = { id: null, leftAt: 0, end: () => undefined };
	bridge(ws, {
		agent,
		resumeId: 's1',
		entry,
		open: new Set(),
		shellOf: async () => ({}),
		opened: async () => ({ username: 'ali' }),
		mayResume: async () => false
	});
	await tick();
	assert.deepEqual(ws.sent, [{ t: 'gone' }]);
	assert.equal(entry.id, null);
	assert.deepEqual(agent.calls, []);
	// a new one opens on the same connection, with who opens it
	ws.emit('message', Buffer.from(JSON.stringify({ t: 'open', cols: 80, rows: 24 })));
	await tick();
	assert.equal(agent.calls[0].params.by, 'ali');
});

// regression: while the panel was still asked whether an account may go on with another one's shell,
// what its browser typed already went into that shell, with no confirm and no line in the audit log
test('nothing reaches a shell before the account may have it, and never when it may not', async () => {
	for (const allowed of [true, false]) {
		let answer;
		const agent = fakeAgent((op) =>
			op === 'terminal.attach' ? new Promise(() => undefined) : Promise.resolve({ ok: true })
		);
		const ws = new FakeWs();
		const entry = { id: null, leftAt: 0, end: () => undefined };
		const open = new Set([entry]);
		bridge(ws, {
			agent,
			resumeId: 's1',
			entry,
			open,
			shellOf: async () => ({}),
			opened: async () => ({ username: 'ali' }),
			mayResume: () => new Promise((r) => (answer = r))
		});
		const say = (m) => ws.emit('message', Buffer.from(JSON.stringify(m)));
		const all = () => {
			say({ t: 'in', d: 'cm0=' });
			say({ t: 'resize', cols: 80, rows: 24 });
			say({ t: 'close' });
			say({ t: 'open', cols: 80, rows: 24 });
		};
		await tick();
		all();
		await tick();
		assert.deepEqual(agent.calls, []);
		// the end of the sign-in closes the shell an entry names: not one of somebody else
		assert.equal(entry.id, null);
		answer(allowed);
		await tick();
		if (allowed) {
			assert.equal(entry.id, 's1');
			say({ t: 'in', d: 'cm0=' });
			await tick();
			assert.deepEqual(
				agent.calls.map((c) => c.op),
				['terminal.attach', 'terminal.input']
			);
			ws.close(1000, '');
			assert.equal(open.has(entry), true);
		} else {
			assert.deepEqual(ws.sent, [{ t: 'gone' }]);
			say({ t: 'in', d: 'cm0=' });
			say({ t: 'close' });
			await tick();
			assert.deepEqual(agent.calls, []);
			// it asks for one of its own then
			say({ t: 'open', cols: 80, rows: 24 });
			await tick();
			assert.equal(agent.calls[0].op, 'terminal.open');
		}
	}
});

// regression: the shell of another account was still taken over for a browser that had left meanwhile
test('a browser that left before the answer takes nothing over', async () => {
	let answer;
	const agent = fakeAgent(() => new Promise(() => undefined));
	const ws = new FakeWs();
	const entry = { id: null, leftAt: 0, end: () => undefined };
	const open = new Set([entry]);
	bridge(ws, {
		agent,
		resumeId: 's1',
		entry,
		open,
		shellOf: async () => ({}),
		opened: async () => ({ username: 'ali' }),
		mayResume: () => new Promise((r) => (answer = r))
	});
	await tick();
	ws.close(1000, '');
	answer(true);
	await tick();
	assert.deepEqual(agent.calls, []);
	assert.equal(open.size, 0);
});
