// Regression: after a few recovery commands one after another systemd refused the panel its next
// start ("start request repeated too quickly"), and a change of the key left it down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bringUp } from './lib/units.mjs';

test('the earlier starts are forgotten before the next one', () => {
	const asked = [];
	const note = (/** @type {string[]} */ args) => asked.push(args.join(' '));
	bringUp('restart', ['atc-panel'], { run: note, forget: note });
	assert.deepEqual(asked, ['reset-failed atc-panel', 'restart atc-panel']);
});

test('no command of the administrator starts a service past it', () => {
	for (const file of ['recover', 'restore', 'start']) {
		const text = readFileSync(new URL(`./${file}.mjs`, import.meta.url), 'utf8');
		assert.doesNotMatch(text, /'systemctl', \['(re)?start'/, file);
	}
});
