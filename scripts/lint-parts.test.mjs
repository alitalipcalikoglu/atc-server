import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parts } from './lint-parts.mjs';

test('takes what ESLint lints, each file once, in parts of a size', () => {
	const files = ['b.ts', 'a.svelte', 'README.md', 'x.json', 'b.ts', 'c.mjs', 'd.css'];
	assert.deepEqual(parts(files, 2), [['a.svelte', 'b.ts'], ['c.mjs']]);
	assert.deepEqual(parts([], 2), []);
	const many = Array.from({ length: 125 }, (_, i) => `f${i}.ts`);
	assert.deepEqual(
		parts(many).map((p) => p.length),
		[60, 60, 5]
	);
});
