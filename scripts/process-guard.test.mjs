// server/process-guard.mjs: what the panel and the agent do with an error nobody handled.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { guardCounts, guardProcess } from '../server/process-guard.mjs';

const guard = fileURLToPath(new URL('../server/process-guard.mjs', import.meta.url));

function set(more = {}) {
	const target = new EventEmitter();
	const log = [];
	const calls = [];
	guardProcess({
		error: (fields, message) => log.push({ ...fields, message }),
		shutdown: (code) => calls.push(`shutdown ${code}`),
		exit: (code) => calls.push(`exit ${code}`),
		graceMs: 20,
		target,
		...more
	});
	return { target, log, calls };
}

test('a rejected promise is written down and counted; the process goes on', () => {
	const { target, log, calls } = set();
	assert.deepEqual(guardCounts(target), { rejections: 0, exceptions: 0, last: null, lastAt: null });
	const err = new TypeError('no such row');
	target.emit('unhandledRejection', err);
	target.emit('unhandledRejection', 'a plain text');
	const seen = guardCounts(target);
	assert.equal(seen.rejections, 2);
	assert.equal(seen.exceptions, 0);
	assert.equal(seen.last, 'a plain text');
	assert.ok(seen.lastAt > 0);
	assert.equal(log.length, 2);
	assert.equal(log[0].err, err);
	assert.match(log[0].message, /goes on/);
	assert.deepEqual(calls, []);
});

test('an error out of a listener closes the process in order, once, and ends it anyway after the grace', async () => {
	const { target, log, calls } = set();
	target.emit('uncaughtException', new Error('thrown in a listener'), 'uncaughtException');
	target.emit('uncaughtException', new Error('and another while closing'), 'uncaughtException');
	assert.deepEqual(calls, ['shutdown 1']);
	assert.equal(guardCounts(target).exceptions, 2);
	assert.equal(log.length, 2);
	assert.equal(log[0].origin, 'uncaughtException');
	await new Promise((r) => setTimeout(r, 60));
	assert.deepEqual(calls, ['shutdown 1', 'exit 1']);
});

test('a closing or a log that throws does not keep the process alive or hide the count', () => {
	const calls = [];
	const { target } = set({
		error: () => {
			throw new Error('the log is gone');
		},
		shutdown: () => {
			throw new Error('nothing to close');
		},
		exit: (code) => calls.push(`exit ${code}`)
	});
	target.emit('unhandledRejection', new Error('x'));
	assert.equal(guardCounts(target).rejections, 1);
	target.emit('uncaughtException', new Error('y'));
	assert.deepEqual(calls, ['exit 1']);
});

test('set up twice it listens once; a long message is cut', () => {
	const { target, log } = set();
	guardProcess({ error: () => log.push('second'), shutdown: () => undefined, target });
	assert.equal(target.listenerCount('unhandledRejection'), 1);
	target.emit('unhandledRejection', new Error('x'.repeat(1000)));
	assert.ok(guardCounts(target).last.length < 320);
	assert.equal(log.length, 1);
});

// the real thing: without the guard Node ends the process with code 1 at the first of these
test('a real process lives through a rejected promise and ends with a failure on a thrown error', () => {
	const run = (body) =>
		spawnSync(
			process.execPath,
			[
				'--input-type=module',
				'-e',
				`import { guardProcess, guardCounts } from ${JSON.stringify(guard)};
				guardProcess({ error: (f, m) => console.log('LOG ' + m), shutdown: (code) => { console.log('CLOSED'); process.exit(code); } });
				${body}`
			],
			{ encoding: 'utf8' }
		);
	const lives = run(
		"Promise.reject(new Error('nobody listens')); setTimeout(() => console.log('ALIVE ' + guardCounts().rejections), 50);"
	);
	assert.equal(lives.status, 0, lives.stderr);
	assert.match(lives.stdout, /LOG a promise was rejected[^\n]*\nALIVE 1/);
	const ends = run(
		"setTimeout(() => { throw new Error('out of a timer'); }, 10); setTimeout(() => console.log('TOO LATE'), 500);"
	);
	assert.equal(ends.status, 1);
	assert.match(ends.stdout, /LOG an error was thrown out of a listener[^\n]*\nCLOSED/);
	assert.doesNotMatch(ends.stdout, /TOO LATE/);
});

test('the panel and the agent both set it up', () => {
	const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
	assert.match(read('server/index.mjs'), /guardProcess\(\{/);
	assert.match(read('agent/src/main.ts'), /guardProcess\(\{/);
});
