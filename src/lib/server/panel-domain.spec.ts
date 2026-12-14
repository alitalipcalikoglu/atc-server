import { describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { createSite, siteInput, SiteError } from './sites.js';
import { nextOrigin, panelDomainInput, setPanelDomain } from './panel-domain.js';
import type { AgentLike } from './deploy.js';

vi.mock('./config.js', async (importActual) => {
	const actual = await importActual<typeof import('./config.js')>();
	return { config: { ...actual.config, ORIGIN: 'http://10.0.0.5', PORT: 3900 } };
});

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
		expect(() => panelDomainInput.parse({ domain: 'not a domain', tls: true })).toThrow();
		expect(nextOrigin({ domain: 'panel.example.com', tls: true }, '10.0.0.5')).toBe(
			'https://panel.example.com'
		);
		expect(nextOrigin({ domain: '', tls: true }, '10.0.0.5')).toBe('http://10.0.0.5');
	});

	it('loads Caddy with the new panel host, rewrites the env and schedules the restart', async () => {
		const { db, agent, calls, apply } = fresh();
		const out = await setPanelDomain(
			{ domain: 'panel.example.com', tls: true },
			{ db, agent, apply }
		);
		expect(out).toEqual({ origin: 'https://panel.example.com', changed: true });
		expect(apply).toHaveBeenCalledWith(db, { domain: 'panel.example.com', port: 3900, tls: true });
		expect(calls.map((c) => c.op)).toEqual(['panel.config.set', 'panel.restart']);
		expect(calls[0].params).toEqual({
			domain: 'panel.example.com',
			tls: true,
			fallbackHost: '10.0.0.5'
		});
	});

	it('does nothing when the values already match and refuses a site domain', async () => {
		const { db, agent, calls, apply } = fresh();
		expect(await setPanelDomain({ domain: '', tls: false }, { db, agent, apply })).toEqual({
			origin: 'http://10.0.0.5',
			changed: false
		});
		expect(calls).toEqual([]);
		createSite(siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }), db);
		await expect(
			setPanelDomain({ domain: 'blog.test', tls: false }, { db, agent, apply })
		).rejects.toBeInstanceOf(SiteError);
		expect(apply).not.toHaveBeenCalled();
	});
});
