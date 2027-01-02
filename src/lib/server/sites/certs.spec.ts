import { dnsAccount } from '#lib/server/db/schema.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	applied: 0,
	refuse: false,
	later: 0
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/caddy/load.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/caddy/load.js')>()),
	applyCaddy: () => {
		state.applied++;
		return state.refuse ? Promise.reject(new Error('caddy is away')) : Promise.resolve();
	},
	caddyLater: () => void state.later++
}));

import { AgentError } from '#lib/shared/agent/protocol.js';
import { askCert, firstCerts, panelGets, tlsDomains } from './certs.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { setSetting } from '#lib/server/settings.js';
import { gate } from '#lib/server/platform/turns-testing.js';
import { getJob, resetJobs, settled } from '#lib/server/platform/jobs.js';
import { createSite, getSite, siteInput } from '#lib/server/sites/sites.js';
import { servedNames } from '#lib/server/sites/names.js';
import { testDb } from '#lib/server/db/db-testing.js';

beforeEach(() => {
	state.db = testDb();
	state.applied = 0;
	resetJobs();
});
const site = (name: string, domains: string) =>
	createSite(siteInput.parse({ name, domains, kind: 'static' }), state.db!);
const none = () => Promise.resolve([]);

describe('the certificates of a site whose HTTPS was switched on', () => {
	it('asks the agent for one certificate at a time, and says when one waits', async () => {
		const order: string[] = [];
		const lines: string[] = [];
		let release = (): void => undefined;
		const slow = (domain: string) =>
			new Promise<{ notAfter: string }>((done) => {
				order.push(`start ${domain}`);
				release = () => {
					order.push(`end ${domain}`);
					done({ notAfter: '2027-03-01T00:00:00Z' });
				};
			});
		const first = askCert('a.test', (l) => lines.push(l), slow);
		const second = askCert('b.test', (l) => lines.push(l), slow);
		await new Promise((r) => setTimeout(r, 5));
		expect(order).toEqual(['start a.test']);
		expect(lines).toEqual(['b.test: waiting for another certificate to be finished']);
		release();
		await first;
		await new Promise((r) => setTimeout(r, 5));
		release();
		await second;
		expect(order).toEqual(['start a.test', 'end a.test', 'start b.test', 'end b.test']);
	});

	it('switches HTTPS off again when the issuer refuses, never because the agent was busy', async () => {
		const refused = site('Refused', 'refused.test');
		const job = firstCerts(refused, {
			certs: none,
			ask: () => Promise.reject(new AgentError('exec_failed', 'no new certificate: rateLimited'))
		});
		await settled(job.id, 5000);
		expect(getJob(job.id)!.status).toBe('failed');
		expect(getSite(refused.id, state.db!)!.tls).toBe('none');
		expect(state.applied).toBe(1);

		// regression: a load that failed here hid why the certificate was refused, and
		// Caddy went on asking for one
		state.refuse = true;
		const unloaded = firstCerts(site('Unloaded', 'unloaded.test'), {
			certs: none,
			ask: () => Promise.reject(new AgentError('exec_failed', 'no new certificate: rateLimited'))
		});
		await settled(unloaded.id, 5000);
		expect(getJob(unloaded.id)!.error).toContain('rateLimited');
		expect(state.later).toBe(1);
		Object.assign(state, { refuse: false, applied: 1 });

		const busy = site('Busy', 'busy.test');
		const other = firstCerts(busy, {
			certs: none,
			ask: () => Promise.reject(new AgentError('conflict', 'another certificate is being replaced'))
		});
		await settled(other.id, 5000);
		expect(getJob(other.id)!.status).toBe('failed');
		expect(getSite(busy.id, state.db!)!.tls).toBe('auto');
		expect(state.applied).toBe(1);
	});

	it('leaves to the panel the names the panel gets itself, and asks Caddy for none of them', async () => {
		state
			.db!.insert(dnsAccount)
			.values({
				id: 'cf',
				name: 'Cloudflare',
				kind: 'cloudflare',
				tokenEnc: encryptSecret('t'),
				zones: '["wild.test"]',
				checkedAt: '',
				createdAt: ''
			})
			.run();
		const wild = site('Wild', '*.wild.test, wild.test');
		expect(panelGets('*.wild.test')).toBe(true);
		expect(panelGets('wild.test')).toBe(false);
		const asked: string[] = [];
		const job = firstCerts(wild, {
			certs: none,
			ask: (domain) => {
				asked.push(domain);
				return Promise.resolve({ notAfter: '2027-03-01T00:00:00Z' });
			}
		});
		await settled(job.id, 5000);
		expect(getJob(job.id)!.status).toBe('ok');
		expect(asked).toEqual(['wild.test']);
		expect(getSite(wild.id, state.db!)!.tls).toBe('auto');
	});

	// regression: without a DNS provider nobody can get it, and the job ended as if somebody had
	it('fails for a wildcard name when no DNS provider is there', async () => {
		const wild = site('Wild', '*.wild.test');
		const job = firstCerts(wild, { certs: none });
		await settled(job.id, 5000);
		expect(getJob(job.id)).toMatchObject({
			status: 'failed',
			error: expect.stringContaining('no DNS provider') as unknown
		});
		expect(getSite(wild.id, state.db!)!.tls).toBe('none');
	});

	// regression: off and on again within the wait was refused, and Caddy went on with HTTPS
	it('goes on with the look that is under way when HTTPS is switched on again', async () => {
		const door = gate();
		const row = site('Shop', 'shop.test');
		const first = firstCerts(row, {
			certs: none,
			ask: () => door.shut.then(() => ({ notAfter: '2027-03-01T00:00:00Z' }))
		});
		expect(firstCerts(row).id).toBe(first.id);
		door.open();
		await settled(first.id, 5000);
		expect(getJob(first.id)!.status).toBe('ok');
	});

	// regression: they stood as unused, and "delete unused" took them while they were served
	it('counts the names of the mail server among those in use', () => {
		site('Shop', 'shop.test');
		setSetting('mail', { hostname: 'mail.x.test', enabled: true, cert: null }, state.db!);
		const panel = { domain: 'panel.test', port: 3900, tls: true };
		const names = tlsDomains(state.db!, panel);
		expect(names).toContainEqual({ domain: 'mail.x.test', owner: 'mail', site: null });
		expect(names.map((d) => d.domain).sort()).toEqual(servedNames(state.db!, panel).sort());
	});
});
