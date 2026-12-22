// The terminals of a sign-in that is over (server/session-watch.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEFT_MS, sessionWatch, UNSURE_MS } from '../server/session-watch.mjs';

function setup(authorize) {
	let t = 1_000_000;
	const did = [];
	const open = new Set();
	const entry = (id) => {
		const e = {
			id,
			leftAt: 0,
			okAt: t,
			end: () => did.push(`end ${id}`),
			// the closed connection leaves the shell behind, as the bridge does
			drop: () => (did.push(`drop ${id}`), (e.leftAt = t))
		};
		open.add(e);
		return e;
	};
	const closeShell = async (id) => did.push(`close ${id}`);
	const watch = sessionWatch({ open, authorize, closeShell, now: () => t });
	return { did, open, entry, watch, pass: (ms) => (t += ms) };
}

// review: a question that failed counted as a yes, for ever: a root shell stayed open
test('a terminal nobody can vouch for is let go after a short while, its shell stays', async () => {
	let answer = () => Promise.reject(new Error('timeout'));
	const { did, open, entry, watch, pass } = setup(() => answer());
	entry('a');
	pass(UNSURE_MS - 1000);
	await watch.round();
	assert.deepEqual(did, []);
	// one answer in between starts the time again
	answer = async () => ({ ok: true });
	await watch.round();
	answer = () => Promise.reject(new Error('timeout'));
	pass(UNSURE_MS);
	await watch.round();
	assert.deepEqual(did, []);
	pass(1000);
	await watch.round();
	await watch.round();
	assert.deepEqual(did, ['drop a']);
	// still asked about: the sign-in turns out to be over, and the shell goes
	answer = async () => null;
	await watch.round();
	assert.deepEqual(did, ['drop a', 'end a', 'close a']);
	assert.equal(open.size, 0);
});

// review: a check may take five seconds and a round began every three
test('one question at a time for each terminal, and a hanging one does not keep it open', async () => {
	const waiting = [];
	const { did, entry, watch, pass } = setup(() => new Promise((r) => waiting.push(r)));
	entry('a');
	entry('b');
	const first = watch.round();
	await watch.round();
	assert.equal(waiting.length, 2);
	pass(UNSURE_MS + 1);
	await watch.round();
	assert.deepEqual(did, ['drop a', 'drop b']);
	waiting.forEach((r) => r({ ok: true }));
	await first;
	void watch.round();
	assert.equal(waiting.length, 4);
});

test('a shell taken over by a sign-in that holds stays; one left alone is forgotten', async () => {
	const { did, open, entry, watch, pass } = setup(async (e) => (e.over ? null : { ok: true }));
	entry('a').over = true;
	entry('a');
	await watch.round();
	assert.deepEqual(did, ['end a']);
	[...open][0].leftAt = 1;
	pass(LEFT_MS);
	await watch.round();
	assert.equal(open.size, 0);
});
