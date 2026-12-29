import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { inviteLink, readInvite } from '#lib/accounts.js';
import type { Role } from '#lib/access.js';
import type { Db } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { apiKey, pushSubscription, session, user, userInvite } from '#lib/server/db/schema.js';
import {
	acceptInvite,
	ACCOUNTS_MAX,
	deleteAccount,
	endSessionsOf,
	invite,
	INVITE_HOURS,
	listAccounts,
	listInvites,
	setRole,
	withdrawInvite
} from './accounts.js';
import { createSession, validateSession } from './sessions.js';

const PASSWORD = { password: 'uzun-bir-parola-42', confirm: 'uzun-bir-parola-42' };
let db: Db;
const add = (username: string, role: Role = 'admin'): number => {
	const at = new Date().toISOString();
	const row = { username, role, passwordHash: 'x', createdAt: at, updatedAt: at };
	return db.insert(user).values(row).returning().get().id;
};
let ali: number;
const invited = (username = 'veli', role: Role = 'viewer', now?: number): string => {
	const made = invite(ali, { username, role }, db, now);
	if (!made.ok) throw new Error(made.why);
	return made.token;
};
beforeEach(() => {
	db = testDb();
	ali = add('ali');
});

describe('an invitation', () => {
	it('makes the account with the password its owner chose, once', async () => {
		const token = invited();
		expect(await acceptInvite(token, PASSWORD, db)).toMatchObject({ ok: true, role: 'viewer' });
		expect(listAccounts(db).map((a) => [a.username, a.role])).toEqual([
			['ali', 'admin'],
			['veli', 'viewer']
		]);
		expect(await acceptInvite(token, PASSWORD, db)).toEqual({ ok: false, why: 'gone' });
	});

	it('is kept without its token', () => {
		const token = invited();
		expect(JSON.stringify(db.select().from(userInvite).all())).not.toContain(token);
	});

	it('makes one account when its link is used twice at once', async () => {
		const token = invited();
		const said = await Promise.all([1, 2].map(() => acceptInvite(token, PASSWORD, db)));
		expect(said.filter((r) => r.ok)).toHaveLength(1);
		expect(listAccounts(db)).toHaveLength(2);
	});

	it('ends after its hours, when it is withdrawn and when the name is invited again', async () => {
		const old = invited('eski', 'viewer', Date.now() - INVITE_HOURS * 3_600_000 - 1000);
		expect(listInvites(db)).toEqual([]);
		expect(await acceptInvite(old, PASSWORD, db)).toMatchObject({ why: 'gone' });
		const first = invited();
		const second = invited();
		expect(await acceptInvite(first, PASSWORD, db)).toMatchObject({ why: 'gone' });
		expect(withdrawInvite(listInvites(db)[0].id, db)).toBe('veli');
		expect(await acceptInvite(second, PASSWORD, db)).toMatchObject({ why: 'gone' });
	});

	it('takes no weak password and no name that is taken or the panel’s own', async () => {
		const token = invited();
		expect(await acceptInvite(token, { password: 'kisa', confirm: 'kisa' }, db)).toMatchObject({
			why: 'policy'
		});
		expect(await acceptInvite(token, { ...PASSWORD, confirm: 'x' }, db)).toMatchObject({
			why: 'mismatch'
		});
		const said = (username: string) => invite(ali, { username, role: 'viewer' }, db);
		expect(said('ali')).toMatchObject({ why: 'taken' });
		expect(said('system')).toMatchObject({ why: 'reserved' });
		expect(said('Böyle')).toMatchObject({ why: 'invalid' });
	});

	it('has a bound together with the accounts', () => {
		for (let i = listAccounts(db).length; i < ACCOUNTS_MAX; i++) invited(`kisi-${i}`);
		expect(invite(ali, { username: 'fazla', role: 'viewer' }, db)).toMatchObject({ why: 'full' });
	});

	it('comes with a link whose secret stays behind the #', () => {
		const token = invited();
		const link = new URL(inviteLink('https://panel.test', 'veli', token));
		expect(link.pathname + link.search).toBe('/invite');
		expect(readInvite(link.hash)).toEqual({ username: 'veli', token });
		expect(readInvite('#veli:kisa')).toBeNull();
	});
});

describe('another account', () => {
	it('that becomes read-only loses its sessions, its API keys and its invitations', () => {
		const veli = add('veli');
		const { token } = createSession(veli, {}, db);
		const at = new Date().toISOString();
		const key = { name: 'k', prefix: 'p', tokenHash: 'h', scopes: '[]', createdAt: at };
		db.insert(apiKey)
			.values({ id: 'k1', ...key, createdBy: veli })
			.run();
		expect(invite(veli, { username: 'can', role: 'admin' }, db).ok).toBe(true);
		expect(setRole(ali, veli, 'viewer', db)).toEqual({ ok: true, username: 'veli' });
		expect(validateSession(token, db)).toBeNull();
		expect(db.select().from(apiKey).all()).toEqual([]);
		expect(listInvites(db)).toEqual([]);
	});

	it('is read with every request: its role counts at once', () => {
		const veli = add('veli');
		const { token } = createSession(veli, {}, db);
		db.update(user).set({ role: 'viewer' }).where(eq(user.id, veli)).run();
		expect(validateSession(token, db)?.user.role).toBe('viewer');
	});

	it('goes with its sessions, or loses only those', () => {
		const veli = add('veli');
		createSession(veli, {}, db);
		expect(endSessionsOf(ali, veli, db).ok).toBe(true);
		expect(db.select().from(session).all()).toEqual([]);
		createSession(veli, {}, db);
		expect(deleteAccount(ali, veli, db).ok).toBe(true);
		expect(db.select().from(session).all()).toEqual([]);
		expect(deleteAccount(ali, veli, db)).toEqual({ ok: false, why: 'gone' });
	});
});

// regression: the browser of a deleted administrator, or of one that may only look now, went on
// getting the alerts
it.each([
	['deleted', (id: number) => deleteAccount(ali, id, db)],
	['allowed to look only', (id: number) => setRole(ali, id, 'viewer', db)]
])('an account that is %s gets no more alerts in its browsers', (_, change) => {
	const veli = add('veli');
	const browser = (id: string, userId: number | null) => ({
		id,
		userId,
		endpoint: `https://fcm.googleapis.com/${id}`,
		p256dh: 'p',
		auth: 'a',
		createdAt: '2026-12-29T10:00:00.000Z'
	});
	// one from before subscriptions had an account may be veli's as well
	db.insert(pushSubscription)
		.values([browser('veli', veli), browser('old', null), browser('ali', ali)])
		.run();
	expect(change(veli).ok).toBe(true);
	expect(
		db
			.select()
			.from(pushSubscription)
			.all()
			.map((s) => s.id)
	).toEqual(['ali']);
});

it('one administrator always stays', () => {
	const veli = add('veli');
	expect(deleteAccount(ali, ali, db)).toEqual({ ok: false, why: 'self' });
	expect(setRole(ali, ali, 'viewer', db)).toEqual({ ok: false, why: 'self' });
	// each removes the other at the same moment: the second is no administrator any more
	expect(setRole(ali, veli, 'viewer', db).ok).toBe(true);
	expect(setRole(veli, ali, 'viewer', db)).toEqual({ ok: false, why: 'forbidden' });
	expect(deleteAccount(veli, ali, db)).toEqual({ ok: false, why: 'forbidden' });
	expect(invite(veli, { username: 'can', role: 'admin' }, db)).toMatchObject({ why: 'forbidden' });
});
