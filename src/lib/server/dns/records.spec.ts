import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	own: { v4: null as string | null, v6: null as string | null },
	asked: [] as boolean[]
}));
vi.mock('#lib/server/host/server-identity.js', () => ({
	serverAddresses: (fresh = false) => {
		state.asked.push(fresh);
		return Promise.resolve(state.own);
	}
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

import { fakeDns, fakeRecords } from './fake.js';
import { dnsAccount } from '../db/schema.js';
import { addDnsAccount } from './accounts.js';
import { judgeRecords, pointAtServer, removeServerRecords, siteDns } from './records.js';
import { testDb } from '#lib/server/db/db-testing.js';

const ZONE = { id: 'zone-example-test', name: 'example.test' };
const HERE = '203.0.113.7';
const HERE6 = '2001:db8::7';
const OWN = { v4: HERE, v6: HERE6 };

beforeAll(() => (process.env.ATC_E2E_FAKE_STATS = '1'));
afterAll(() => delete process.env.ATC_E2E_FAKE_STATS);
beforeEach(async () => {
	state.db = testDb();
	state.own = { v4: HERE, v6: null };
	state.asked = [];
	const fake = fakeDns('t');
	for (const r of [...fakeRecords()]) await fake.remove(ZONE, r.id);
});

const rec = (type: string, content: string, proxied = false) => ({
	id: content,
	type,
	name: 'a.example.test',
	content,
	proxied
});

describe('judging records', () => {
	it('tells what a name points at compared with this server', () => {
		expect(judgeRecords([], OWN)).toEqual({ state: 'missing', values: [] });
		expect(judgeRecords([rec('A', HERE)], OWN).state).toBe('ok');
		expect(judgeRecords([rec('A', HERE), rec('A', '198.51.100.1')], OWN).state).toBe('other');
		expect(judgeRecords([rec('A', HERE, true)], OWN).state).toBe('proxied');
		expect(judgeRecords([rec('CNAME', 'x.example.net'), rec('TXT', 'v=spf1')], OWN)).toEqual({
			state: 'alias',
			values: ['x.example.net']
		});
		expect(judgeRecords([rec('TXT', 'v=spf1')], OWN).state).toBe('missing');
		// both families are this server's; IPv6 is compared whatever way it is written
		expect(judgeRecords([rec('A', HERE), rec('AAAA', '2001:0db8:0:0::0007')], OWN).state).toBe(
			'ok'
		);
		expect(judgeRecords([rec('A', HERE), rec('AAAA', '2001:db8::9')], OWN).state).toBe('other');
	});
});

describe('pointing a domain here', () => {
	it('needs a provider and a zone it manages', async () => {
		expect(await siteDns(['a.example.test'])).toEqual({ kind: 'none' });
		// regression: the reasons reached the Turkish panel in English
		await expect(pointAtServer('a.example.test')).rejects.toThrow('Bağlı bir DNS hesabı yok');
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		await expect(pointAtServer('shop.example.org')).rejects.toThrow(
			'shop.example.org alan adı bağlı DNS hesaplarında değil'
		);
	});

	it('opens a missing record, replaces other addresses and leaves an alias alone', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		const fake = fakeDns('t');
		await fake.create(ZONE, { type: 'A', name: 'old.example.test', content: '198.51.100.1' });
		await fake.create(ZONE, { type: 'AAAA', name: 'old.example.test', content: '2001:db8::1' });
		await fake.create(ZONE, { type: 'TXT', name: 'old.example.test', content: 'keep me' });
		await fake.create(ZONE, {
			type: 'CNAME',
			name: 'alias.example.test',
			content: 'x.example.net'
		});

		expect(await siteDns(['new.example.test', 'old.example.test', 'shop.example.org'])).toEqual({
			kind: 'ok',
			address: HERE,
			domains: [
				{ domain: 'new.example.test', zone: 'example.test', state: 'missing', values: [] },
				{
					domain: 'old.example.test',
					zone: 'example.test',
					state: 'other',
					values: ['198.51.100.1', '2001:db8::1']
				},
				{ domain: 'shop.example.org', zone: null, state: 'unmanaged', values: [] }
			]
		});

		await pointAtServer('new.example.test');
		await pointAtServer('old.example.test');
		const by = (name: string) =>
			fakeRecords()
				.filter((r) => r.name === name)
				.map((r) => `${r.type} ${r.content}`)
				.sort();
		expect(by('new.example.test')).toEqual([`A ${HERE}`]);
		// the other address records go; what is not an address stays
		expect(by('old.example.test')).toEqual([`A ${HERE}`, 'TXT keep me']);
		await expect(pointAtServer('alias.example.test')).rejects.toThrow('takma ad (CNAME)');
		expect(by('alias.example.test')).toEqual(['CNAME x.example.net']);

		const after = await siteDns(['new.example.test', 'old.example.test']);
		expect(after.kind === 'ok' && after.domains.map((d) => d.state)).toEqual(['ok', 'ok']);

		// a deleted site: only its records pointing here go
		await fakeDns('t').create(
			{ id: 'zone-example-test', name: 'example.test' },
			{
				type: 'A',
				name: 'new.example.test',
				content: '198.51.100.9'
			}
		);
		expect(await removeServerRecords('new.example.test')).toBe(1);
		expect(by('new.example.test')).toEqual(['A 198.51.100.9']);
		expect(await removeServerRecords('alias.example.test')).toBe(0);
		expect(by('alias.example.test')).toEqual(['CNAME x.example.net']);
		await expect(removeServerRecords('shop.example.org')).rejects.toThrow(
			'bağlı DNS hesaplarında değil'
		);
	});

	// regression: the IPv6 record of the server itself was deleted, and an old address was written
	it('asks for the address again and keeps one right record per family', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		const fake = fakeDns('t');
		const name = 'two.example.test';
		const now = () =>
			fakeRecords()
				.filter((r) => r.name === name)
				.map((r) => `${r.type} ${r.content}`)
				.sort();
		await fake.create(ZONE, { type: 'A', name, content: HERE });
		await fake.create(ZONE, { type: 'AAAA', name, content: HERE6 });
		state.own = { v4: '198.51.100.9', v6: HERE6 };
		expect((await pointAtServer(name)).address).toBe('198.51.100.9');
		expect(state.asked).toEqual([true]);
		expect(now()).toEqual(['A 198.51.100.9', `AAAA ${HERE6}`]);

		state.own = { v4: '198.51.100.9', v6: '2001:db8::99' };
		await pointAtServer(name);
		expect(now()).toEqual(['A 198.51.100.9', 'AAAA 2001:db8::99']);

		// a server with IPv6 only
		state.own = { v4: null, v6: HERE6 };
		expect((await pointAtServer(name)).record.type).toBe('AAAA');
		expect(now()).toEqual([`AAAA ${HERE6}`]);
	});

	it('reports an unreachable provider as a state, not an exception', async () => {
		(await import('../db/index.js'))
			.getDb()
			.insert(dnsAccount)
			.values({
				id: 'cf',
				name: 'Cloudflare',
				kind: 'cloudflare',
				tokenEnc: (await import('../crypto.js')).encryptSecret('bad'),
				zones: '[]',
				checkedAt: '',
				createdAt: ''
			})
			.run();
		expect(await siteDns(['a.example.test'])).toEqual({
			kind: 'error',
			error: 'Invalid API Token'
		});
	});
});
