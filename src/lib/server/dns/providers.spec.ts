// The providers besides Cloudflare, each against a stand-in that keeps records the way the real API
// does (their documents, December 2026): the same work gives the same records at both.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DnsProvider } from './types.js';

type Asked = {
	host: string;
	method: string;
	path: string;
	query: URLSearchParams;
	body: unknown;
	auth: string;
};
type Answer = { status: number; body?: unknown };
const state = vi.hoisted(() => ({ answer: null as unknown as (asked: unknown) => unknown }));
vi.mock('#lib/server/platform/safe-fetch.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/platform/safe-fetch.js')>()),
	safeFetch: (
		url: string,
		init: { method?: string; headers?: Record<string, string>; body?: string }
	) => {
		const u = new URL(url);
		const said = state.answer({
			method: init.method ?? 'GET',
			host: u.host,
			path: decodeURIComponent(u.pathname),
			query: u.searchParams,
			body: init.body ? (JSON.parse(init.body) as unknown) : null,
			auth: init.headers?.authorization
		}) as Answer;
		return Promise.resolve({
			status: said.status,
			headers: new Headers(),
			text: said.body === undefined ? '' : JSON.stringify(said.body)
		});
	}
}));

import { again } from './ask.js';
import { digitalocean } from './digitalocean.js';
import { hetzner, settle } from './hetzner.js';
import { plainTxt, quotedTxt } from './txt.js';
import { DnsError } from './types.js';

/** What went over the wire last, and refusals that come before the next answer. */
let wire: Asked[] = [];
let first: Answer[] = [];

function digitaloceanServer() {
	const records: { id: number; type: string; name: string; data: string; priority: unknown }[] = [];
	let id = 100;
	return (a: Asked): Answer => {
		if (a.path === '/v2/domains') {
			const page = Number(a.query.get('page'));
			return {
				status: 200,
				body: {
					domains: [{ name: page === 1 ? 'Example.com' : 'shop.io' }],
					links: page === 1 ? { pages: { next: 'https://api.digitalocean.com/v2/x' } } : {}
				}
			};
		}
		const [, zone, given] = /^\/v2\/domains\/([^/]+)\/records(?:\/(\d+))?$/.exec(a.path)!;
		const at = records.findIndex((r) => r.id === Number(given));
		if (a.method === 'GET') {
			const full = (n: string) => (n === '@' ? zone : `${n}.${zone}`);
			const domain_records = records.filter((r) => full(r.name) === a.query.get('name'));
			return { status: 200, body: { domain_records, links: {} } };
		}
		if (a.method === 'DELETE') {
			if (at < 0) return { status: 404, body: { id: 'not_found', message: 'gone' } };
			records.splice(at, 1);
			return { status: 204 };
		}
		const { type, name, data, priority = null } = a.body as (typeof records)[0];
		// a name is one within the zone; the target of an alias ends with a dot
		if (name.endsWith(zone) || (['CNAME', 'MX'].includes(type) && !data.endsWith('.')))
			return { status: 422, body: { id: 'unprocessable_entity', message: 'Data needs a dot' } };
		const row = { id: at < 0 ? ++id : Number(given), type, name, priority, data: data };
		records.splice(at < 0 ? records.length : at, at < 0 ? 0 : 1, row);
		return {
			status: at < 0 ? 201 : 200,
			body: { domain_record: { ...row, data: data.replace(/\.$/, '') } }
		};
	};
}

function hetznerServer() {
	const sets = new Map<string, { value: string }[]>();
	const done = { action: { id: 7, status: 'success', error: null } };
	return (a: Asked): Answer => {
		if (a.path === '/v1/zones') {
			const page = Number(a.query.get('page'));
			const zones =
				page === 1
					? [
							{ id: 1, name: 'example.com', mode: 'primary' },
							{ id: 3, name: 'copy.net', mode: 'secondary' }
						]
					: [{ id: 2, name: 'shop.io', mode: 'primary' }];
			const pagination = { next_page: page === 1 ? 2 : null };
			return { status: 200, body: { zones, meta: { pagination } } };
		}
		if (a.path === '/v1/actions/7') return { status: 200, body: done };
		const [, name, type, what] =
			/^\/v1\/zones\/1\/rrsets(?:\/([^/]+)\/([^/]+)(?:\/actions\/(\w+))?)?$/.exec(a.path)!;
		if (!name) {
			const rrsets = [...sets]
				.map(([k, records]) => ({ name: k.split('/')[0], type: k.split('/')[1], records }))
				.filter((s) => s.name === a.query.get('name'));
			return { status: 200, body: { rrsets, meta: { pagination: { next_page: null } } } };
		}
		const key = `${name}/${type}`;
		const now = sets.get(key);
		if (!what)
			return now
				? { status: 200, body: { rrset: { name, type, records: now } } }
				: { status: 404, body: { error: { code: 'not_found', message: 'gone' } } };
		const { records } = a.body as { records: { value: string }[] };
		const values = records.map((r) => r.value);
		if (type === 'TXT' && !values.every((v) => /^("(\\.|[^"\\]){0,1020}" ?)+$/.test(v)))
			return { status: 422, body: { error: { code: 'invalid_input', message: 'not quoted' } } };
		const next =
			what === 'set_records'
				? records
				: what === 'add_records'
					? [...(now ?? []), ...records]
					: (now ?? []).filter((r) => !values.includes(r.value));
		if (next.length) sets.set(key, next);
		else sets.delete(key);
		return { status: 201, body: { action: { id: 7, status: 'running', error: null } } };
	};
}

const PROVIDERS: [string, (token: string) => DnsProvider, () => (a: Asked) => Answer, string][] = [
	['DigitalOcean', digitalocean, digitaloceanServer, 'api.digitalocean.com'],
	['Hetzner', hetzner, hetznerServer, 'api.hetzner.cloud']
];

beforeEach(() => {
	again.waitMs = 0;
	settle.waitMs = 0;
	wire = [];
	first = [];
});

describe.each(PROVIDERS)('%s', (_name, provider, server, host) => {
	let dns: DnsProvider;
	beforeEach(() => {
		const answer = server();
		state.answer = (a) => {
			wire.push(a as Asked);
			return first.shift() ?? answer(a as Asked);
		};
		dns = provider('tok-1');
	});
	const zone = async () => (await dns.zones())[0];
	const said = async (name: string) =>
		(await dns.records(await zone(), name)).map((r) => [r.type, r.content, r.priority]);

	it('lists the zones of every page that can be written, with the token, at its own address', async () => {
		expect((await dns.zones()).map((z) => z.name)).toEqual(['example.com', 'shop.io']);
		expect(wire.every((a) => a.host === host)).toBe(true);
		expect(wire.every((a) => a.auth === 'Bearer tok-1')).toBe(true);
	});

	it('opens, changes and removes the records of a name and leaves the ones beside them', async () => {
		const z = await zone();
		const a = await dns.create(z, { type: 'A', name: 'www.example.com', content: '203.0.113.7' });
		await dns.create(z, { type: 'A', name: 'www.example.com', content: '203.0.113.8' });
		expect(a).toMatchObject({ name: 'www.example.com', content: '203.0.113.7', proxied: false });
		// the id it was given is the one that is read later
		expect((await dns.records(z, 'www.example.com')).map((r) => r.id)).toContain(a.id);
		const b = await dns.update(z, a.id, {
			type: 'A',
			name: 'www.example.com',
			content: '203.0.113.9'
		});
		expect((await said('www.example.com')).map((r) => r[1]).sort()).toEqual([
			'203.0.113.8',
			'203.0.113.9'
		]);
		await dns.remove(z, b.id);
		// asked twice does no harm
		await dns.remove(z, b.id);
		expect(await said('www.example.com')).toEqual([['A', '203.0.113.8', undefined]]);
		expect(await said('example.com')).toEqual([]);
	});

	it('writes aliases, mail servers and texts the way it wants them and reads them back plainly', async () => {
		const z = await zone();
		const dkim = `v=DKIM1; k=rsa; p=${'Ab9+/'.repeat(90)}`;
		await dns.create(z, {
			type: 'MX',
			name: 'example.com',
			content: 'mail.example.com',
			priority: 10
		});
		await dns.create(z, { type: 'TXT', name: 'example.com', content: '"v=spf1 mx -all"' });
		await dns.create(z, { type: 'CNAME', name: 'a.b.example.com', content: 'www.example.com' });
		await dns.create(z, { type: 'TXT', name: 'mail._domainkey.example.com', content: dkim });
		expect((await said('example.com')).sort()).toEqual([
			['MX', 'mail.example.com', 10],
			['TXT', 'v=spf1 mx -all', undefined]
		]);
		expect(await said('a.b.example.com')).toEqual([['CNAME', 'www.example.com', undefined]]);
		expect(await said('mail._domainkey.example.com')).toEqual([['TXT', dkim, undefined]]);
	});

	it('gives the place of an alias to an address', async () => {
		const z = await zone();
		const alias = { type: 'CNAME', name: 'x.example.com', content: 'y.example.com' } as const;
		const { id } = await dns.create(z, alias);
		await dns.update(z, id, { type: 'A', name: 'x.example.com', content: '203.0.113.7' });
		expect(await said('x.example.com')).toEqual([['A', '203.0.113.7', undefined]]);
	});

	it('asks again when it is told to wait, and says a refusal in its words', async () => {
		first = [{ status: 429, body: {} }];
		expect(await dns.zones()).toHaveLength(2);
		const refusal = { message: 'no such token', error: { message: 'no such token' } };
		first = [{ status: 401, body: refusal }];
		await expect(dns.zones()).rejects.toThrow(new DnsError('no such token'));
		first = [{ status: 500 }, { status: 500 }, { status: 500 }, { status: 500 }];
		await expect(dns.zones()).rejects.toThrow(/answered 500/);
	});

	it('has no copies of a site to clear', () => {
		expect('purge' in dns).toBe(false);
	});
});

describe('Hetzner', () => {
	it('writes a long text in pieces, with its quotes, and reads it back to the byte', () => {
		for (const text of ['', 'a "b" \\ c', 'é😀', 'x'.repeat(256), 'ğ'.repeat(300)])
			expect(plainTxt(quotedTxt(text))).toBe(text);
		expect(quotedTxt('x'.repeat(256))).toBe(`"${'x'.repeat(255)}" "x"`);
		expect(plainTxt('v=spf1 -all')).toBe('v=spf1 -all');
	});

	it('knows an IPv6 address however it is written', async () => {
		const answer = hetznerServer();
		state.answer = (a) => answer(a as Asked);
		const dns = hetzner('t');
		const [z] = await dns.zones();
		const long = '2001:0db8:0000:0000:0000:0000:0000:0001';
		const { id } = await dns.create(z, { type: 'AAAA', name: 'example.com', content: long });
		const short = { type: 'AAAA', name: 'other.example.com', content: '2001:db8::1' } as const;
		expect((await dns.create(z, short)).id.split('/')[2]).toBe(id.split('/')[2]);
	});

	it('says why a change did not come through', async () => {
		const answer = hetznerServer();
		state.answer = (a) =>
			(a as Asked).path === '/v1/actions/7'
				? {
						status: 200,
						body: { action: { id: 7, status: 'error', error: { message: 'zone is locked' } } }
					}
				: answer(a as Asked);
		const dns = hetzner('t');
		const [z] = await dns.zones();
		await expect(
			dns.create(z, { type: 'A', name: 'example.com', content: '203.0.113.7' })
		).rejects.toThrow('zone is locked');
	});
});
