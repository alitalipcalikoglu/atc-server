import { X509Certificate } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '../db/index.js';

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

import { getJob, runningJob, settled } from '../jobs.js';
import { createSite, deleteSite, siteInput } from '../sites.js';
import { fakeDns, fakeRecords } from './fake.js';
import { saveToken } from './provider.js';
import {
	certFilesForCaddy,
	ensureWildcards,
	isDue,
	listDnsCerts,
	startWildcardJob,
	wantedWildcards,
	wildcardCertFiles
} from './wildcard.js';

const ZONE = { id: 'zone-example-test', name: 'example.test' };
const NAME = '*.example.test';

beforeAll(() => (process.env.ATC_E2E_FAKE_STATS = '1'));
afterAll(() => delete process.env.ATC_E2E_FAKE_STATS);
beforeEach(async () => {
	state.db = createDb(':memory:');
	runMigrations(state.db);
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

describe('wildcard certificates', () => {
	it('wants the wildcard names of enabled HTTPS sites only', () => {
		createSite(
			siteInput.parse({ name: 'Plain', domains: '*.plain.test', kind: 'static', tls: 'none' }),
			state.db!
		);
		expect(wantedWildcards()).toEqual([NAME]);
	});

	it('gets one through the DNS provider: the TXT record comes and goes, the key is stored encrypted', async () => {
		await saveToken('t');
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
		await saveToken('t');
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
		await saveToken('t');
		const [started] = ensureWildcards(() => Promise.resolve());
		expect(started).toBe(NAME);
		await finish(runningJob(`dns.cert:${NAME}`)!.id);
		expect(listDnsCerts()).toHaveLength(1);
		deleteSite('wild', state.db!);
		ensureWildcards(() => Promise.resolve());
		expect(listDnsCerts()).toEqual([]);
	});
});
