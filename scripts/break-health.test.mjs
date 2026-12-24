// The rollback checks of CI break the health answer of a copy of the source: scripts/lib/break-health.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { breakHealth } from './lib/break-health.mjs';

const route = readFileSync(new URL('../src/routes/api/health/+server.ts', import.meta.url), 'utf8');
const check = readFileSync(new URL('./install-rollback-check.sh', import.meta.url), 'utf8');

// regression (1.62.4): the route took one more thing from the request, the fixed first line the
// check looked for was gone, and the check installed the unbroken copy and called that a failure
test('the health route of today can be broken, whatever it takes from the request', () => {
	const broken = breakHealth(route, "url.searchParams.get('deep') === '1'");
	assert.notEqual(broken, route);
	assert.match(
		broken,
		/=> \{\n\tif \(url\.searchParams\.get\('deep'\) === '1'\) return json\(\{ ok: false \}, \{ status: 503 \}\);/
	);
	const other =
		'export const GET: RequestHandler = async ({ getClientAddress, locals, url }) => {\n};';
	assert.match(breakHealth(other, 'true'), /=> \{\n\tif \(true\) return json/);
});

test('a route that cannot be broken is an error, never a copy left whole', () => {
	assert.throws(() => breakHealth('export const GET = () => json({});', 'true'), /changed/);
	assert.throws(
		() => breakHealth('export const GET: RequestHandler = async ({ url }) => {', 'true'),
		/no longer takes getClientAddress/
	);
});

test('the check uses it, uses only what the route hands on, and stops when it fails', () => {
	assert.match(
		check,
		/node "\$SRC\/scripts\/lib\/break-health\.mjs" "\$dir\/src\/routes\/api\/health\/\+server\.ts" "\$2"/
	);
	assert.match(check, /^shopt -s inherit_errexit$/m);
	for (const [, condition] of check.matchAll(/broken \w+ ["\x27]([^\n]+?)["\x27]\)/g))
		for (const [name] of condition.matchAll(/\b(request|locals|params|cookies)\b/g))
			assert.fail(`the condition "${condition}" uses ${name}, which the check does not ask for`);
});
