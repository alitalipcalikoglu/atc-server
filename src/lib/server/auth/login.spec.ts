import { readFileSync } from 'node:fs';
import type { Cookies } from '@sveltejs/kit';
import * as OTPAuth from 'otpauth';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encryptSecret } from '../crypto.js';
import { generateTotpSecret } from '../security/totp.js';
import { type Db } from '../db/index.js';
import { loginAttempt, session, user } from '../db/schema.js';
import { BusyError } from '#lib/server/platform/busy.js';
import { getUserByUsername, nextAuthVersion, USERNAME_RE, verifySecondFactor } from './users.js';
import { hashPassword } from '../security/password.js';
import { loginByIp, loginByUsername } from '../security/ratelimit.js';
import {
	attemptPassword,
	completeLogin,
	NOT_AN_ACCOUNT,
	pendingLogin,
	setPendingLogin
} from './login.js';
import { renameUser } from './account.js';
import { recentEvents, testDb } from '#lib/server/db/db-testing.js';

const NOW = new Date().toISOString();
const PASSWORD = 'correct horse battery';
let db: Db;
beforeEach(async () => {
	db = testDb();
	const at = new Date().toISOString();
	db.insert(user)
		.values({
			username: 'admin',
			passwordHash: await hashPassword(PASSWORD),
			createdAt: at,
			updatedAt: at
		})
		.run();
});
afterEach(() => {
	loginByIp.clear();
	loginByUsername.clear();
});

const jar = () => {
	const kept = new Map<string, string>();
	return {
		get: (n: string) => kept.get(n),
		set: (n: string, v: string) => void kept.set(n, v),
		delete: (n: string) => void kept.delete(n)
	} as unknown as Cookies;
};
const admin = () => getUserByUsername('admin', db)!;
const request = new Request('http://panel');
/** The whole way in: the password, and the session after it. */
async function signIn(ip: string, name = 'admin') {
	const r = await attemptPassword(name, PASSWORD, ip, db);
	if (r.ok) completeLogin(r.user, { cookies: jar(), request, ip }, db);
	return r;
}

describe('the locks of the sign-in', () => {
	// regression: five wrong passwords from anywhere kept the only administrator out
	it('keeps a stranger from locking out an address the account signs in from', async () => {
		expect(await signIn('198.51.100.1')).toMatchObject({ ok: true });
		for (let i = 0; i < 5; i++) await attemptPassword('admin', 'wrong', `203.0.113.${i}`, db);
		expect(await attemptPassword('admin', PASSWORD, '198.51.100.1', db)).toMatchObject({
			ok: true
		});
	});

	// regression: a device on IPv6 has another address every day, and was no known one then
	it('knows an IPv6 network again by its /64', async () => {
		await signIn('2001:db8:1:2:a::1');
		for (let i = 0; i < 5; i++) await attemptPassword('admin', 'wrong', `203.0.113.${i}`, db);
		expect((await attemptPassword('admin', PASSWORD, '2001:db8:1:3:a::1', db)).ok).toBe(false);
		expect((await attemptPassword('admin', PASSWORD, '2001:db8:1:2:b::9', db)).ok).toBe(true);
	});

	// regression: attempts sent at once all passed the look at the lock before the first one had failed
	it('checks no more passwords at once than may still fail, by name and by address', async () => {
		const tally = async (ips: string[]) => {
			const all = await Promise.allSettled(ips.map((ip) => attemptPassword('admin', 'x', ip, db)));
			const refused = all.filter((r) => r.status === 'rejected');
			for (const r of refused) expect(r.reason).toBeInstanceOf(BusyError);
			return all.length - refused.length;
		};
		expect(await tally(Array.from({ length: 15 }, (_, i) => `203.0.113.${i}`))).toBe(5);
		expect(db.select().from(loginAttempt).all()).toHaveLength(5);
		loginByUsername.clear();
		// a known address is not held by the lock of the name, but by its own
		db.insert(loginAttempt)
			.values({ at: NOW, ip: '198.51.100.7', username: 'admin', ok: true })
			.run();
		expect(await tally(Array.from({ length: 15 }, () => '198.51.100.7'))).toBeLessThanOrEqual(10);
		// the places come back
		loginByIp.clear();
		loginByUsername.clear();
		expect((await attemptPassword('admin', PASSWORD, '203.0.113.99', db)).ok).toBe(true);
	});

	// regression: a password changed while its old one waited in line was still taken, and a new hash of
	// the old one could be written over it
	it('refuses a password that was changed while it was checked', async () => {
		const old = attemptPassword('admin', PASSWORD, '198.51.100.1', db);
		db.update(user).set({ passwordHash: 'other', authVersion: nextAuthVersion }).run();
		expect((await old).ok).toBe(false);
		expect(getUserByUsername('admin', db)?.passwordHash).toBe('other');
	});

	it('goes on locking the name for every other address', async () => {
		for (let i = 0; i < 5; i++) await attemptPassword('admin', 'wrong', `203.0.113.${i}`, db);
		const r = await attemptPassword('admin', PASSWORD, '198.51.100.9', db);
		expect(r.ok).toBe(false);
		expect((r as { lockedFor?: number }).lockedFor).toBeGreaterThan(0);
	});

	it('locks a known address that guesses itself', async () => {
		await signIn('198.51.100.1');
		for (let i = 0; i < 10; i++) await attemptPassword('admin', 'wrong', '198.51.100.1', db);
		expect((await attemptPassword('admin', PASSWORD, '198.51.100.1', db)).ok).toBe(false);
	}, 30_000);
});

// regression: the cookie between the password and the code named only the account, so a sign-in begun
// with the old password went on after it was changed
// regression: a name that is no account was kept as typed for thirty days, in the database and
// in every backup of it; a password typed into the wrong field among them
describe('what is kept of an attempt', () => {
	const kept = () =>
		db
			.select({ username: loginAttempt.username, ok: loginAttempt.ok })
			.from(loginAttempt)
			.all()
			.map((r) => `${r.username} ${r.ok ? 'ok' : 'failed'}`);

	it('is not the name that was typed when it is no account', async () => {
		await attemptPassword('hunter2-my-password', 'x', '203.0.113.5', db);
		await attemptPassword('admin', 'wrong', '203.0.113.5', db);
		await signIn('203.0.113.5');
		expect(kept()).toEqual([`${NOT_AN_ACCOUNT} failed`, 'admin failed', 'admin ok']);
		expect(JSON.stringify(db.select().from(loginAttempt).all())).not.toContain('hunter2');
		// no account can have the mark as its name
		expect(USERNAME_RE.test(NOT_AN_ACCOUNT)).toBe(false);
	});

	it('is cleared of such names in the rows that were there', () => {
		const at = new Date().toISOString();
		db.insert(loginAttempt)
			.values([
				{ at, ip: '203.0.113.5', username: 'hunter2-my-password', ok: false },
				{ at, ip: '203.0.113.5', username: 'admin', ok: false },
				{ at, ip: '203.0.113.5', username: 'admin', ok: true },
				// an account that was removed since: its sign-ins stay as they are
				{ at, ip: '203.0.113.5', username: 'gone', ok: true }
			])
			.run();
		db.$client.exec(readFileSync('drizzle/0057_login_names.sql', 'utf8'));
		expect(kept()).toEqual([`${NOT_AN_ACCOUNT} failed`, 'admin failed', 'admin ok', 'gone ok']);
	});

	it('is nothing at all while the address or the name is locked', async () => {
		for (let i = 0; i < 10; i++) await attemptPassword('admin', 'wrong', '203.0.113.5', db);
		const before = kept().length;
		const r = await attemptPassword('admin', 'wrong', '203.0.113.5', db);
		expect(r).toMatchObject({ ok: false, refused: true });
		expect(kept()).toHaveLength(before);
	});
});

describe('a sign-in under way when the account changes', () => {
	const change = () => db.update(user).set({ authVersion: nextAuthVersion }).run();

	it('ends at the pending cookie', () => {
		db.update(user).set({ totpEnabled: true }).run();
		const cookies = jar();
		setPendingLogin(cookies, admin(), '/apps');
		expect(pendingLogin(cookies, db)).toMatchObject({ row: { username: 'admin' }, next: '/apps' });
		change();
		expect(pendingLogin(cookies, db)).toBeNull();
	});

	// regression: a stranger who had the password signed in, and nobody heard of it
	it('is announced from a place never signed in from, and only from there', () => {
		const go = (ip: string) =>
			expect(completeLogin(admin(), { cookies: jar(), request, ip }, db)).toBe(true);
		const told = () => recentEvents(10, db).filter((e) => e.kind === 'account.signin').length;
		go('198.51.100.1');
		expect(told()).toBe(0);
		go('198.51.100.1');
		expect(told()).toBe(0);
		go('2001:db8:1:2::1');
		expect(told()).toBe(1);
		// the rest of an IPv6 address changes by itself
		go('2001:db8:1:2::99');
		expect(told()).toBe(1);
		// the place stays known after its sessions are gone
		db.delete(session).run();
		go('198.51.100.1');
		expect(told()).toBe(1);
	});

	// regression: after a new name nothing was known of the account: a stranger's sign-in was not told,
	// and a stranger's wrong passwords locked the owner out of an address that was always let in
	it('knows the places of an account that got another name', async () => {
		await signIn('198.51.100.1');
		// an account that had this name once
		db.insert(loginAttempt)
			.values({ at: NOW, ip: '203.0.113.50', username: 'ayse', ok: true })
			.run();
		expect(renameUser(admin().id, 'ayse', db)).toBeNull();
		db.delete(session).run();
		for (let i = 0; i < 5; i++) await attemptPassword('ayse', 'wrong', `203.0.113.${i}`, db);
		expect((await signIn('198.51.100.1', 'ayse')).ok).toBe(true);
		db.delete(session).run();
		loginByUsername.clear();
		const told = () => recentEvents(10, db).filter((e) => e.kind === 'account.signin').length;
		expect(told()).toBe(0);
		await signIn('203.0.113.50', 'ayse');
		expect(told()).toBe(1);
	});

	it('does not know a place by the password alone: the code of the account is still missing', async () => {
		await signIn('198.51.100.1');
		const row = admin();
		await attemptPassword('admin', PASSWORD, '203.0.113.9', db);
		completeLogin(row, { cookies: jar(), request, ip: '203.0.113.9' }, db);
		expect(recentEvents(10, db).filter((e) => e.kind === 'account.signin')).toHaveLength(1);
	});

	it('gets no session at the last step', () => {
		const row = admin();
		change();
		expect(completeLogin(row, { cookies: jar(), request, ip: '::1' }, db)).toBe(false);
		expect(db.select().from(session).all()).toEqual([]);
	});

	it('takes no code of a secret that was exchanged or switched off', async () => {
		const secret = generateTotpSecret();
		const set = (values: Partial<typeof user.$inferInsert>) => db.update(user).set(values).run();
		set({ totpEnabled: true, totpSecretEnc: encryptSecret(secret) });
		const row = admin();
		const now = Date.now();
		const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate({
			timestamp: now
		});
		set({ totpSecretEnc: encryptSecret(generateTotpSecret()) });
		expect(await verifySecondFactor(row, code, db, now)).toBeNull();
		set({ totpSecretEnc: row.totpSecretEnc, totpEnabled: false });
		expect(await verifySecondFactor(row, code, db, now)).toBeNull();
		set({ totpEnabled: true });
		expect(await verifySecondFactor(row, code, db, now)).toBe('totp');
	});
});
