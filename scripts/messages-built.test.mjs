import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { missingTexts } from './messages-built.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

// the plugins came from a CDN, unpinned, and ran while the panel was built on the server
test('the build runs no code that package-lock.json does not name', () => {
	const { modules } = JSON.parse(read('project.inlang/settings.json'));
	const { packages } = JSON.parse(read('package-lock.json'));
	assert.ok(modules.length > 0);
	for (const path of modules) {
		const [, name] = /^\.\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path) ?? [];
		assert.ok(packages[`node_modules/${name}`]?.integrity, `${path} is not a locked package`);
		assert.ok(existsSync(new URL(path, root)), `${path} is not there`);
	}
});

test('a build without its texts is told from a whole one', () => {
	const declared =
		'export const save: (() => string);\ndeclare const x: 1;\nexport { x as "try" }\n';
	assert.deepEqual(missingTexts({ $schema: '', save: 'a', try: 'b' }, declared), []);
	assert.deepEqual(missingTexts({ save: 'a', gone: 'b' }, declared), ['gone']);
	assert.deepEqual(missingTexts({ save: 'a' }, ''), ['save']);
	assert.match(JSON.parse(read('package.json')).scripts.build, /messages-built\.mjs/);
});
