import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { createSite, siteInput, SiteError } from './sites.js';
import {
	forgetWrittenAddress,
	nextOrigin,
	panelDomainInput,
	setPanelDomain
} from './panel-domain.js';
import { panelRouting, panelTwin } from './panel-routing.js';
import type { AgentLike } from './deploy.js';

vi.mock('./config.js', async (importActual) => {
	const actual = await importActual<typeof import('./config.js')>();
	return { config: { ...actual.config, ORIGIN: 'http://10.0.0.5', PORT: 3900 } };
});

beforeEach(forgetWrittenAddress);

const ON = { tls: true, https: true, canonical: 'none' } as const;
const OFF = { tls: false, https: true, canonical: 'none' } as const;

function fresh() {
	const db = createDb(':memory:');
	runMigrations(db);
	const calls: { op: string; params: unknown }[] = [];
	const agent: AgentLike = {
		call: ((op: string, params: unknown) => {
			calls.push({ op, params });
			return Promise.resolve(op === 'panel.config.set' ? { ok: true, origin: 'x' } : { ok: true });
		}) as AgentLike['call']
	};
	const apply = vi.fn(() => Promise.resolve([] as string[]));
	return { db, agent, calls, apply };
}

describe('panel domain change', () => {
	it('validates the input and computes the next origin', () => {
		expect(() =>
			panelDomainInput.parse({ domain: 'not a domain', tls: true, https: true, canonical: 'none' })
		).toThrow();
		expect(nextOrigin({ domain: 'panel.example.com', tls: true }, '10.0.0.5')).toBe(
			'https://panel.example.com'
		);
		expect(nextOrigin({ domain: '', tls: true }, '10.0.0.5')).toBe('http://10.0.0.5');
	});

	it('loads Caddy with the new panel host, rewrites the env and schedules the restart', async () => {
		const { db, agent, calls, apply } = fresh();
		const out = await setPanelDomain({ domain: 'panel.example.com', ...ON }, { db, agent, apply });
		expect(out).toEqual({ origin: 'https://panel.example.com', changed: true, saved: true });
		expect(apply).toHaveBeenCalledWith(db, {
			domain: 'panel.example.com',
			port: 3900,
			tls: true,
			twin: null,
			https: true
		});
		expect(calls.map((c) => c.op)).toEqual(['panel.config.set', 'panel.restart']);
		expect(calls[0].params).toEqual({
			domain: 'panel.example.com',
			tls: true,
			fallbackHost: '10.0.0.5'
		});
	});

	// review: Caddy moved to the new address first; a failed write of the configuration or a failed
	// restart left Caddy on the new address and the panel on the old one
	it('takes Caddy and the configuration back when a later step fails', async () => {
		for (const failing of ['panel.config.set', 'panel.restart']) {
			const { db, calls, apply } = fresh();
			let failed = false;
			const agent: AgentLike = {
				call: ((op: string, params: unknown) => {
					calls.push({ op, params });
					if (op === failing && !failed) {
						failed = true;
						return Promise.reject(new Error('refused'));
					}
					return Promise.resolve({ ok: true, origin: 'x' });
				}) as AgentLike['call']
			};
			await expect(
				setPanelDomain({ domain: 'panel.example.com', ...ON }, { db, agent, apply })
			).rejects.toThrow('refused');
			// Caddy is loaded again with the address the panel still has
			expect(
				(apply.mock.calls.at(-1) as unknown as [unknown, { domain: string | null }])[1].domain
			).toBeNull();
			// review: also when the write itself failed: the agent may have written it and lost only
			// its answer
			expect(calls.at(-1)).toEqual({
				op: 'panel.config.set',
				params: { domain: null, tls: false, fallbackHost: '10.0.0.5' }
			});
		}
	});

	// review: an error while taking the change back was swallowed: the admin was told only of the
	// first failure while Caddy stayed on the new address
	it('says what could not be taken back', async () => {
		const { db, calls } = fresh();
		const agent: AgentLike = {
			call: ((op: string, params: unknown) => {
				calls.push({ op, params });
				return op === 'panel.restart'
					? Promise.reject(new Error('restart refused'))
					: Promise.resolve({ ok: true, origin: 'x' });
			}) as AgentLike['call']
		};
		let first = true;
		const apply = vi.fn(() => {
			if (first) return ((first = false), Promise.resolve([] as string[]));
			return Promise.reject(new Error('caddy away'));
		});
		await expect(
			setPanelDomain({ domain: 'panel.example.com', ...ON }, { db, agent, apply })
		).rejects.toThrow(/restart refused.*caddy away/);
	});

	// review: two changes at once both started from the address the running panel has
	it('changes one at a time, each from where the one before left it', async () => {
		const { db, agent, calls, apply } = fresh();
		await Promise.all([
			setPanelDomain({ domain: 'one.example.com', ...ON }, { db, agent, apply }),
			setPanelDomain({ domain: 'two.example.com', ...ON }, { db, agent, apply })
		]);
		expect(calls.filter((c) => c.op === 'panel.config.set').map((c) => c.params)).toMatchObject([
			{ domain: 'one.example.com' },
			{ domain: 'two.example.com' }
		]);
		// the second one did not count the first one's address as taken by itself, nor as unchanged
		expect(calls.filter((c) => c.op === 'panel.restart')).toHaveLength(2);
		// the same address again, once the first is written: nothing to do
		const again = await setPanelDomain({ domain: 'two.example.com', ...ON }, { db, agent, apply });
		expect(again.changed).toBe(false);
	});

	it('does nothing when the values already match and refuses a site domain', async () => {
		const { db, agent, calls, apply } = fresh();
		expect(await setPanelDomain({ domain: '', ...OFF }, { db, agent, apply })).toEqual({
			origin: 'http://10.0.0.5',
			changed: false,
			saved: false
		});
		expect(calls).toEqual([]);
		createSite(siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }), db);
		await expect(
			setPanelDomain({ domain: 'blog.test', ...OFF }, { db, agent, apply })
		).rejects.toBeInstanceOf(SiteError);
		expect(apply).not.toHaveBeenCalled();
	});

	it('changes only the redirects without a restart, and keeps the twin off a site', async () => {
		const { db, agent, calls, apply } = fresh();
		// the panel answers at its IP: a redirect alone keeps the address and restarts nothing
		const out = await setPanelDomain({ domain: '', ...OFF, https: false }, { db, agent, apply });
		expect(out).toEqual({ origin: 'http://10.0.0.5', changed: false, saved: true });
		expect(calls).toEqual([]);
		expect(panelRouting(db)).toEqual({ https: false, canonical: 'none' });
		// root → www: the panel moves to the www name, the bare one is sent on to it
		await setPanelDomain({ domain: 'example.com', ...ON, canonical: 'www' }, { db, agent, apply });
		expect(apply).toHaveBeenLastCalledWith(db, {
			domain: 'www.example.com',
			port: 3900,
			tls: true,
			twin: 'example.com',
			https: true
		});
		createSite(siteInput.parse({ name: 'Shop', domains: 'www.shop.test', kind: 'static' }), db);
		await expect(
			setPanelDomain({ domain: 'shop.test', ...ON, canonical: 'apex' }, { db, agent, apply })
		).rejects.toBeInstanceOf(SiteError);
	});

	it('names the twin of the panel address by the choice', () => {
		expect(panelTwin('example.com', 'apex')).toBe('www.example.com');
		expect(panelTwin('www.example.com', 'www')).toBe('example.com');
		expect(panelTwin('example.com', 'www')).toBeNull();
		expect(panelTwin('example.com', 'none')).toBeNull();
		expect(panelTwin(null, 'apex')).toBeNull();
	});
});
