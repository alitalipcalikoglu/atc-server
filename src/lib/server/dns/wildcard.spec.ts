import { X509Certificate } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	fired: [] as string[],
	resolved: [] as string[]
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('../config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 6).toString('base64')
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('../db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/notify/events.js', () => ({
	fire: (kind: string, key: string) => state.fired.push(`${kind} ${key}`),
	resolve: (kind: string, key: string) => state.resolved.push(`${kind} ${key}`)
}));

import { getJob, runningJob, settled } from '#lib/server/platform/jobs.js';
import { buildCaddyConfig, sendCaddy } from '#lib/server/caddy/load.js';
import { lookForHeldCerts } from '#lib/server/caddy/held-certs.js';
import { createSite, deleteSite, setSiteEnabled, siteInput } from '#lib/server/sites/sites.js';
import { fakeDns, fakeRecords } from './fake.js';
import { currentProvider, addDnsAccount } from './accounts.js';
import { issueWildcard, sweepChallenges } from './acme.js';
import { getSetting } from '../settings.js';
import type { DnsProvider } from './types.js';
import {
	certFilesForCaddy,
	ensureWildcards,
	isDue,
	listDnsCerts,
	startWildcardJob,
	wantedWildcards,
	wildcardCertFiles
} from './wildcard.js';
import { testDb } from '#lib/server/db/db-testing.js';

const ZONE = { id: 'zone-example-test', name: 'example.test' };
const NAME = '*.example.test';

beforeAll(() => (process.env.ATC_E2E_FAKE_STATS = '1'));
afterAll(() => delete process.env.ATC_E2E_FAKE_STATS);
beforeEach(async () => {
	state.db = testDb();
	state.fired.length = 0;
	state.resolved.length = 0;
	for (const r of [...fakeRecords()]) await fakeDns('t').remove(ZONE, r.id);
	createSite(
		siteInput.parse({ name: 'Wild', domains: `${NAME}, example.test`, kind: 'static' }),
		state.db
	);
});

async function finish(id: string): Promise<void> {
	await settled(id, 10_000);
	const job = getJob(id)!;
	if (job.status !== 'ok') throw new Error(job.lines.join('\n'));
}

// the config that is made and the files that are written come from the same certificates: Caddy
// refuses a config that names a file which is not there
const written = () => certFilesForCaddy().map((f) => `/etc/caddy/atc-certs/${f.name}.crt`);
type Made = {
	apps: {
		http: {
			servers: { atc: { automatic_https?: { skip?: string[]; skip_certificates?: string[] } } };
		};
		tls?: { certificates: { load_files: { certificate: string }[] } };
	};
};
const made = () =>
	buildCaddyConfig(state.db!, { domain: null, port: 3900, tls: false }) as unknown as Made;
const named = () => (made().apps.tls?.certificates.load_files ?? []).map((f) => f.certificate);

describe('wildcard certificates', () => {
	it('gives a certificate of a site that is off on, so that its 503 goes over HTTPS', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		await finish(startWildcardJob(NAME, () => Promise.resolve()).id);
		expect(written()).toHaveLength(1);
		expect(named()).toEqual(written());
		setSiteEnabled('wild', false, state.db!);
		expect(named()).toEqual(written());
		expect(named()).toHaveLength(1);
		const names = () => made().apps.http.servers.atc.automatic_https;
		// the name without a certificate orders none
		expect(names()).toEqual({ skip: ['example.test'], skip_certificates: [NAME] });
		// until it has run out
		expect(certFilesForCaddy(state.db!, new Date('2100-01-01'))).toEqual([]);

		// Caddy's own for a name of it is shown too, while it lasts
		const caddys = (id: string, notAfter: string) =>
			lookForHeldCerts(state.db!, {
				call: (() =>
					Promise.resolve({ certs: [{ id, domain: 'example.test', notAfter }] })) as never
			});
		await caddys('acme/example.test', '2099-01-01T00:00:00.000Z');
		expect(names()).toEqual({ skip_certificates: [NAME] });
		await lookForHeldCerts(state.db!, { call: () => Promise.reject(new Error('away')) });
		expect(names()?.skip).toBeUndefined();
		await caddys('acme/example.test', '2020-01-01T00:00:00.000Z');
		expect(names()?.skip).toEqual(['example.test']);
		await caddys('local/example.test', '2099-01-01T00:00:00.000Z');
		expect(names()?.skip).toEqual(['example.test']);
		setSiteEnabled('wild', true, state.db!);
		await caddys('acme/example.test', '2099-01-01T00:00:00.000Z');
		expect(getSetting('held_certs', state.db!)).toBeUndefined();
	});

	it('wants the wildcard names of enabled HTTPS sites only', () => {
		createSite(
			siteInput.parse({ name: 'Plain', domains: '*.plain.test', kind: 'static', tls: 'none' }),
			state.db!
		);
		expect(wantedWildcards()).toEqual([NAME]);
	});

	it('gets one through the DNS provider: the TXT record comes and goes, the key is stored encrypted', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		let applied = 0;
		const job = startWildcardJob(NAME, () => Promise.resolve(applied++));
		await finish(job.id);
		expect(job.lines.join('\n')).toContain('_acme-challenge.example.test');
		expect(fakeRecords().filter((r) => r.type === 'TXT')).toEqual([]);
		expect(applied).toBe(1);
		const [row] = listDnsCerts();
		expect(row).toMatchObject({ name: NAME, issuer: 'ATC E2E CA', error: null });
		expect(row.keyEnc).not.toContain('PRIVATE KEY');
		expect(new X509Certificate(row.cert!).subjectAltName).toBe(`DNS:${NAME}`);
		// Caddy gets the files named by the fingerprint, with the key in clear
		const [file] = certFilesForCaddy();
		expect(file.name).toMatch(/^[a-f0-9]{64}$/);
		expect(file.key).toContain('PRIVATE KEY');
		expect(wildcardCertFiles()[0]).toMatchObject({ domain: NAME, sans: [NAME] });
		expect(state.resolved).toContain(`cert.failed ${NAME}`);
	});

	it('records a failure, tells about it, and does not try again for a while', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		const job = startWildcardJob(NAME, () => Promise.reject(new Error('caddy refused')));
		await settled(job.id, 10_000);
		expect(getJob(job.id)!.status).toBe('failed');
		const row = listDnsCerts()[0];
		expect(row.error).toBe('caddy refused');
		expect(state.fired).toEqual([`cert.failed ${NAME}`]);
		// without a certificate it is tried again after the pause; this one got its certificate
		const none = { ...row, notAfter: null };
		expect(isDue(none, new Date())).toBe(false);
		expect(isDue(none, new Date(Date.now() + 13 * 3_600_000))).toBe(true);
		expect(isDue(row, new Date(Date.now() + 13 * 3_600_000))).toBe(false);
	});

	it('is due without a certificate and 30 days before its end', () => {
		const base = { name: NAME, createdAt: '', error: null, triedAt: null } as const;
		const now = new Date('2026-12-19T00:00:00Z');
		expect(isDue(undefined, now)).toBe(true);
		expect(isDue({ ...base, notAfter: '2027-02-01T00:00:00Z' } as never, now)).toBe(false);
		expect(isDue({ ...base, notAfter: '2027-01-10T00:00:00Z' } as never, now)).toBe(true);
	});

	it('starts nothing without a DNS provider and forgets the certificate of a removed name', async () => {
		expect(ensureWildcards(() => Promise.resolve())).toEqual([]);
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		const [started] = ensureWildcards(() => Promise.resolve());
		expect(started).toBe(NAME);
		await finish(runningJob(`dns.cert:${NAME}`)!.id);
		expect(listDnsCerts()).toHaveLength(1);
		// regression: the certificate and its key went the moment no site served the name;
		// a site switched off and on again, or a change Caddy refused, had to get a new one
		deleteSite('wild', state.db!);
		ensureWildcards(() => Promise.resolve());
		expect(listDnsCerts()).toHaveLength(1);
		// regression: Caddy got it all the same, ordered none of its own for the names it covers, and
		// went on showing it past its end
		expect(written()).toEqual([]);
		expect(named()).toEqual([]);
		expect(wildcardCertFiles()[0]).toMatchObject({ domain: NAME, idle: true });
		// it goes when it has run out
		const end = new Date(Date.parse(listDnsCerts()[0].notAfter!) + 1000);
		ensureWildcards(() => Promise.resolve(), state.db!, end);
		expect(listDnsCerts()).toEqual([]);
	});

	it('writes the files, loads the config and only then removes what is no longer used', async () => {
		const calls: string[] = [];
		const agent = (fail?: string) => ({
			call: ((op: string, params: { prune?: boolean }) => {
				calls.push(op === 'caddy.certs.sync' ? `${op} prune=${String(params.prune)}` : op);
				return op === fail
					? Promise.reject(new Error(`${op} failed`))
					: Promise.resolve({ ok: true, warnings: ['w'] });
			}) as never
		});
		expect(await sendCaddy({}, [], agent())).toEqual(['w']);
		expect(calls).toEqual([
			'caddy.certs.sync prune=false',
			'caddy.config.load',
			'caddy.certs.prune'
		]);
		// a refused load removes nothing: the saved config still names the old files
		calls.length = 0;
		await expect(sendCaddy({}, [], agent('caddy.config.load'))).rejects.toThrow('failed');
		expect(calls).toEqual(['caddy.certs.sync prune=false', 'caddy.config.load']);
		// files that could not be removed are no failure of the load
		expect(await sendCaddy({}, [], agent('caddy.certs.prune'))).toEqual(['w']);
	});
});

// regression: the id of the validation record was in memory alone and forgotten before its
// removal was tried, so a record that outlived its order stayed for good
describe('a validation record that outlives its order', () => {
	const RECORD = '_acme-challenge.example.test';
	const txt = () => fakeRecords().filter((r) => r.type === 'TXT' && r.name === RECORD);
	/** An order whose record is not removed: the provider refuses, as when the panel ends first. */
	async function orderThatLeavesItsRecord(): Promise<string> {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		const real = currentProvider()!;
		const refusing: DnsProvider = {
			...real,
			remove: () => Promise.reject(new Error('provider is away'))
		};
		const lines: string[] = [];
		await issueWildcard(NAME, { provider: refusing, emit: (l) => lines.push(l) });
		expect(lines.join('\n')).toContain('could not be removed: provider is away');
		expect(txt()).toHaveLength(1);
		return txt()[0].id;
	}
	const foreign = () =>
		fakeDns('t').create(ZONE, { type: 'TXT', name: RECORD, content: 'somebody-else' });

	it('is written down and removed at the start of the panel; a record of somebody else stays', async () => {
		const own = await orderThatLeavesItsRecord();
		const other = await foreign();
		expect(getSetting('acme_challenges')).toEqual([
			{ name: NAME, record: RECORD, zone: { ...ZONE, account: 'cloudflare' }, id: own }
		]);
		expect(await sweepChallenges(currentProvider())).toBe(1);
		expect(txt().map((r) => r.id)).toEqual([other.id]);
		expect(getSetting('acme_challenges')).toEqual([]);
		// nothing more to do the next time, and nothing without a provider
		expect(await sweepChallenges(currentProvider())).toBe(0);
		expect(await sweepChallenges(null)).toBe(0);
	});

	it('is removed before the next order of the name opens its own', async () => {
		const own = await orderThatLeavesItsRecord();
		const other = await foreign();
		const lines: string[] = [];
		const seen: string[][] = [];
		const real = currentProvider()!;
		const watching: DnsProvider = {
			...real,
			create: async (zone, record) => {
				// the old one is gone by the time the new one comes
				seen.push(txt().map((r) => r.id));
				return real.create(zone, record);
			}
		};
		await issueWildcard(NAME, { provider: watching, emit: (l) => lines.push(l) });
		expect(seen).toEqual([[other.id]]);
		expect(lines.join('\n')).toContain('Removed 1 TXT record(s) an earlier order left');
		expect(txt().map((r) => r.id)).toEqual([other.id]);
		expect(txt().some((r) => r.id === own)).toBe(false);
		expect(getSetting('acme_challenges')).toEqual([]);
	});

	it('is forgotten when somebody removed it by hand', async () => {
		const own = await orderThatLeavesItsRecord();
		await fakeDns('t').remove(ZONE, own);
		expect(await sweepChallenges(currentProvider())).toBe(0);
		expect(getSetting('acme_challenges')).toEqual([]);
	});
});
