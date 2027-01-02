import { plainTxt, quotedTxt } from '#lib/server/dns/txt.js';
import { AsyncResource } from 'node:async_hooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { type Db } from '#lib/server/db/index.js';
import { mailDomain, notificationEvent, site } from '#lib/server/db/schema.js';

const state = vi.hoisted(() => ({ db: null as Db | null, applied: 0, refuse: 0 }));
vi.mock('#lib/server/db/index.js', async (orig) => ({
	...(await orig<object>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/caddy/load.js', async (orig) => ({
	...(await orig<object>()),
	applyCaddy: () => {
		if (state.refuse-- > 0) return Promise.reject(new Error('caddy is away'));
		state.applied++;
		return Promise.resolve([]);
	}
}));
vi.mock('#lib/server/host/server-identity.js', async (orig) => ({
	...(await orig<object>()),
	serverAddresses: () => Promise.resolve({ v4: '203.0.113.7', v6: '2001:db8::7' })
}));

// a provider that refuses every deletion after so many
const refusing = vi.hoisted(() => ({ after: Infinity, makingAfter: Infinity }));
// a provider that does not list the zone just now, or is gone after so many writes
const away = vi.hoisted(() => ({ zones: false, after: Infinity }));
// a provider without numbers for its records: one is known by what it says, as at Hetzner
const nameless = vi.hoisted(() => ({ on: false }));
vi.mock('#lib/server/dns/fake.js', async (orig) => {
	const real = await orig<typeof import('#lib/server/dns/fake.js')>();
	return {
		...real,
		fakeDns: (token: string) => {
			const numbered = real.fakeDns(token);
			const by = (r: DnsRecord) =>
				nameless.on ? { ...r, id: `${r.name} ${r.type} ${r.content}` } : r;
			const numberOf = (id: string) =>
				real.fakeRecords().find((r) => r.id === id || by(r).id === id)?.id ?? id;
			const provider: DnsProvider = {
				...numbered,
				records: async (...of) => (await numbered.records(...of)).map(by),
				create: async (...of) => by(await numbered.create(...of)),
				update: async (zone, id, r) => by(await numbered.update(zone, numberOf(id), r)),
				remove: (zone, id) => numbered.remove(zone, numberOf(id))
			};
			/** Counts a write; past the last one the provider is gone, for the way back as well. */
			const goes = <T>(write: () => Promise<T>): Promise<T> => {
				if (away.after-- > 0) return write();
				away.zones = true;
				return Promise.reject(new Error('gone'));
			};
			return {
				...provider,
				update: (...of: Parameters<typeof provider.update>) => goes(() => provider.update(...of)),
				zones: () => (away.zones ? Promise.resolve([]) : provider.zones()),
				create: (...of: Parameters<typeof provider.create>) =>
					refusing.makingAfter-- > 0
						? goes(() => provider.create(...of))
						: Promise.reject(new Error('refused')),
				remove: (...of: Parameters<typeof provider.remove>) =>
					refusing.after-- > 0 ? provider.remove(...of) : Promise.reject(new Error('refused'))
			};
		}
	};
});

import { fakeDns, fakeRecords } from '#lib/server/dns/fake.js';
import { addDnsAccount } from '#lib/server/dns/accounts.js';
import type { DnsProvider, DnsRecord } from '#lib/server/dns/types.js';
import { buildCaddyConfig } from '#lib/server/caddy/load.js';
import { domainConflicts, servedNames } from '#lib/server/sites/names.js';
import { deleteSetting, getSetting, setSetting } from '#lib/server/settings.js';
import { settleRemoval } from './dns-undo.js';
import { policyTurn } from './policy-watch.js';
import { mailDns, mailDnsRemoval, removeMailDns, writeMailDns } from './dns.js';
import { planMailDnsRemoval, reportsWithout, spfWithout } from './dns-removal.js';
import { mergeSpf, planMailDns } from './dns-plan.js';
import { changeMail, getMail, setUpMail } from './store.js';
import { holdMail } from './turn.js';
import { mtaStsId, mtaStsPolicy } from './web.js';
import { testDb } from '#lib/server/db/db-testing.js';

const HERE = '203.0.113.7';
const HOST = 'mail.example.test';
const DOMAIN = 'example.test';
const ZONE = { id: 'zone-example-test', name: DOMAIN };
const KEY = 'A'.repeat(392);

const rec = (type: string, name: string, content: string, more: Partial<DnsRecord> = {}) => ({
	id: `${type} ${name} ${content}`,
	type,
	name,
	content,
	proxied: false,
	...more
});
const plan = (records: DnsRecord[], more: Partial<Parameters<typeof planMailDns>[0]> = {}) => {
	const judged = planMailDns({
		domain: DOMAIN,
		hostname: HOST,
		v4: HERE,
		dkimKey: KEY,
		mtaStsId: 'abc',
		found: (name) => records.filter((r) => r.name === name),
		...more
	});
	return (id: string) => judged.find((j) => j.view.id === id)!;
};

describe('the text of a TXT record', () => {
	it('is quoted in pieces of at most 255 characters and read back as one', () => {
		const long = `v=DKIM1; k=rsa; p=${KEY}`;
		const pieces = [...quotedTxt(long).matchAll(/"([^"]*)"/g)].map((x) => x[1]);
		expect(pieces.map((p) => p.length)).toEqual([255, long.length - 255]);
		expect(plainTxt(quotedTxt(long))).toBe(long);
		expect(plainTxt(quotedTxt('a "b" \\c'))).toBe('a "b" \\c');
		expect(plainTxt('v=spf1 ~all')).toBe('v=spf1 ~all');
	});
});

describe('SPF', () => {
	it('keeps every sender that is there and what ends the text', () => {
		expect(mergeSpf([], HOST)).toBe(`v=spf1 a:${HOST} ~all`);
		expect(mergeSpf(['v=spf1 include:_spf.other.test ip4:198.51.100.1 -all'], HOST)).toBe(
			`v=spf1 a:${HOST} include:_spf.other.test ip4:198.51.100.1 -all`
		);
		expect(mergeSpf(['v=spf1 redirect=_spf.other.test'], HOST)).toBe(
			`v=spf1 a:${HOST} redirect=_spf.other.test`
		);
	});
	it('makes one record of two, which count as none', () => {
		const spf = plan([
			rec('TXT', DOMAIN, '"v=spf1 include:a.test ~all"'),
			rec('TXT', DOMAIN, 'v=spf1 include:b.test -all'),
			rec('TXT', DOMAIN, 'google-site-verification=x')
		])('spf');
		expect(spf.view).toMatchObject({
			state: 'different',
			value: `v=spf1 a:${HOST} include:a.test include:b.test ~all`
		});
		// the other text of the name is not touched
		expect(spf.changes.map((c) => c.action)).toEqual(['update', 'remove']);
	});
	it('is right in every way that lets this server send', () => {
		const mx = rec('MX', DOMAIN, HOST, { priority: 5 });
		for (const t of [`+a:${HOST}`, `ip4:${HERE}`, `ip4:${HERE}/32`, 'mx'])
			expect(plan([mx, rec('TXT', DOMAIN, `v=spf1 ${t} -all`)])('spf').view.state, t).toBe('ok');
		// `mx` names another server while the mail still goes there
		expect(plan([rec('TXT', DOMAIN, 'v=spf1 mx -all')])('spf').view.state).toBe('different');
	});
});

describe('the records of a mail domain', () => {
	it('are all to be made where there are none', () => {
		const at = plan([]);
		expect(at('mx')).toMatchObject({
			view: { state: 'missing', value: `10 ${HOST}` },
			changes: [{ action: 'create', record: { type: 'MX', name: DOMAIN, priority: 10 } }]
		});
		expect(at('dkim').view).toMatchObject({
			name: `atc._domainkey.${DOMAIN}`,
			value: `v=DKIM1; k=rsa; p=${KEY}`
		});
		expect(at('dmarc').view.value).toBe(`v=DMARC1; p=quarantine; rua=mailto:mailreports@${DOMAIN}`);
	});
	it('puts one MX in the place of those of another provider', () => {
		const mx = plan([
			rec('MX', DOMAIN, 'mx1.other.test.', { priority: 1 }),
			rec('MX', DOMAIN, 'mx2.other.test', { priority: 5 })
		])('mx');
		expect(mx.view.found).toEqual(['1 mx1.other.test', '5 mx2.other.test']);
		expect(mx.changes.map((c) => c.action)).toEqual(['update', 'remove']);
	});
	it('wants the mail name on IPv4 only and not behind a proxy, a web name may be', () => {
		const ok = rec('A', HOST, HERE);
		expect(plan([ok])('address').view.state).toBe('ok');
		expect(plan([rec('A', HOST, HERE, { proxied: true })])('address').view.state).toBe('different');
		const both = plan([rec('AAAA', HOST, '2001:db8::7'), ok])('address');
		expect(both.changes).toMatchObject([
			{ action: 'update', id: ok.id },
			{ action: 'remove', from: { type: 'AAAA' } }
		]);
		const web = `mta-sts.${DOMAIN}`;
		expect(plan([rec('A', web, HERE, { proxied: true })])('mtaStsHost').view.state).toBe('ok');
	});
	it('leaves a DMARC policy and a key of the owner as they are, and only watches beside others', () => {
		const own = rec('TXT', `_dmarc.${DOMAIN}`, 'v=DMARC1; p=reject');
		expect(plan([own])('dmarc')).toMatchObject({ view: { state: 'ok' }, changes: [] });
		const others = rec('TXT', DOMAIN, 'v=spf1 include:_spf.other.test ~all');
		expect(plan([others])('dmarc').view.value).toContain('p=none');
	});
	it('finds a DKIM key of another server', () => {
		const name = `atc._domainkey.${DOMAIN}`;
		expect(plan([rec('TXT', name, 'v=DKIM1; p=other')])('dkim').view.state).toBe('different');
		expect(plan([rec('TXT', name, quotedTxt(`k=rsa; p=${KEY}`))])('dkim').view.state).toBe('ok');
	});
	it('touches no alias and nothing it could not read', () => {
		const alias = plan([rec('CNAME', `mta-sts.${DOMAIN}`, 'policy.other.test')]);
		expect(alias('mtaStsHost')).toMatchObject({ view: { state: 'alias' }, changes: [] });
		expect(alias('mtaSts')).toMatchObject({ view: { state: 'alias' }, changes: [] });
		const silent = plan([], { found: () => null });
		for (const id of ['address', 'mx', 'spf', 'dkim', 'dmarc'])
			expect(silent(id)).toMatchObject({ view: { state: 'unknown' }, changes: [] });
		expect(plan([], { v4: null })('address')).toMatchObject({
			view: { state: 'unknown' },
			changes: []
		});
	});
});

describe('the encryption policy', () => {
	it("binds other servers only once the certificate is an authority's, and tells of the change", () => {
		const self = mtaStsPolicy(HOST, { source: 'self', notAfter: '' });
		const real = mtaStsPolicy(HOST, { source: 'authority', notAfter: '' });
		expect(self).toContain('mode: testing');
		expect(real).toBe(`version: STSv1\nmode: enforce\nmx: ${HOST}\nmax_age: 604800\n`);
		expect(mtaStsId(self)).not.toBe(mtaStsId(real));
		expect(mtaStsId(real)).toMatch(/^[a-z0-9]{1,32}$/);
	});
});

describe('the records that go with the mail server', () => {
	const going = (records: DnsRecord[], taken: string[] = [], madeHere = true) =>
		planMailDnsRemoval({
			domain: DOMAIN,
			hostname: HOST,
			v4: HERE,
			dkimKey: KEY,
			taken: new Set(taken),
			madeHere: () => madeHere,
			found: (name) => records.filter((r) => r.name === name)
		});
	const reports = `rua=mailto:mailreports@${DOMAIN}`;
	const ours = [
		rec('A', HOST, HERE),
		rec('MX', DOMAIN, `${HOST}.`, { priority: 10 }),
		rec('TXT', DOMAIN, `"v=spf1 a:${HOST} ~all"`),
		rec('TXT', `atc._domainkey.${DOMAIN}`, quotedTxt(`v=DKIM1; k=rsa; p=${KEY}`)),
		rec('TXT', `_dmarc.${DOMAIN}`, `v=DMARC1; p=quarantine; ${reports}`),
		rec('A', `mta-sts.${DOMAIN}`, HERE, { proxied: true }),
		rec('TXT', `_mta-sts.${DOMAIN}`, 'v=STSv1; id=old'),
		rec('TXT', `_smtp._tls.${DOMAIN}`, `v=TLSRPTv1; ${reports}`),
		rec('CNAME', `autoconfig.${DOMAIN}`, HOST)
	];
	it('are all that lead to it or speak for it', () => {
		const changes = going(ours);
		expect(changes).toHaveLength(9);
		expect(changes.every((c) => c.action === 'remove')).toBe(true);
	});
	// regression: a policy of the owner that read like the panel's went with the mail server
	it('leave a DMARC policy nobody knows to be the panel’s', () => {
		expect(going([ours[4]], [], false)).toMatchObject([
			{ action: 'update', record: { content: '"v=DMARC1; p=quarantine"' } }
		]);
	});
	it('are none of another provider, and none of another purpose', () => {
		expect(
			going([
				rec('A', HOST, '198.51.100.1'),
				rec('MX', DOMAIN, 'mx.other.test', { priority: 1 }),
				rec('A', DOMAIN, HERE),
				rec('TXT', DOMAIN, 'v=spf1 include:other.test -all'),
				rec('TXT', DOMAIN, 'google-site-verification=x'),
				rec('TXT', `atc._domainkey.${DOMAIN}`, 'v=DKIM1; p=OTHER'),
				rec('TXT', `_dmarc.${DOMAIN}`, 'v=DMARC1; p=reject; rua=mailto:x@other.test'),
				rec('CNAME', `mta-sts.${DOMAIN}`, 'policy.other.test'),
				rec('TXT', `_mta-sts.${DOMAIN}`, 'v=STSv1; id=1'),
				rec('CNAME', `autoconfig.${DOMAIN}`, 'auto.other.test')
			])
		).toEqual([]);
	});
	it('leave a name to the site that uses it', () => {
		const names = going(ours, [HOST, `autoconfig.${DOMAIN}`]).map((c) =>
			c.action === 'remove' ? c.from.name : ''
		);
		expect(names).not.toContain(HOST);
		expect(names).not.toContain(`autoconfig.${DOMAIN}`);
		expect(names).toHaveLength(7);
	});
	it('take only this server out of an SPF with other senders', () => {
		const text = `v=spf1 a:${HOST} mx include:other.test ~all`;
		expect(spfWithout(text, { hostname: HOST, mxHere: true })).toBe(
			'v=spf1 include:other.test ~all'
		);
		expect(spfWithout(text, { hostname: HOST, mxHere: false })).toContain(' mx ');
		expect(spfWithout(`v=spf1 a:${HOST} ~all`, { hostname: HOST, mxHere: true })).toBeNull();
		expect(going([rec('TXT', DOMAIN, text)])).toMatchObject([
			{ action: 'update', record: { content: '"v=spf1 mx include:other.test ~all"' } }
		]);
	});
});

// regression: a record went whole for one address in it, and SPF lost a mail server that stays
describe('removing one mail server of several', () => {
	const at = `mailto:mailreports@${DOMAIN}`;
	it('takes only its address out of the reports', () => {
		const dmarc = (rest: string) => reportsWithout(`v=DMARC1; p=reject; ${rest}`, at);
		expect(dmarc(`rua=${at},mailto:x@other.test; ruf=${at}; adkim=s`)).toBe(
			'v=DMARC1; p=reject; rua=mailto:x@other.test; adkim=s'
		);
		expect(dmarc(`rua=${at}!10m`)).toBe('v=DMARC1; p=reject');
		expect(dmarc(`rua=mailto:my${at.slice(7)}`)).toContain('rua=mailto:my');
		expect(reportsWithout(`v=TLSRPTv1; rua=${at}`, at)).toBeNull();
		expect(reportsWithout(`v=TLSRPTv1; rua=${at},https://r.other.test`, at)).toBe(
			'v=TLSRPTv1; rua=https://r.other.test'
		);
	});
	it('keeps the policy of the domain and the leave of the other server', () => {
		const records = [
			rec('MX', DOMAIN, HOST, { priority: 10 }),
			rec('MX', DOMAIN, 'mx.other.test', { priority: 20 }),
			rec('TXT', DOMAIN, `v=spf1 a:${HOST} mx ~all`),
			rec('TXT', `_dmarc.${DOMAIN}`, `v=DMARC1; p=quarantine; rua=${at}`)
		];
		const changes = planMailDnsRemoval({
			domain: DOMAIN,
			hostname: HOST,
			v4: HERE,
			dkimKey: KEY,
			taken: new Set(),
			madeHere: () => true,
			found: (name) => records.filter((r) => r.name === name)
		});
		expect(changes).toMatchObject([
			{ action: 'remove', from: { type: 'MX', content: HOST } },
			{ action: 'update', record: { content: '"v=spf1 mx ~all"' } },
			{ action: 'update', record: { content: '"v=DMARC1; p=quarantine"' } }
		]);
	});
});

describe('writing the records', () => {
	beforeAll(() => (process.env.ATC_E2E_FAKE_STATS = '1'));
	afterAll(() => delete process.env.ATC_E2E_FAKE_STATS);
	beforeEach(async () => {
		state.db = testDb();
		state.applied = 0;
		state.refuse = 0;
		for (const r of [...fakeRecords()]) await fakeDns('t').remove(ZONE, r.id);
		await setUpMail(
			{ hostname: HOST, first: { address: `a@${DOMAIN}`, password: 'a long enough one' } },
			state.db
		);
	});
	const panel = { domain: null, port: 3900, tls: false };

	it('lists what to add by hand without a provider', async () => {
		const v = await mailDns(DOMAIN);
		expect(v).toMatchObject({ changes: [], byHand: 9, error: null });
		expect(await writeMailDns(DOMAIN, v.stamp)).toEqual({ written: 0 });
	});

	it('writes what was shown, once, and Caddy answers for the new names', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		await fakeDns('t').create(ZONE, { type: 'TXT', name: DOMAIN, content: 'keep=me' });
		const v = await mailDns(DOMAIN);
		expect(v.changes).toHaveLength(9);
		expect(await writeMailDns(DOMAIN, v.stamp)).toEqual({ written: 9 });
		const after = await mailDns(DOMAIN);
		expect(after.records.map((r) => r.state)).toEqual(Array(9).fill('ok'));
		expect(after.changes).toEqual([]);
		expect(fakeRecords().some((r) => r.content === 'keep=me')).toBe(true);
		expect(state.applied).toBe(1);

		const config = JSON.stringify(buildCaddyConfig(state.db!, panel));
		expect(config).toContain('"path":["/.well-known/mta-sts.txt"]');
		expect(config).toContain(`<username>%EMAILADDRESS%</username>`);
		const names = [HOST, `mta-sts.${DOMAIN}`, `autoconfig.${DOMAIN}`];
		expect(servedNames(state.db!, panel)).toEqual(names);
		expect(domainConflicts(names, [], undefined, panel, state.db!)).toEqual(names);
	});

	// regression: a provider that refused one left the domain between two setups
	it('takes back what it wrote when the provider refuses the next one', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		await fakeDns('t').create(ZONE, { type: 'TXT', name: DOMAIN, content: 'v=spf1 mx -all' });
		const before = structuredClone(fakeRecords());
		const v = await mailDns(DOMAIN);
		refusing.makingAfter = 4;
		await expect(writeMailDns(DOMAIN, v.stamp)).rejects.toThrow('refused');
		refusing.makingAfter = Infinity;
		expect(fakeRecords()).toEqual(before);
	});

	// regression: senders kept to the policy of before for a week, its number in DNS was the old one
	it('writes the new number of the policy when the certificate changes it', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		const cert = (source: 'authority' | 'self') =>
			changeMail({ cert: { source, notAfter: '2030-01-01T00:00:00Z' } }, state.db!);
		const inDns = () => fakeRecords().find((r) => r.name === `_mta-sts.${DOMAIN}`)?.content;
		const told = () =>
			state
				.db!.select()
				.from(notificationEvent)
				.where(eq(notificationEvent.kind, 'mail.policy'))
				.orderBy(notificationEvent.id)
				.all();
		cert('authority');
		await writeMailDns(DOMAIN, (await mailDns(DOMAIN)).stamp);
		await policyTurn(state.db!);
		const bound = inDns();
		cert('self');
		await policyTurn(state.db!);
		expect(inDns()).toContain(mtaStsId(mtaStsPolicy(HOST, getMail(state.db!)!.cert)));
		expect(inDns()).not.toBe(bound);
		expect(told()).toHaveLength(1);
		await policyTurn(state.db!);
		expect(told()).toHaveLength(1);
		// a zone the panel cannot write to: the owner is told until it is right
		cert('authority');
		await policyTurn(state.db!, () => Promise.resolve('byHand'));
		expect(told().at(-1)).toMatchObject({ key: DOMAIN, severity: 'critical', resolvedAt: null });
		await policyTurn(state.db!, () => Promise.resolve('right'));
		expect(told().every((e) => e.resolvedAt !== null)).toBe(true);
	});

	// regression: the names were saved, Caddy never heard of them, and no later look told it again
	it('tells Caddy of the new names again when it did not take them', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		state.refuse = 1;
		const v = await mailDns(DOMAIN);
		await writeMailDns(DOMAIN, v.stamp);
		expect(state.applied).toBe(0);
		await vi.waitFor(() => expect(state.applied).toBe(1), { timeout: 8000, interval: 100 });
	}, 15_000);

	it('writes nothing when the records moved on since they were shown', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		const v = await mailDns(DOMAIN);
		await fakeDns('t').create(ZONE, {
			type: 'MX',
			name: DOMAIN,
			content: 'mx.other.test',
			priority: 1
		});
		await expect(writeMailDns(DOMAIN, v.stamp)).rejects.toThrow();
		expect(fakeRecords()).toHaveLength(1);
	});

	// regression: records worked out before a restore were written after it
	it('writes for the mail server that is there: before a restore, or not at all', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		const v = await mailDns(DOMAIN);
		const seen: number[] = [];
		const writing = writeMailDns(DOMAIN, v.stamp);
		await holdMail(async () => {
			seen.push(fakeRecords().length);
			changeMail({ hostname: 'other.example.test' });
			await new Promise((r) => setTimeout(r, 5));
		});
		expect(seen).toEqual([9]);
		await writing;
		for (const r of [...fakeRecords()]) await fakeDns('t').remove(ZONE, r.id);
		await expect(writeMailDns(DOMAIN, v.stamp)).rejects.toThrow();
		const stranger = new AsyncResource('stranger');
		await holdMail(async () => {
			const refused = stranger.runInAsyncScope(() => writeMailDns(DOMAIN, v.stamp));
			await expect(refused).rejects.toThrow(/geri yükleniyor|being restored/);
		});
		expect(fakeRecords()).toEqual([]);
	});

	it('removes what was shown, and nothing when the records moved on', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		await fakeDns('t').create(ZONE, { type: 'TXT', name: DOMAIN, content: 'keep=me' });
		await writeMailDns(DOMAIN, (await mailDns(DOMAIN)).stamp);
		const shown = await mailDnsRemoval();
		expect(shown).toMatchObject({ byHand: [], error: null });
		expect(shown.changes).toHaveLength(9);
		await expect(removeMailDns('0'.repeat(32))).rejects.toThrow();
		expect(fakeRecords()).toHaveLength(10);
		expect(await removeMailDns(shown.stamp)).toHaveLength(9);
		expect(fakeRecords().map((r) => r.content)).toEqual(['keep=me']);
		expect((await mailDnsRemoval()).changes).toEqual([]);
	});

	// regression: a provider that refused half way left the running mail server without some of its
	// records, and so did a removal the panel's own stop cut short
	it('comes back whole when a removal does not get to its end', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		await writeMailDns(DOMAIN, (await mailDns(DOMAIN)).stamp);
		const now = () =>
			fakeRecords()
				.map((r) => `${r.type} ${r.name} ${r.content}`)
				.sort();
		const before = now();
		const { stamp } = await mailDnsRemoval();
		refusing.after = 3;
		await expect(removeMailDns(stamp)).rejects.toThrow('refused');
		refusing.after = Infinity;
		expect(now()).toEqual(before);
		expect(getSetting('mail_dns_undo', state.db!)).toBeUndefined();

		// cut short: the note is there, and so is the mail server
		await removeMailDns((await mailDnsRemoval()).stamp);
		expect(now()).toEqual([]);
		await settleRemoval(state.db!);
		expect(now()).toEqual(before);
		// twice does no harm, and nothing comes back once the mail server is gone
		await removeMailDns((await mailDnsRemoval()).stamp);
		await settleRemoval(state.db!);
		await settleRemoval(state.db!);
		expect(now()).toEqual(before);
		await removeMailDns((await mailDnsRemoval()).stamp);
		deleteSetting('mail', state.db!);
		await settleRemoval(state.db!);
		expect(now()).toEqual([]);
		expect(getSetting('mail_dns_undo', state.db!)).toBeUndefined();
	});

	const own = { type: 'TXT', name: DOMAIN, content: '"v=spf1 include:other.test ~all"' } as const;
	const texts = () =>
		fakeRecords()
			.map((r) => `${r.type} ${r.name} ${plainTxt(r.content)}`)
			.sort();
	/** A write whose panel stopped after `made` records: neither the rest nor the way back ran. */
	const cutWrite = async (made: number) => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		await fakeDns('t').create(ZONE, own);
		const before = texts();
		away.after = made;
		await expect(writeMailDns(DOMAIN, (await mailDns(DOMAIN)).stamp)).rejects.toThrow(
			/The panel tries again|Panel her saat/
		);
		away.after = Infinity;
		away.zones = false;
		return before;
	};

	// regression: what a write had made was known to the running panel alone. One that stopped half
	// way, or a provider that was gone for the way back too, left the domain between two setups
	it('takes a write that was cut short back at the next look', async () => {
		const before = await cutWrite(4);
		expect(texts()).not.toEqual(before);
		expect(getSetting('mail_dns_undo', state.db!)).not.toBeUndefined();
		expect(told()).toEqual([['undo', 'firing']]);
		await settleRemoval(state.db!);
		expect(texts()).toEqual(before);
		expect(getSetting('mail_dns_undo', state.db!)).toBeUndefined();
		expect(told()).toEqual([['undo', 'resolved']]);
	});

	// regression: a changed record was looked for by the id it had before, and taken for another's
	it('takes it back too where a record is known only by what it says', async () => {
		nameless.on = true;
		try {
			const before = await cutWrite(8);
			await settleRemoval(state.db!);
			expect(texts()).toEqual(before);
			expect(getSetting('mail_dns_undo', state.db!)).toBeUndefined();
		} finally {
			nameless.on = false;
		}
	});

	it('goes on from where a write was cut when the owner asks again', async () => {
		await cutWrite(4);
		await writeMailDns(DOMAIN, (await mailDns(DOMAIN)).stamp);
		const whole = texts();
		expect((await mailDns(DOMAIN)).changes).toEqual([]);
		await settleRemoval(state.db!);
		expect(texts()).toEqual(whole);
	});

	// regression: the way back of a write put the old record over one somebody had set meanwhile
	it('leaves what somebody else changed since a write was cut short', async () => {
		await cutWrite(8);
		const set = async (type: string, content: string) => {
			const r = fakeRecords().find((x) => x.type === type && x.name === DOMAIN)!;
			await fakeDns('t').update(ZONE, r.id, { type: r.type as 'MX', name: DOMAIN, content });
		};
		// one the write had changed, and one it had made
		await set('TXT', '"v=spf1 include:new.test -all"');
		await set('MX', 'mx.other.test');
		await settleRemoval(state.db!);
		expect(texts()).toEqual([
			`MX ${DOMAIN} mx.other.test`,
			`TXT ${DOMAIN} v=spf1 include:new.test -all`
		]);
		expect(told()).toContainEqual(['theirs', 'oneshot']);
		expect(getSetting('mail_dns_undo', state.db!)).toBeUndefined();
	});

	// the panel stopped between the answer of the provider and its own note of it
	it('knows a record it made by what it says when it never learnt its id', async () => {
		const before = await cutWrite(4);
		const noted = getSetting('mail_dns_undo', state.db!)!;
		setSetting(
			'mail_dns_undo',
			noted.map((c) => (c.action === 'create' ? { ...c, id: null } : c)),
			state.db!
		);
		await settleRemoval(state.db!);
		expect(texts()).toEqual(before);
	});

	const cut = async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		await writeMailDns(DOMAIN, (await mailDns(DOMAIN)).stamp);
		await removeMailDns((await mailDnsRemoval()).stamp);
	};
	const told = () =>
		state
			.db!.select()
			.from(notificationEvent)
			.where(eq(notificationEvent.kind, 'mail.dns'))
			.all()
			.map((e) => [e.key, e.state]);

	// regression: a zone the provider did not list just then ended the way back, and nobody was told
	it('goes on wanting the records while their zone cannot be reached, and says so', async () => {
		await cut();
		away.zones = true;
		await settleRemoval(state.db!);
		await settleRemoval(state.db!);
		expect(getSetting('mail_dns_undo', state.db!)).toHaveLength(9);
		expect(told()).toEqual([['undo', 'firing']]);
		away.zones = false;
		await settleRemoval(state.db!);
		expect(fakeRecords()).toHaveLength(9);
		expect(getSetting('mail_dns_undo', state.db!)).toBeUndefined();
		expect(told()).toEqual([['undo', 'resolved']]);
	});

	// regression: the way back wrote over what somebody had set in between
	it('leaves what somebody else changed meanwhile, and names it', async () => {
		await addDnsAccount({ kind: 'cloudflare', token: 't' });
		await fakeDns('t').create(ZONE, {
			type: 'TXT',
			name: DOMAIN,
			content: '"v=spf1 include:other.test ~all"'
		});
		await cut();
		const spf = fakeRecords().find((r) => r.content.includes('v=spf1'))!;
		await fakeDns('t').update(ZONE, spf.id, {
			type: 'TXT',
			name: DOMAIN,
			content: '"v=spf1 include:new.test -all"'
		});
		await fakeDns('t').create(ZONE, {
			type: 'MX',
			name: DOMAIN,
			content: 'mx.other.test',
			priority: 5
		});
		await settleRemoval(state.db!);
		const now = fakeRecords().map((r) => plainTxt(r.content));
		expect(now).toContain('v=spf1 include:new.test -all');
		expect(fakeRecords().filter((r) => r.type === 'MX')).toMatchObject([
			{ content: 'mx.other.test' }
		]);
		// the seven nobody touched are back
		expect(now).toHaveLength(9);
		expect(told()).toEqual([['theirs', 'oneshot']]);
		expect(getSetting('mail_dns_undo', state.db!)).toBeUndefined();
	});

	it('knows its own policy again after it was put back', async () => {
		await cut();
		await settleRemoval(state.db!);
		const going = (await mailDnsRemoval()).changes;
		expect(going.find((c) => c.name.startsWith('_dmarc.'))).toMatchObject({ action: 'remove' });
	});

	it('leaves a name to the site of the owner that has it', () => {
		state
			.db!.update(mailDomain)
			.set({ autoconfig: true })
			.where(eq(mailDomain.domain, DOMAIN))
			.run();
		expect(servedNames(state.db!, panel)).toContain(`autoconfig.${DOMAIN}`);
		const at = new Date().toISOString();
		state
			.db!.insert(site)
			.values({
				id: 's',
				name: 's',
				kind: 'static',
				domains: JSON.stringify([`autoconfig.${DOMAIN}`]),
				enabled: false,
				createdAt: at,
				updatedAt: at
			} as typeof site.$inferInsert)
			.run();
		expect(servedNames(state.db!, panel)).toEqual([HOST]);
		expect(getMail(state.db!)?.hostname).toBe(HOST);
	});
});
