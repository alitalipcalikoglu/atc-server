import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HIDDEN_PATTERNS, hiddenInSite } from './site-hidden.js';

const HIDDEN = [
	'/.env',
	'/.env.local',
	'/.env.production',
	'/.npmrc',
	'/.git/config',
	'/.git',
	'/a/.htpasswd',
	'/a/b/.svn/entries',
	'/assets/.DS_Store',
	'/.well-known/.secret',
	'/.well-known/acme-challenge/.x',
	'/.well-knownx/file',
	'/.Well-Known/security.txt',
	'/a/.well-known/security.txt',
	'//.env',
	'/a//.env',
	'/..',
	'/.'
];
const SHOWN = [
	'/',
	'/index.html',
	'/a.b/c.d',
	'/app.v1.2.js',
	'/a/b/c..d',
	'/.well-known',
	'/.well-known/',
	'/.well-known/security.txt',
	'/.well-known/acme-challenge/token',
	'/file.',
	'/a/file.env'
];

// audit 2026-12-23: only `.git` and `.env` were hidden; `.env.local` and `.npmrc` were given out
describe('what a static site never gives out', () => {
	it('is every name with a dot in front, but the well-known folder at the top', () => {
		for (const path of HIDDEN) expect(hiddenInSite(path), path).toBe(true);
		for (const path of SHOWN) expect(hiddenInSite(path), path).toBe(false);
		// as a file lies below the folder of the site
		expect(hiddenInSite('.env.local')).toBe(true);
		expect(hiddenInSite('assets/app.js')).toBe(false);
		expect(hiddenInSite('.well-known/security.txt')).toBe(false);
	});

	it('is the same for Caddy, which gets the rule as patterns', () => {
		const below = new RegExp(HIDDEN_PATTERNS.below);
		const top = new RegExp(HIDDEN_PATTERNS.top);
		const wellKnown = new RegExp(HIDDEN_PATTERNS.wellKnown);
		const caddy = (path: string) => below.test(path) || (top.test(path) && !wellKnown.test(path));
		for (const path of [...HIDDEN, ...SHOWN]) expect(caddy(path), path).toBe(hiddenInSite(path));
		// RE2 has no look-around and no back references
		for (const pattern of Object.values(HIDDEN_PATTERNS)) expect(pattern).not.toMatch(/\(\?|\\\d/);
	});

	it('is the same in the file server of static apps, which cannot import the rule', () => {
		const source = readFileSync('install/static-server.mjs', 'utf8');
		const body = /function hiddenInSite\(path\) \{\n([\s\S]*?)\n\}/.exec(source)?.[1];
		expect(body, 'install/static-server.mjs has no hiddenInSite(path)').toBeTruthy();
		// eslint-disable-next-line @typescript-eslint/no-implied-eval -- the server's own function, as it is written there
		const theirs = new Function('path', body ?? '') as (path: string) => boolean;
		for (const path of [...HIDDEN, ...SHOWN]) expect(theirs(path), path).toBe(hiddenInSite(path));
	});
});
