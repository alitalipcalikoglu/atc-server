import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '../db/index.js';

const state = vi.hoisted(() => ({ db: null as ReturnType<typeof createDb> | null }));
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

import { setSetting } from '../settings.js';
import { fakeDns, fakeRecords } from './fake.js';
import { saveToken } from './provider.js';
import { judgeRecords, pointAtServer, siteDns } from './records.js';

const ZONE = { id: 'zone-example-test', name: 'example.test' };
const HERE = '203.0.113.7';

beforeAll(() => (process.env.ATC_E2E_FAKE_STATS = '1'));
afterAll(() => delete process.env.ATC_E2E_FAKE_STATS);
beforeEach(async () => {
	state.db = createDb(':memory:');
	runMigrations(state.db);
	setSetting('public_ip', { ip: HERE, checkedAt: new Date().toISOString() });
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
		expect(judgeRecords([], HERE)).toEqual({ state: 'missing', values: [] });
		expect(judgeRecords([rec('A', HERE)], HERE).state).toBe('ok');
		expect(judgeRecords([rec('A', HERE), rec('A', '198.51.100.1')], HERE).state).toBe('other');
		expect(judgeRecords([rec('A', HERE, true)], HERE).state).toBe('proxied');
		expect(judgeRecords([rec('CNAME', 'x.example.net'), rec('TXT', 'v=spf1')], HERE)).toEqual({
			state: 'alias',
			values: ['x.example.net']
		});
		expect(judgeRecords([rec('TXT', 'v=spf1')], HERE).state).toBe('missing');
	});
});

describe('pointing a domain here', () => {
	it('needs a provider and a zone it manages', async () => {
		expect(await siteDns(['a.example.test'])).toEqual({ kind: 'none' });
		await expect(pointAtServer('a.example.test')).rejects.toThrow('No DNS provider');
		await saveToken('t');
		await expect(pointAtServer('shop.example.org')).rejects.toThrow('does not manage');
	});

	it('opens a missing record, replaces other addresses and leaves an alias alone', async () => {
		await saveToken('t');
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
		await expect(pointAtServer('alias.example.test')).rejects.toThrow('alias (CNAME)');
		expect(by('alias.example.test')).toEqual(['CNAME x.example.net']);

		const after = await siteDns(['new.example.test', 'old.example.test']);
		expect(after.kind === 'ok' && after.domains.map((d) => d.state)).toEqual(['ok', 'ok']);
	});

	it('reports an unreachable provider as a state, not an exception', async () => {
		setSetting('dns_provider', {
			kind: 'cloudflare',
			tokenEnc: (await import('../crypto.js')).encryptSecret('bad'),
			zones: [],
			checkedAt: new Date().toISOString()
		});
		expect(await siteDns(['a.example.test'])).toEqual({
			kind: 'error',
			error: 'Invalid API Token'
		});
	});
});
