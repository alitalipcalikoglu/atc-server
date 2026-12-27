// docs/DEVELOPMENT.md is what somebody new works from: what it says about the checks and CI is held to
// them (before: the README named four parts of the browser tests while CI ran six).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { RULES } from './lint/rules.mjs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const doc = read('docs/DEVELOPMENT.md');

test('names as many parts of the browser tests as CI runs', () => {
	const parts = /shard: \[([\d, ]+)\]/.exec(read('.github/workflows/ci.yml'))[1].split(',').length;
	assert.equal(Number(/tarayıcı testleri (\d+) parçada/.exec(doc)?.[1]), parts);
});

test('says what each rule of the lint is for, and names no other', () => {
	const listed = [...doc.split('## Lint kuralları')[1].matchAll(/^\| `([a-z-]+)` \|/gm)];
	assert.deepEqual(new Set(listed.map((m) => m[1])), RULES);
});

test('has every folder of the repository, of the components and of the server code', () => {
	const inGit = execFileSync('git', ['ls-files'], {
		encoding: 'utf8',
		cwd: new URL('..', import.meta.url)
	}).split('\n');
	const foldersIn = (parent) => [
		...new Set(
			inGit
				.filter((f) => f.startsWith(parent) && f.slice(parent.length).includes('/'))
				.map((f) => f.slice(parent.length).split('/')[0])
		)
	];
	const map = doc.split('## Kod nerede')[1].split('\n## ')[0];
	const missing = ['', 'src/lib/components/', 'src/lib/server/'].flatMap((parent) =>
		foldersIn(parent).filter((f) => !map.includes(`\`${f}\``) && !map.includes(`\`${parent}${f}`))
	);
	assert.deepEqual(missing, []);
});

test('has every command of package.json', () => {
	const commands = doc.split('## Komutlar')[1].split('\n## ')[0];
	const missing = Object.keys(JSON.parse(read('package.json')).scripts).filter(
		(name) => !['prepare', 'test'].includes(name) && !commands.includes(`\`${name}\``)
	);
	assert.deepEqual(missing, []);
});

test('points at files and folders that are there', () => {
	const paths = [
		...doc.matchAll(/`((?:src|agent|e2e|e2e-real|scripts|docs|server|install)\/[^`<*\s]+)`/g)
	];
	assert.ok(paths.length > 12);
	for (const [, path] of paths)
		assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${path} is gone`);
});

// The decision log had entries of 3-6 kB in one line, which nobody could read, compare or search
test('new decisions stand one to a line', () => {
	const files = readdirSync(new URL('../docs/decisions/', import.meta.url)).sort();
	assert.ok(files.length > 0 && files.every((f) => /^\d{4}-\d\d\.md$/.test(f)));
	const log = files.flatMap((f) => read(`docs/decisions/${f}`).split('\n'));
	let day = '';
	for (const line of log) {
		day = /^- (\d{4}-\d\d-\d\d)/.exec(line)?.[1] ?? day;
		if (day < '2026-12-26') continue;
		assert.ok(line.length <= 600, `split into one line per decision: ${line.slice(0, 80)}`);
	}
});
