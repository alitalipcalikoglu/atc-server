import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/index.js';
import { session, user } from '#lib/server/db/schema.js';
import { createSession } from '#lib/server/auth/sessions.js';
import { createSite, siteInput, SiteError } from '#lib/server/sites/sites.js';
import {
	addressOf,
	currentPanelDomain,
	forgetWrittenAddress,
	hostOf,
	nextOrigin,
	panelDomainInput,
	setPanelDomain
} from './panel-domain.js';
import { panelRouting, panelTwin } from './panel-routing.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { testDb } from '#lib/server/db/db-testing.js';

const env = vi.hoisted(() => ({ origin: 'http://10.0.0.5' }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/config.js')>();
	return {
		config: {
			...actual.config,
			PORT: 3900,
			get ORIGIN() {
				return env.origin;
			}
		}
	};
});

beforeEach(() => {
	forgetWrittenAddress();
	env.origin = 'http://10.0.0.5';
});

const ON = { tls: true, https: true, canonical: 'none' } as const;
const OFF = { tls: false, https: true, canonical: 'none' } as const;

function fresh() {
	const db = testDb();
	const calls: { op: string; params: unknown }[] = [];
	const agent: AgentLike = {
		call: ((op: string, params: unknown) => {
			calls.push({ op, params });
			if (op === 'system.settings')
				return Promise.resolve({
					network: [{ name: 'eth0', state: 'up', mac: null, ipv4: ['192.168.4.9/24'], ipv6: [] }]
				});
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
		expect(nextOrigin({ domain: '', tls: false }, '10.0.0.5')).toBe('http://10.0.0.5');
		// regression: without a domain the panel could only be plain http
		expect(nextOrigin({ domain: '', tls: true }, '10.0.0.5')).toBe('https://10.0.0.5');
		expect(nextOrigin({ domain: '', tls: true }, hostOf('2001:db8::7'))).toBe(
			'https://[2001:db8::7]'
		);
	});

	it('reads an address out of what a request was sent to, never a name', () => {
		expect(addressOf('203.0.113.7')).toBe('203.0.113.7');
		expect(addressOf('203.0.113.7:8080')).toBe('203.0.113.7');
		expect(addressOf('[2001:DB8::7]:443')).toBe('2001:db8::7');
		expect(addressOf('[2001:db8::7]')).toBe('2001:db8::7');
		for (const none of [
			'panel.example.com',
			'localhost:3900',
			'127.0.0.1:3900',
			'[::1]',
			'0.0.0.0',
			'999.1.1.1',
			'1.2.3',
			'203.0.113.7:x',
			'203.0.113.7 evil',
			'',
			null,
			undefined
		])
			expect(addressOf(none), String(none)).toBeNull();
		expect(hostOf('203.0.113.7')).toBe('203.0.113.7');
		expect(hostOf('2001:db8::7')).toBe('[2001:db8::7]');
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
			https: true,
			address: null
		});
		expect(calls.map((c) => c.op)).toEqual(['panel.config.set', 'panel.restart']);
		expect(calls[0].params).toEqual({
			domain: 'panel.example.com',
			tls: true,
			fallbackHost: '10.0.0.5'
		});
	});

	// regression: Caddy moved to the new address first; a failed write of the configuration or a failed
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
			// regression: also when the write itself failed: the agent may have written it and lost only
			// its answer
			expect(calls.at(-1)).toEqual({
				op: 'panel.config.set',
				params: { domain: null, tls: false, fallbackHost: '10.0.0.5' }
			});
		}
	});

	// regression: an error while taking the change back was swallowed: the admin was told only of the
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

	// regression: two changes at once both started from the address the running panel has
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
			https: true,
			address: null
		});
		createSite(siteInput.parse({ name: 'Shop', domains: 'www.shop.test', kind: 'static' }), db);
		await expect(
			setPanelDomain({ domain: 'shop.test', ...ON, canonical: 'apex' }, { db, agent, apply })
		).rejects.toBeInstanceOf(SiteError);
	});

	// regression: a panel without a domain had plain http and nothing else, where its session
	// cookie reaches every port of the address
	describe('HTTPS without a domain', () => {
		/** What Caddy was loaded with (the database beside it is too large to compare). */
		const sentTo = (call: unknown): unknown => (call as [unknown, unknown])[1];
		function signedIn(db: ReturnType<typeof createDb>) {
			const at = '2026-01-01T00:00:00.000Z';
			const { id } = db
				.insert(user)
				.values({ username: 'admin', passwordHash: 'x', createdAt: at, updatedAt: at })
				.returning({ id: user.id })
				.get();
			createSession(id, { ip: '198.51.100.4' }, db);
			return () => db.select().from(session).all().length;
		}

		it('moves the panel to HTTPS at the address it is opened at and ends what plain http opened', async () => {
			const { db, agent, calls, apply } = fresh();
			const sessions = signedIn(db);
			expect(sessions()).toBe(1);
			const out = await setPanelDomain({ domain: '', ...ON }, { db, agent, apply });
			expect(out).toEqual({ origin: 'https://10.0.0.5', changed: true, saved: true });
			expect(apply).toHaveBeenCalledWith(db, {
				domain: null,
				port: 3900,
				tls: true,
				twin: null,
				https: true,
				address: '10.0.0.5'
			});
			expect(calls).toEqual([
				{ op: 'panel.config.set', params: { domain: null, tls: true, fallbackHost: '10.0.0.5' } },
				{ op: 'panel.restart', params: { delayMs: 1500 } }
			]);
			// what crossed the network in the clear does not go on over HTTPS
			expect(sessions()).toBe(0);
		});

		it('keeps the sessions when nothing moved to HTTPS, and when the move failed', async () => {
			const { db, agent, apply } = fresh();
			const sessions = signedIn(db);
			await setPanelDomain({ domain: 'panel.example.com', ...OFF }, { db, agent, apply });
			expect(sessions()).toBe(1);
			forgetWrittenAddress();
			const refusing: AgentLike = {
				call: ((op: string) =>
					op === 'panel.restart'
						? Promise.reject(new Error('refused'))
						: Promise.resolve({ ok: true, origin: 'x' })) as AgentLike['call']
			};
			await expect(
				setPanelDomain({ domain: '', ...ON }, { db, agent: refusing, apply })
			).rejects.toThrow('refused');
			expect(sessions()).toBe(1);
		});

		// behind a cloud NAT no network card has the address the browser uses: the certificate is
		// made for the one the request was sent to
		it('takes the address the request was sent to', async () => {
			const { db, agent, calls, apply } = fresh();
			const out = await setPanelDomain(
				{ domain: '', ...ON },
				{ db, agent, apply, host: '203.0.113.7' }
			);
			expect(out.origin).toBe('https://203.0.113.7');
			expect(sentTo(apply.mock.calls[0])).toMatchObject({ tls: true, address: '203.0.113.7' });
			expect(calls[0].params).toEqual({ domain: null, tls: true, fallbackHost: '203.0.113.7' });
			// a name, or the machine's own address through a tunnel, says nothing: the one it has
			for (const host of ['panel.example.com', '127.0.0.1:8080', 'localhost']) {
				forgetWrittenAddress();
				const kept = await setPanelDomain({ domain: '', ...ON }, { db, agent, apply, host });
				expect(kept.origin, host).toBe('https://10.0.0.5');
			}
			// IPv6 goes into the address in brackets, into the certificate without
			forgetWrittenAddress();
			const six = await setPanelDomain(
				{ domain: '', ...ON },
				{ db, agent, apply, host: '[2001:db8::7]' }
			);
			expect(six.origin).toBe('https://[2001:db8::7]');
			expect(sentTo(apply.mock.calls.at(-1))).toMatchObject({ address: '2001:db8::7' });
			expect(calls.filter((c) => c.op === 'panel.config.set').at(-1)?.params).toMatchObject({
				fallbackHost: '[2001:db8::7]'
			});
		});

		// the server's address changed, or it has several: the certificate names one of them
		it('moves to the address it is opened at when the certificate names another', async () => {
			env.origin = 'https://10.0.0.5';
			const { db, agent, calls, apply } = fresh();
			const same = { db, agent, apply, host: '10.0.0.5' };
			expect((await setPanelDomain({ domain: '', ...ON }, same)).changed).toBe(false);
			expect(currentPanelDomain(db, '203.0.113.7')).toMatchObject({
				domain: '',
				tls: true,
				address: '10.0.0.5',
				here: '203.0.113.7'
			});
			const out = await setPanelDomain(
				{ domain: '', ...ON },
				{ db, agent, apply, host: '203.0.113.7' }
			);
			expect(out).toEqual({ origin: 'https://203.0.113.7', changed: true, saved: true });
			expect(calls.map((c) => c.op)).toEqual(['panel.config.set', 'panel.restart']);
			// over plain http an address is no certificate's: nothing moves for it
			env.origin = 'http://10.0.0.5';
			forgetWrittenAddress();
			const plain = await setPanelDomain(
				{ domain: '', ...OFF },
				{ db, agent, apply, host: '203.0.113.7' }
			);
			expect(plain.changed).toBe(false);
			expect(currentPanelDomain(db, '203.0.113.7').address).toBeNull();
		});

		// regression: an emptied domain kept the old name as the address (`http://panel.example.com` with
		// no domain), so a domain once given could never be taken off
		it('goes back to an address of the server when the domain is taken off', async () => {
			env.origin = 'https://panel.example.com';
			const { db, agent, calls, apply } = fresh();
			const out = await setPanelDomain(
				{ domain: '', ...OFF },
				{ db, agent, apply, host: 'panel.example.com' }
			);
			expect(out).toEqual({ origin: 'http://192.168.4.9', changed: true, saved: true });
			expect(calls.map((c) => c.op)).toEqual([
				'system.settings',
				'panel.config.set',
				'panel.restart'
			]);
			expect(calls[1].params).toEqual({ domain: null, tls: false, fallbackHost: '192.168.4.9' });
			// a failed step takes the domain back, not the address
			forgetWrittenAddress();
			const refusing: AgentLike = {
				call: (op: string, params: unknown) => {
					calls.push({ op, params });
					if (op === 'panel.restart') return Promise.reject(new Error('refused'));
					return agent.call(op as never, params as never);
				}
			};
			calls.length = 0;
			await expect(
				setPanelDomain({ domain: '', ...OFF }, { db, agent: refusing, apply })
			).rejects.toThrow('refused');
			expect(calls.at(-1)).toMatchObject({
				op: 'panel.config.set',
				params: { domain: 'panel.example.com', tls: true }
			});
		});
	});

	it('names the twin of the panel address by the choice', () => {
		expect(panelTwin('example.com', 'apex')).toBe('www.example.com');
		expect(panelTwin('www.example.com', 'www')).toBe('example.com');
		expect(panelTwin('example.com', 'www')).toBeNull();
		expect(panelTwin('example.com', 'none')).toBeNull();
		expect(panelTwin(null, 'apex')).toBeNull();
	});
});
