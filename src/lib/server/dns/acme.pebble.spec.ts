// The real ACME flow against Pebble, Let's Encrypt's test CA, with its DNS test server for the
// TXT record. Needs both running (scripts/pebble.sh starts them in Docker); skipped otherwise.
import https from 'node:https';
import { X509Certificate } from 'node:crypto';
import acme from 'acme-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../db/index.js';
import type { DnsProvider } from './types.js';

const PEBBLE = process.env.ATC_PEBBLE_URL;
const CHALLTEST = process.env.ATC_CHALLTEST_URL ?? 'http://127.0.0.1:8055';

vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('../config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 6).toString('base64')
	}
}));

import { getSetting } from '../settings.js';
import { issueWildcard } from './acme.js';
import { testDb } from '#lib/server/db/db-testing.js';

/** A provider whose records live in Pebble's DNS test server. */
function challtest(): DnsProvider & { live: Map<string, string> } {
	const live = new Map<string, string>();
	const post = (path: string, body: unknown) =>
		fetch(`${CHALLTEST}/${path}`, { method: 'POST', body: JSON.stringify(body) });
	return {
		live,
		zones: () => Promise.resolve([{ id: 'z', name: 'pebble.test' }]),
		records: () => Promise.resolve([]),
		async create(_zone, r) {
			await post('set-txt', { host: `${r.name}.`, value: r.content });
			live.set(r.name, r.content);
			return { id: r.name, ...r, proxied: false };
		},
		update: () => Promise.reject(new Error('not used')),
		async remove(_zone, id) {
			await post('clear-txt', { host: `${id}.` });
			live.delete(id);
		},
		purge: () => Promise.reject(new Error('not used'))
	};
}

describe.skipIf(!PEBBLE)('ACME DNS-01 against Pebble', () => {
	let db: ReturnType<typeof createDb>;
	beforeEach(() => {
		db = testDb();
		// Pebble's own TLS certificate is made up at its start: trusted for this test only
		acme.axios.defaults.httpsAgent = new https.Agent({ rejectUnauthorized: false });
	});

	it('gets a wildcard certificate, removes the TXT record and reuses the account', async () => {
		const provider = challtest();
		const lines: string[] = [];
		const opts = {
			provider,
			emit: (l: string) => lines.push(l),
			directory: PEBBLE,
			backoff: { attempts: 5, min: 500, max: 1_000 },
			verify: false,
			db
		};
		const got = await issueWildcard('*.pebble.test', opts);
		expect(new X509Certificate(got.cert).subjectAltName).toBe('DNS:*.pebble.test');
		expect(got.key).toContain('PRIVATE KEY');
		expect(got.fingerprint).toMatch(/^[a-f0-9]{64}$/);
		expect(lines).toContain('Opening the TXT record _acme-challenge.pebble.test');
		expect(provider.live.size).toBe(0);
		const account = getSetting('acme_account', db);
		expect(account?.keyEnc).toBeTruthy();
		// a second order uses the same account
		await issueWildcard('*.pebble.test', opts);
		expect(getSetting('acme_account', db)).toEqual(account);
	}, 60_000);

	// audit 2026-12-26: the address of one account beside the key of the other
	it('renews after two first orders at once', async () => {
		const opts = {
			provider: challtest(),
			emit: () => undefined,
			directory: PEBBLE,
			backoff: { attempts: 5, min: 500, max: 1_000 },
			verify: false,
			db
		};
		await Promise.all(
			['*.one.pebble.test', '*.two.pebble.test'].map((n) => issueWildcard(n, opts))
		);
		const again = await issueWildcard('*.one.pebble.test', opts);
		expect(again.cert).toContain('BEGIN CERTIFICATE');
	}, 60_000);
});
