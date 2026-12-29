import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	calls: [] as { url: string; method: string; auth: string; body?: string }[],
	answers: [] as { status: number; body: unknown }[]
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('../config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 5).toString('base64')
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('../db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/platform/safe-fetch.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/platform/safe-fetch.js')>()),
	safeFetch: (
		url: string,
		init: { method?: string; headers?: Record<string, string>; body?: string }
	) => {
		state.calls.push({
			url,
			method: init.method ?? 'GET',
			auth: init.headers?.authorization ?? '',
			body: init.body
		});
		const a = state.answers.shift() ?? { status: 500, body: { success: false } };
		return Promise.resolve({
			status: a.status,
			headers: new Headers(),
			text: JSON.stringify(a.body)
		});
	}
}));

import { getSetting } from '../settings.js';
import { again } from './ask.js';
import { cloudflare } from './cloudflare.js';
import { auditLog, site } from '../db/schema.js';
import { getSite } from '#lib/server/sites/sites.js';
import { purgeAfterDeploy, purgeSite } from './purge.js';
import { DnsError, dnsSettings, recheck, removeToken, saveToken, zoneOf } from './provider.js';
import { testDb } from '#lib/server/db/db-testing.js';

const ok = (result: unknown, info?: unknown) => ({
	status: 200,
	body: { success: true, result, ...(info ? { result_info: info } : {}) }
});

beforeEach(() => {
	state.db = testDb();
	state.calls.length = 0;
	state.answers.length = 0;
	again.waitMs = 0;
});

describe('clearing the cache of a site', () => {
	const add = (id: string, domains: string[], extra: object = {}) =>
		state
			.db!.insert(site)
			.values({
				id,
				name: id,
				domains: JSON.stringify(domains),
				kind: 'static',
				createdAt: 'now',
				updatedAt: 'now',
				...extra
			} as typeof site.$inferInsert)
			.run();
	const purges = () =>
		state.calls.filter((c) => c.url.endsWith('/purge_cache')).map((c) => [c.url, c.body]);
	const zones = () => ok([{ id: 'z1', name: 'example.com' }], { page: 1, total_pages: 1 });
	const connect = async () => {
		state.answers.push(zones(), ok([]));
		await saveToken('cloudflare', 't');
		state.calls.length = 0;
	};

	it('clears only the names of the site, each in its zone, and leaves wildcards out', async () => {
		await connect();
		add('shop', ['shop.example.com', '*.example.com', 'shop.other.org']);
		state.answers.push(zones(), ok({ id: 'x' }));
		expect(await purgeSite(getSite('shop', state.db!)!)).toEqual(['shop.example.com']);
		expect(purges()).toEqual([
			[
				'https://api.cloudflare.com/client/v4/zones/z1/purge_cache',
				JSON.stringify({ hosts: ['shop.example.com'] })
			]
		]);
	});

	it('names the permission that is missing, and says when no name can be cleared', async () => {
		await connect();
		add('shop', ['shop.example.com']);
		add('wild', ['*.example.com']);
		state.answers.push(zones(), {
			status: 403,
			body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }] }
		});
		await expect(purgeSite(getSite('shop', state.db!)!)).rejects.toThrow(/Cache Purge/);
		state.answers.push(zones());
		await expect(purgeSite(getSite('wild', state.db!)!)).rejects.toThrow(DnsError);
	});

	it('after a deploy clears the sites that ask for it, and a refusal harms nothing', async () => {
		await connect();
		const rules = JSON.stringify({ purge: true });
		add('asks', ['a.example.com'], { rules });
		add('quiet', ['b.example.com']);
		await purgeAfterDeploy('site', 'quiet');
		expect(state.calls).toEqual([]);
		state.answers.push(zones(), ok({ id: 'x' }));
		await purgeAfterDeploy('site', 'asks');
		expect(purges()).toHaveLength(1);
		// no answer prepared: the provider answers 500
		await purgeAfterDeploy('site', 'asks');
		const seen = state.db!.select().from(auditLog).all();
		expect(seen.map((r) => r.action)).toEqual(['sites.cache.purge', 'sites.cache.purge.failed']);
	});
});

describe('cloudflare', () => {
	it('lists every zone page with the token and opens records unproxied', async () => {
		state.answers.push(
			ok([{ id: 'z1', name: 'Example.com' }], { page: 1, total_pages: 2 }),
			ok([{ id: 'z2', name: 'shop.io' }], { page: 2, total_pages: 2 }),
			ok({ id: 'r1', type: 'A', name: 'a.example.com', content: '203.0.113.7', proxied: false })
		);
		const cf = cloudflare('tok-123');
		expect(await cf.zones()).toEqual([
			{ id: 'z1', name: 'example.com' },
			{ id: 'z2', name: 'shop.io' }
		]);
		const rec = await cf.create(
			{ id: 'z1', name: 'example.com' },
			{ type: 'A', name: 'a.example.com', content: '203.0.113.7' }
		);
		expect(rec).toMatchObject({ id: 'r1', proxied: false });
		expect(state.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			'GET https://api.cloudflare.com/client/v4/zones?per_page=50&page=1',
			'GET https://api.cloudflare.com/client/v4/zones?per_page=50&page=2',
			'POST https://api.cloudflare.com/client/v4/zones/z1/dns_records'
		]);
		expect(state.calls.every((c) => c.auth === 'Bearer tok-123')).toBe(true);
		expect(JSON.parse(state.calls[2].body!)).toEqual({
			type: 'A',
			name: 'a.example.com',
			content: '203.0.113.7',
			ttl: 1,
			proxied: false
		});
	});

	// regression: a page of records was all of them, and one 429 ended a change half way
	it('reads every page of the records of a name, and asks again when told to wait', async () => {
		const r = (id: string) => ({ id, type: 'TXT', name: 'example.com', content: id });
		const zone = { id: 'z1', name: 'example.com' };
		const slow = {
			status: 429,
			body: { success: false, errors: [{ code: 971, message: 'slow' }] }
		};
		state.answers.push(
			ok([r('a')], { page: 1, total_pages: 2 }),
			slow,
			ok([r('b')], { page: 2, total_pages: 2 })
		);
		const got = await cloudflare('t').records(zone, 'example.com');
		expect(got.map((x) => x.id)).toEqual(['a', 'b']);
		expect(state.calls).toHaveLength(3);
		// a record may have been made before the server fell over: not made twice
		state.answers.push({ status: 502, body: '<html>' });
		const made = cloudflare('t').create(zone, { type: 'TXT', name: 'example.com', content: 'x' });
		await expect(made).rejects.toThrow('502');
		expect(state.calls).toHaveLength(4);
	});

	it('sends and reads the priority of an MX record', async () => {
		const mx = {
			type: 'MX',
			name: 'example.com',
			content: 'mail.example.com',
			priority: 10
		} as const;
		state.answers.push(ok({ id: 'r1', ...mx }));
		const rec = await cloudflare('t').create({ id: 'z1', name: 'example.com' }, mx);
		expect(rec.priority).toBe(10);
		expect(JSON.parse(state.calls[0].body!)).toMatchObject(mx);
	});

	it('reports a refused token as the user problem and other failures as errors', async () => {
		state.answers.push({
			status: 401,
			body: { success: false, errors: [{ code: 1000, message: 'Invalid API Token' }] }
		});
		await expect(cloudflare('x').zones()).rejects.toThrow(DnsError);
		state.answers.push(...Array.from({ length: 4 }, () => ({ status: 502, body: '<html>' })));
		await expect(cloudflare('x').zones()).rejects.toThrow('Cloudflare answered 502');
	});
});

describe('provider settings', () => {
	it('stores a working token encrypted with its zones, never one that sees nothing', async () => {
		state.answers.push(ok([]));
		await expect(saveToken('cloudflare', 'empty')).rejects.toThrow(DnsError);
		expect(dnsSettings()).toBeNull();

		state.answers.push(ok([{ id: 'z1', name: 'example.com' }]), ok([]));
		expect(await saveToken('cloudflare', 'secret-token')).toMatchObject({ zones: ['example.com'] });
		const stored = getSetting('dns_provider')!;
		expect(JSON.stringify(stored)).not.toContain('secret-token');
		expect(dnsSettings()).toEqual({
			kind: 'cloudflare',
			zones: ['example.com'],
			checkedAt: stored.checkedAt
		});
		removeToken();
		expect(dnsSettings()).toBeNull();
	});

	// a token removed while the zones were being listed again came back when the listing ended
	it('does not bring back a token removed while its zones were listed again', async () => {
		state.answers.push(ok([{ id: 'z1', name: 'example.com' }]), ok([]));
		await saveToken('cloudflare', 'secret-token');
		state.answers.push(ok([{ id: 'z1', name: 'example.com' }]), ok([]));
		const listing = recheck();
		removeToken();
		expect(await listing).toBeNull();
		expect(dnsSettings()).toBeNull();
	});

	// regression: a token with Zone › Read only was stored (zones listed fine) and the wildcard
	// certificate failed later with Cloudflare's bare "Authentication error"
	it('refuses a token that lists zones but cannot read their records, keeps only usable zones', async () => {
		const denied = {
			status: 403,
			body: { success: false, errors: [{ code: 10000, message: 'Authentication error' }] }
		};
		state.answers.push(ok([{ id: 'z1', name: 'example.com' }]), denied);
		await expect(saveToken('cloudflare', 'zone-read-only')).rejects.toThrow(
			'The token lists the zones but cannot read their DNS records (Authentication error): give it Zone › DNS › Edit on the zones.'
		);
		expect(dnsSettings()).toBeNull();

		state.answers.push(
			ok([
				{ id: 'z1', name: 'example.com' },
				{ id: 'z2', name: 'shop.io' }
			]),
			denied,
			ok([])
		);
		expect(await saveToken('cloudflare', 'one-zone')).toMatchObject({ zones: ['shop.io'] });
		expect(state.calls.at(-1)!.url).toBe(
			'https://api.cloudflare.com/client/v4/zones/z2/dns_records?name=shop.io&per_page=100&page=1'
		);
	});

	it('finds the zone of a name: the longest one it ends with', () => {
		const zones = [{ name: 'example.com' }, { name: 'eu.example.com' }, { name: 'ample.com' }];
		expect(zoneOf('example.com', zones)?.name).toBe('example.com');
		expect(zoneOf('www.example.com', zones)?.name).toBe('example.com');
		expect(zoneOf('*.eu.example.com', zones)?.name).toBe('eu.example.com');
		expect(zoneOf('notexample.com', zones)).toBeNull();
		expect(zoneOf('example.org', zones)).toBeNull();
	});
});
