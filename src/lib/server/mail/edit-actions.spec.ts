// The forms of the mail page: what each refuses, with the field it names, and that nothing reaches the
// mail server then (before: only the browser tests walked them, along the good path).
import { eq } from 'drizzle-orm';
import type { RequestEvent } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({ db: null as Db | null, done: [] as unknown[][] }));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({ audit: () => undefined }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('#lib/server/config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64')
	}
}));
vi.mock('./edit.js', async (importActual) => {
	const real = await importActual<object>();
	const writtenDown =
		(name: string) =>
		(...args: unknown[]) => {
			state.done.push([name, ...args]);
			return Promise.resolve();
		};
	return Object.fromEntries(Object.keys(real).map((name) => [name, writtenDown(name)]));
});

import * as actions from './edit-actions.js';
import { mailAccount, mailAlias, mailDomain } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { setSetting } from '#lib/server/settings.js';

const post = (fields: Record<string, string>) =>
	({
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/mail'),
		request: new Request('http://x/mail', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => '127.0.0.1'
	}) as unknown as RequestEvent;
const PASSWORD = 'a long enough one';
const relay = { host: 'smtp.example.test', port: 587, user: 'me', passwordEnc: '' };

beforeEach(() => {
	const db = (state.db = testDb());
	state.done = [];
	relay.passwordEnc = encryptSecret('kept secret');
	setSetting('mail', { hostname: 'mail.example.test', enabled: true, cert: null, relay }, db);
	const createdAt = '2026-12-01T00:00:00.000Z';
	const domain = 'example.test';
	db.insert(mailDomain)
		.values([domain, 'empty.test'].map((d) => ({ domain: d, createdAt })))
		.run();
	db.insert(mailAccount)
		.values(
			['a', 'b'].map((n) => ({ address: `${n}@${domain}`, domain, passwordHash: 'x', createdAt }))
		)
		.run();
	db.insert(mailAlias)
		.values({ source: `info@${domain}`, domain, target: `a@${domain},x@far.test`, createdAt })
		.run();
});

const box = {
	name: 'new',
	domain: 'example.test',
	password: PASSWORD,
	confirm: PASSWORD,
	quota: '',
	quotaUnit: 'GB'
};
const alias = { name: 'team', domain: 'example.test', targets: 'a@example.test', edit: 'false' };
const service = { mode: 'relay', host: relay.host, port: '587', user: relay.user, password: '' };

describe('the forms of the mail page', () => {
	it.each([
		['mailDomainAddAction', { domain: 'not a domain' }, ['domain']],
		['mailDomainAddAction', { domain: 'mail.example.test' }, ['domain']],
		['mailDomainAddAction', { domain: 'example.test' }, ['domain']],
		['mailDomainRemoveAction', { domain: 'example.test' }, []],
		['mailDomainRemoveAction', { domain: 'unknown.test' }, []],
		['mailAccountAddAction', { ...box, domain: 'unknown.test' }, ['domain']],
		['mailAccountAddAction', { ...box, name: 'a' }, ['name']],
		['mailAccountAddAction', { ...box, name: 'info' }, ['name']],
		['mailAccountAddAction', { ...box, name: 'a b' }, ['name']],
		['mailAccountAddAction', { ...box, password: 'short' }, ['password']],
		['mailAccountAddAction', { ...box, quota: '-1' }, ['quota']],
		[
			'mailAccountPasswordAction',
			{ address: 'a@example.test', password: 'short', confirm: 'short' },
			['password']
		],
		['mailAccountAddAction', { ...box, confirm: `${PASSWORD}x` }, ['confirm']],
		[
			'mailAccountPasswordAction',
			{ address: 'a@example.test', password: PASSWORD, confirm: 'other' },
			['confirm']
		],
		[
			'mailAccountPasswordAction',
			{ address: 'no@example.test', password: PASSWORD, confirm: PASSWORD },
			[]
		],
		['mailAccountQuotaAction', { address: 'no@example.test', quota: '1', quotaUnit: 'GB' }, []],
		['mailAccountRemoveAction', { address: 'a@example.test' }, []],
		['mailAliasSaveAction', { ...alias, targets: '' }, ['targets']],
		['mailAliasSaveAction', { ...alias, targets: 'nobody' }, ['targets']],
		['mailAliasSaveAction', { ...alias, targets: 'team@example.test' }, ['targets']],
		['mailAliasSaveAction', { ...alias, name: 'b' }, ['name']],
		['mailAliasSaveAction', { ...alias, edit: 'true' }, []],
		['mailAliasRemoveAction', { source: 'team@example.test' }, []],
		['mailRelayAction', { ...service, port: '25000' }, ['port']],
		['mailRelayAction', { ...service, host: 'no host' }, ['host', 'password']],
		// another account does not get the password of the one before
		['mailRelayAction', { ...service, user: 'other' }, ['password']],
		['mailRelayAction', { ...service, user: 'a:b', password: 'x' }, ['user']]
	] as [keyof typeof actions, Record<string, string>, string[]][])(
		'%s refuses %o',
		async (name, fields, wrong) => {
			const said = await actions[name](post(fields));
			expect(said).toMatchObject({ ok: false, error: expect.any(String) as string });
			expect(Object.keys(('fieldErrors' in said && said.fieldErrors) || {}).sort()).toEqual(wrong);
			expect(state.done).toEqual([]);
		}
	);

	it('hands a good one on as the mail server takes it', async () => {
		const good: [keyof typeof actions, Record<string, string>][] = [
			['mailDomainAddAction', { domain: ' New.Test ' }],
			['mailDomainRemoveAction', { domain: 'empty.test' }],
			['mailAccountAddAction', { ...box, quota: '2' }],
			['mailAccountQuotaAction', { address: 'a@example.test', quota: '', quotaUnit: 'MB' }],
			['mailAccountRemoveAction', { address: 'b@example.test' }],
			['mailAliasSaveAction', { ...alias, targets: 'A@example.test, x@far.test\na@example.test' }]
		];
		for (const [name, fields] of good)
			expect(await actions[name](post(fields)), name).toMatchObject({ ok: true });
		expect(state.done).toEqual([
			['addDomain', 'new.test'],
			['removeDomain', 'empty.test'],
			['addAccount', { address: 'new@example.test', password: PASSWORD, quotaMb: 2048 }],
			['setAccountQuota', 'a@example.test', null],
			['removeAccount', 'b@example.test'],
			['saveAlias', 'team@example.test', ['a@example.test', 'x@far.test']]
		]);
	});

	it('keeps the password of the sending service when it is left empty, and takes a new one', async () => {
		await actions.mailRelayAction(post({ ...service, port: '2525' }));
		await actions.mailRelayAction(post({ ...service, password: 'new secret' }));
		await actions.mailRelayAction(post({ mode: 'direct' }));
		const [kept, fresh, none] = state.done.map((d) => d[1] as typeof relay | null);
		expect(kept).toEqual({ ...relay, port: 2525 });
		expect(decryptSecret(fresh!.passwordEnc)).toBe('new secret');
		expect(none).toBeNull();
	});

	it('never leaves the mail server without a mailbox, and changes nothing without one', async () => {
		state.db!.delete(mailAlias).run();
		state.db!.delete(mailAccount).where(eq(mailAccount.address, 'b@example.test')).run();
		const last = await actions.mailAccountRemoveAction(post({ address: 'a@example.test' }));
		expect(last).toMatchObject({ ok: false });
		state.db = testDb();
		expect(await actions.mailDomainAddAction(post({ domain: 'new.test' }))).toMatchObject({
			ok: false
		});
		expect(state.done).toEqual([]);
	});
});
