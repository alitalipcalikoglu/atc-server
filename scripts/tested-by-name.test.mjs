// A long source file no test names is one nobody notices when it breaks: the part of a restore that
// puts the panel's own accounts back had no test at all.
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const LONG = 300;
/** What runs these instead of a test that imports them. */
const OTHERWISE = {
	'agent/src/ops/docker-compose.ts':
		'its operations are run by e2e-real/compose-rules.real.spec.ts, loaded with all others',
	'scripts/os-test/exercise.mjs': 'itself a test: runs against an installed server',
	'scripts/os-test/faults.mjs': 'itself a test: runs against an installed server',
	'scripts/os-test/features.mjs': 'itself a test: runs against an installed server',
	'scripts/screenshots/seed.mjs': 'makes the sample data of the pictures',
	'scripts/tour/walk.mjs': 'itself a look at an installed panel (npm run tour)',
	'scripts/soak.mjs': 'itself a test: hours of load on an installed server',
	'src/lib/server/platform/db-growth.perf.ts': 'itself a measurement (nightly.yml)',
	'src/lib/shared/agent/ops/schemas.ts':
		'the shapes the op table is made of: every op test reads them'
};

const files = (/** @type {string[]} */ patterns) =>
	globSync(patterns, { cwd: root }).filter((f) => !/paraglide|node_modules/.test(f));
const read = (/** @type {string} */ f) => readFileSync(root + f, 'utf8');

test('every long source file is named by a test, or listed with what runs it', () => {
	const isTest = (/** @type {string} */ f) => /\.(spec|test|real\.spec|e2e)\.(ts|mjs)$/.test(f);
	// (this file names the ones above)
	const self = basename(fileURLToPath(import.meta.url));
	const all = files(['src/lib/**/*.ts', 'agent/src/**/*.ts', 'scripts/**/*.mjs']).filter(
		(f) => basename(f) !== self
	);
	const tests = [...all.filter(isTest), ...files(['e2e/*.ts', 'e2e-real/*.ts'])].map(read).join();
	const unnamed = all.filter((f) => {
		if (isTest(f) || read(f).split('\n').length <= LONG) return false;
		const name = basename(f).replace(/\.(ts|mjs)$/, '');
		return !['js', 'ts', 'mjs'].some((end) => tests.includes(`/${name}.${end}'`));
	});
	assert.deepEqual(unnamed.sort(), Object.keys(OTHERWISE).sort());
});
