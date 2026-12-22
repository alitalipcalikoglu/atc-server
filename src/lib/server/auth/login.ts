import { and, eq, lt } from 'drizzle-orm';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { getDb, type Db } from '../db/index.js';
import { loginAttempt, user } from '../db/schema.js';
import { loginByIp, loginByUsername, longestBlock, reserveAll } from '../security/ratelimit.js';
import { burnVerify, needsRehash, hashPassword, verifyHash } from '../security/password.js';
import { signPayload, verifyPayload } from '../security/signed-cookie.js';
import { getUserById, getUserByUsername, type UserRow } from './users.js';
import { createSession } from './sessions.js';
import { clearSessionCookie, cookieOptions, setSessionCookie } from './cookies.js';
import { audit } from '../audit.js';
import { BusyError } from '#lib/server/busy.js';
import * as m from '#lib/paraglide/messages.js';
import type { Cookies } from '@sveltejs/kit';
import { getMaintenance } from '#lib/server/maintenance-settings.js';

/** Short-lived signed cookie that carries a user between the password and the second-factor step. */
export const LOGIN_COOKIE = 'atc_login';
export const LOGIN_TTL_MS = 5 * 60 * 1000;

export type PasswordResult = { ok: true; user: UserRow } | { ok: false; lockedFor?: number };

function record(database: Db, ip: string, username: string, ok: boolean, now = Date.now()): void {
	database
		.insert(loginAttempt)
		.values({ at: new Date(now).toISOString(), ip, username: username.slice(0, 64), ok })
		.run();
}

/** Whether this account was signed in to from the address before (kept as long as the attempts are). */
function knownAddress(database: Db, username: string, ip: string): boolean {
	return (
		database
			.select({ id: loginAttempt.id })
			.from(loginAttempt)
			.where(
				and(
					eq(loginAttempt.ip, ip),
					eq(loginAttempt.username, username.slice(0, 64)),
					eq(loginAttempt.ok, true)
				)
			)
			.limit(1)
			.get() !== undefined
	);
}

/**
 * The locks an attempt runs into. The one of the username stops guessing from many addresses, and
 * anybody who knows the name can set it off; so it does not hold where the account was signed in to
 * before, or a stranger could keep the administrator out. The one of the address always holds.
 */
function blockedFor(database: Db, username: string, ip: string, now: number): number {
	const own = longestBlock([[loginByIp, ip]], now);
	const name = longestBlock([[loginByUsername, username]], now);
	return name > own && !knownAddress(database, username, ip) ? name : own;
}

/**
 * Check a username and password with identical timing for unknown users, rate limits per IP and
 * per username, and an audit trail in `login_attempt`. Every attempt holds a place in its limits
 * while its hash waits and runs; with none left it is refused as busy, not checked and not counted.
 */
export async function attemptPassword(
	username: string,
	password: string,
	ip: string,
	database: Db = getDb(),
	now = Date.now()
): Promise<PasswordResult> {
	const lockedFor = blockedFor(database, username, ip, now);
	if (lockedFor > 0) return { ok: false, lockedFor };
	const known = knownAddress(database, username, ip);
	const release = reserveAll([
		() => loginByIp.reserve(ip, now),
		// as the lock of the name: strangers do not take the places of an address the account knows
		...(known ? [] : [() => loginByUsername.reserve(username, now)])
	]);
	if (!release) throw new BusyError(m.auth_busy());
	try {
		const row = getUserByUsername(username, database);
		let ok = false;
		if (row) ok = await verifyHash(row.passwordHash, password, { first: known });
		else await burnVerify(password);
		// the account as it is now: the password may have been changed while the hash was in line
		const current = row && getUserByUsername(username, database);
		if (current?.id !== row?.id || current?.authVersion !== row?.authVersion) ok = false;
		record(database, ip, username, ok, now);
		if (!ok || !row || !current) {
			loginByIp.fail(ip, now);
			loginByUsername.fail(username, now);
			const after = blockedFor(database, username, ip, now);
			return { ok: false, lockedFor: after > 0 ? after : undefined };
		}
		loginByUsername.reset(username);
		if (needsRehash(row.passwordHash)) {
			const passwordHash = await hashPassword(password);
			// never over a password that was changed meanwhile
			database
				.update(user)
				.set({ passwordHash })
				.where(and(eq(user.id, row.id), eq(user.passwordHash, row.passwordHash)))
				.run();
		}
		return { ok: true, user: current };
	} finally {
		release();
	}
}

/** Removes attempts older than `days` (the maintenance setting unless given). */
export function pruneLoginAttempts(
	database: Db = getDb(),
	now = Date.now(),
	days = getMaintenance(database).loginAttemptsDays
): Promise<number> {
	const cutoff = new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
	return deleteInChunks(database, loginAttempt, lt(loginAttempt.at, cutoff));
}

/** A sign-in whose password was right and whose second factor is still to come. */
export function setPendingLogin(cookies: Cookies, row: UserRow, next: string): void {
	cookies.set(
		LOGIN_COOKIE,
		signPayload('login', { uid: row.id, v: row.authVersion, next }, LOGIN_TTL_MS),
		cookieOptions(LOGIN_TTL_MS / 1000)
	);
}

/**
 * The account of a pending sign-in, or null when there is none or the password or two-step sign-in
 * was changed since. Review: the old password stayed good for the five minutes of the cookie.
 */
export function pendingLogin(
	cookies: Pick<Cookies, 'get'>,
	database: Db = getDb()
): { row: UserRow; next: string } | null {
	const state = verifyPayload<{ uid: number; v: number; next: string }>(
		'login',
		cookies.get(LOGIN_COOKIE)
	);
	if (typeof state?.uid !== 'number') return null;
	const row = getUserById(state.uid, database);
	return row?.totpEnabled && row.authVersion === state.v ? { row, next: state.next } : null;
}

/**
 * The last step of a sign-in, after the password and (when enabled) the second factor passed:
 * a fresh session replaces any old cookie, the pending-login cookie goes, the audit trail notes it.
 * False, and no session, when the password or two-step sign-in changed since `row` was read.
 */
export function completeLogin(
	row: Pick<UserRow, 'id' | 'username' | 'authVersion'>,
	ctx: { cookies: Cookies; request: Request; ip: string },
	database: Db = getDb()
): boolean {
	ctx.cookies.delete(LOGIN_COOKIE, { path: '/' });
	// in one transaction: recover.mjs changes the account from another process
	const created = database.transaction(
		(tx) => {
			if (getUserById(row.id, tx as unknown as Db)?.authVersion !== row.authVersion) return null;
			return createSession(
				row.id,
				{ ip: ctx.ip, userAgent: ctx.request.headers.get('user-agent') ?? undefined },
				tx as unknown as Db
			);
		},
		{ behavior: 'immediate' }
	);
	if (!created) return false;
	clearSessionCookie(ctx.cookies);
	setSessionCookie(ctx.cookies, created.token, created.expiresAt);
	audit(row.username, 'auth.login.ok', undefined, undefined, ctx.ip);
	return true;
}
