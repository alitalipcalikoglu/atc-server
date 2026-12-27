import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { FOLDERS, GROUPS, parts } from './lint-parts.mjs';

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

test('side by side every file is in one group: a folder of its own, or all but these', () => {
	assert.deepEqual(GROUPS.slice(0, -1), [...FOLDERS.map((f) => [f])]);
	const [all, ...rest] = GROUPS.at(-1);
	assert.equal(all, '.');
	assert.deepEqual(
		rest.filter((a) => a !== '--ignore-pattern'),
		FOLDERS.map((f) => `${f}/**`)
	);
	for (const folder of FOLDERS) assert.ok(existsSync(new URL(`../${folder}`, import.meta.url)));
});
