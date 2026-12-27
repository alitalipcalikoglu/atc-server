// The terminals of a sign-in that is over (server/session-watch.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEFT_CHECK_MS, LEFT_MS, sessionWatch, UNSURE_MS } from '../server/session-watch.mjs';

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

// regression: a question that failed counted as a yes, for ever: a root shell stayed open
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
	// still asked about, if less often: the sign-in turns out to be over, and the shell goes
	answer = async () => null;
	pass(LEFT_CHECK_MS);
	await watch.round();
	assert.deepEqual(did, ['drop a', 'end a', 'close a']);
	assert.equal(open.size, 0);
});

// regression: a check may take five seconds and a round began every three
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
	// their pages are left by now: asked about again half a minute after the last answer
	pass(LEFT_CHECK_MS);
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

// regression: a shell whose page was left was asked about every 3 seconds for eleven minutes,
// and the timer ran for the whole life of the panel, terminals or not
test('a left shell is asked about twice a minute, an open one at every round', async () => {
	let asked = 0;
	const { entry, watch, pass } = setup(() => (asked++, Promise.resolve(true)));
	const e = entry('s1');
	await watch.round();
	pass(3000);
	await watch.round();
	assert.equal(asked, 2);
	// its page is left
	e.drop();
	for (let i = 0; i < 3; i++) {
		pass(3000);
		await watch.round();
	}
	assert.equal(asked, 2);
	pass(LEFT_CHECK_MS);
	await watch.round();
	assert.equal(asked, 3);
});

test('the rounds run only while a terminal is open', async () => {
	const { entry, open, watch } = setup(() => Promise.resolve(true));
	assert.equal(watch.awake, false);
	const e = entry('s1');
	watch.wake(5);
	watch.wake(5);
	assert.equal(watch.awake, true);
	open.delete(e);
	await new Promise((r) => setTimeout(r, 30));
	assert.equal(watch.awake, false);
});
