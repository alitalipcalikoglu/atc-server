// docs/DEVELOPMENT.md is what somebody new works from: what it says about the checks and CI is held to
// them (audit 2026-12-26: the README named four parts of the browser tests while CI ran six).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const doc = read('docs/DEVELOPMENT.md');

test('names as many parts of the browser tests as CI runs', () => {
	const parts = /shard: \[([\d, ]+)\]/.exec(read('.github/workflows/ci.yml'))[1].split(',').length;
	assert.equal(Number(/tarayıcı testleri (\d+) parçada/.exec(doc)?.[1]), parts);
});

test('says what each rule of dup-check is for', () => {
	const source = read('scripts/dup-check.mjs');
	const rules = new Set(
		[
			...source.matchAll(/(?:rule: |add\([^,()]+, |^\s*\[\/.*?\/[a-z]*, )'([a-z]+(?:-[a-z]+)*)'/gm)
		].map((m) => m[1])
	);
	assert.ok(rules.size > 40, `${rules.size} rules found`);
	const listed = [...doc.split('## Lint kuralları')[1].matchAll(/^\| `([a-z-]+)` \|/gm)];
	for (const [, rule] of listed) assert.ok(source.includes(`'${rule}'`), `${rule} is gone`);
	for (const rule of rules) assert.ok(doc.includes(`| \`${rule}\` |`), `${rule} is not explained`);
});

test('points at files and folders that are there', () => {
	const paths = [...doc.matchAll(/`((?:src|agent|e2e|e2e-real|scripts|docs)\/[^`<*\s]+)`/g)];
	assert.ok(paths.length > 12);
	for (const [, path] of paths)
		assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${path} is gone`);
});

// The decision log had entries of 3-6 kB in one line, which nobody could read, compare or search
test('new decisions stand one to a line', () => {
	const log = read('project_state.md').split('## Karar kaydı')[1].split('\n');
	let day = '';
	for (const line of log) {
		day = /^- (\d{4}-\d\d-\d\d)/.exec(line)?.[1] ?? day;
		if (day < '2026-12-26') continue;
		assert.ok(line.length <= 600, `split into one line per decision: ${line.slice(0, 80)}`);
	}
});
