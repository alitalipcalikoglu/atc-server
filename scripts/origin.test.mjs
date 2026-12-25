// The one rule for "sent by the panel's own pages" (server/origin.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isOwnOrigin } from '../server/origin.mjs';
import { sessionSecure } from './lib/env.mjs';

// regression (audit): the terminal answered 403 where the pages worked, behind a proxy that ends TLS
test('takes the configured address and the one the request came to', () => {
	const own = { origin: 'http://panel.example.com', host: 'panel.example.com' };
	assert.ok(isOwnOrigin('http://panel.example.com', own));
	assert.ok(isOwnOrigin('https://panel.example.com', own));
	assert.ok(
		isOwnOrigin('http://10.0.0.5:3900', { origin: 'https://x.test', host: '10.0.0.5:3900' })
	);
	assert.ok(isOwnOrigin('https://panel.example.com', { host: 'Panel.Example.com' }));
});
// review (whole-project analysis): only the name was compared, so a page served over plain http in
// the panel's name could write to the panel that is on TLS
test('refuses plain http in the name of a panel that is on TLS', () => {
	const own = { origin: 'https://panel.example.com', host: 'panel.example.com', secure: true };
	assert.equal(isOwnOrigin('http://panel.example.com', own), false);
	assert.ok(isOwnOrigin('https://panel.example.com', own));
	assert.ok(isOwnOrigin('http://10.0.0.5:3900', { host: '10.0.0.5:3900', secure: false }));
});
test('refuses other sites, no origin and other schemes', () => {
	const own = { origin: 'https://panel.example.com', host: 'panel.example.com' };
	for (const from of [undefined, null, '', 'null', 'https://evil.test', 'ftp://panel.example.com'])
		assert.equal(isOwnOrigin(from, own), false, String(from));
	assert.equal(isOwnOrigin('https://evil.test', {}), false);
});

// audit 2026-12-23: SESSION_SECURE=1 gave Secure cookies and a terminal that took a plain http origin
test('one reading of SESSION_SECURE for the panel, its server, the agent and the setup', () => {
	assert.deepEqual(
		['true', '1', 'false', '0', '', undefined].map((v) => sessionSecure(v)),
		[true, true, false, false, true, true]
	);
	assert.equal(sessionSecure(undefined, false), false);
	assert.throws(() => sessionSecure('yes'), /SESSION_SECURE is "yes"/);
	const own = { origin: 'https://panel.example.com', host: 'panel.example.com' };
	assert.equal(
		isOwnOrigin('http://panel.example.com', { ...own, secure: sessionSecure('1') }),
		false
	);
	// nobody compares the text itself any more
	for (const file of [
		'server/index.mjs',
		'agent/src/ops/panel.ts',
		'scripts/lib/setup-answers.mjs',
		'src/lib/server/config.ts'
	]) {
		const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
		assert.match(text, /sessionSecure\(/, file);
		assert.doesNotMatch(text, /SESSION_SECURE\s*[!=]==\s*'/, file);
	}
});
