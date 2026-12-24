import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from './db/index.js';

const state = vi.hoisted(() => ({ db: null as ReturnType<typeof createDb> | null, applied: 0 }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('./db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/sites.js', async (importActual) => ({
	...(await importActual<typeof import('./sites.js')>()),
	applyCaddy: () => Promise.resolve(void state.applied++)
}));

import { AgentError } from '#lib/shared/agent/protocol.js';
import { askCert, firstCerts, panelGets } from './certs.js';
import { getJob, resetJobs, settled } from './jobs.js';
import { createSite, getSite, siteInput } from './sites.js';

beforeEach(() => {
	state.db = createDb(':memory:');
	runMigrations(state.db);
	state.applied = 0;
	resetJobs();
});
const site = (name: string, domains: string) =>
	createSite(siteInput.parse({ name, domains, kind: 'static' }), state.db!);
const none = () => Promise.resolve([]);

// audit 2026-12-23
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
});
