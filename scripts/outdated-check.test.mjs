import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { held, outOfReach } from './outdated-check.mjs';

test('only a release the range does not reach is named', () => {
	const at = (wanted, latest) => ({ current: '1.0.0', wanted, latest });
	assert.deepEqual(
		outOfReach(
			{ a: at('1.2.0', '1.2.0'), b: at('1.2.0', '2.0.0'), c: at('26.1.0', '27.3.0') },
			{ c: ['27', 'why'] }
		),
		['b: 1.2.0 is the newest we take, 2.0.0 is out']
	);
	// the line after the one that was decided about is news again
	assert.equal(outOfReach({ c: at('26.1.0', '28.0.0') }, { c: ['27', 'why'] }).length, 1);
});

test('what is held back on purpose has its reason in docs/DEVELOPMENT.md', () => {
	const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
	const names = held(JSON.parse(read('package.json')));
	assert.ok(names.includes('yaml') && names.includes('pm2 > semver'), names.join());
	const doc = read('docs/DEVELOPMENT.md');
	for (const name of names) assert.ok(doc.includes(`| \`${name}\` |`), `no reason for ${name}`);
});
