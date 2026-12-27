// The panel's own build of Caddy: what the workflows and scripts read out of caddy-filter.ts is there,
// and the release that brings the files is not one still to come.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { older } from './pins-check.mjs';

const read = (/** @type {string} */ f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const text = read('src/lib/shared/caddy-filter.ts');

test('the build names its version, its release and both sums', () => {
	const version = /^\tversion: '(\d+\.\d+\.\d+)-\d+',$/m.exec(text)?.[1];
	assert.ok(version);
	assert.match(read('caddy/go.mod'), new RegExp(`caddyserver/caddy/v2 v${version}$`, 'm'));
	for (const arch of ['amd64', 'arm64'])
		assert.match(text, new RegExp(`^\t\t${arch}: '[0-9a-f]{64}'`, 'm'));
	const release = /^\trelease: '(\d+\.\d+\.\d+)',$/m.exec(text)?.[1];
	assert.ok(release && !older(JSON.parse(read('package.json')).version, release));
});
