import { and, eq, lt } from 'drizzle-orm';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { getDb, type Db } from '../db/index.js';
import { loginAttempt, user } from '../db/schema.js';
import { networkOf } from '../security/network.js';
import { loginByIp, loginByUsername, longestBlock, reserveAll } from '../security/ratelimit.js';
import { burnVerify, needsRehash, hashPassword, verifyHash } from '../security/password.js';
import { signPayload, verifyPayload } from '../security/signed-cookie.js';
import { getUserById, getUserByUsername, type UserRow } from './users.js';
import { createSession, otherAddress } from './sessions.js';
import {
	clearSessionCookie,
	dropCookie,
	readSessionCookie,
	setCookie,
	setSessionCookie
} from './cookies.js';
import { audit } from '#lib/server/platform/audit.js';
import { BusyError } from '#lib/server/platform/busy.js';
import * as m from '#lib/paraglide/messages.js';
import type { Cookies } from '@sveltejs/kit';
import { getMaintenance } from '#lib/server/panel/maintenance-settings.js';

/** Short-lived signed cookie that carries a user between the password and the second-factor step. */
export const LOGIN_COOKIE = 'atc_login';
export const LOGIN_TTL_MS = 5 * 60 * 1000;

export type PasswordResult =
	| { ok: true; user: UserRow }
	/** `refused`: the address or the name is locked, the password was not looked at. */
	| { ok: false; lockedFor?: number; refused?: true };

/**
 * Written for an attempt under a name that is no account. What was typed is not kept: a password
 * typed into the wrong field would stay readable in the database and in every backup of it for as
 * long as the attempts are kept (audit 2026-12-23; the audit log had this already). No account can
 * have this name (USERNAME_RE).
 */
export const NOT_AN_ACCOUNT = '?';

function record(database: Db, ip: string, account: string | null, ok: boolean, now: number): void {
	database
		.insert(loginAttempt)
		.values({ at: new Date(now).toISOString(), ip, username: account ?? NOT_AN_ACCOUNT, ok })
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
	const own = longestBlock([[loginByIp, networkOf(ip)]], now);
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
	if (lockedFor > 0) return { ok: false, lockedFor, refused: true };
	const known = knownAddress(database, username, ip);
	const release = reserveAll([
		() => loginByIp.reserve(networkOf(ip), now),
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
		record(database, ip, row?.username ?? null, ok, now);
		if (!ok || !row || !current) {
			loginByIp.fail(networkOf(ip), now);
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
	setCookie(
		cookies,
		LOGIN_COOKIE,
		signPayload('login', { uid: row.id, v: row.authVersion, next }, LOGIN_TTL_MS),
		LOGIN_TTL_MS / 1000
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
	dropCookie(ctx.cookies, LOGIN_COOKIE);
	const before = readSessionCookie(ctx.cookies).token;
	// in one transaction: recover.mjs changes the account from another process
	const created = database.transaction(
		(tx) => {
			if (getUserById(row.id, tx)?.authVersion !== row.authVersion) return null;
			return createSession(
				row.id,
				{
					ip: ctx.ip,
					otherIp: otherAddress(before, row.id, ctx.ip, tx),
					userAgent: ctx.request.headers.get('user-agent') ?? undefined
				},
				tx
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
