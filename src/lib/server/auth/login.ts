import { newPlace, SIGNED_IN, tellSignIn } from '#lib/server/auth/account-notices.js';
import { and, eq } from 'drizzle-orm';
import { getDb, type Db } from '../db/index.js';
import { loginAttempt, user } from '../db/schema.js';
import { networkOf } from '../platform/network.js';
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
 * long as the attempts are kept (before: the audit log had this already). No account can
 * have this name (USERNAME_RE).
 */
export const NOT_AN_ACCOUNT = '?';

function recordAttempt(
	database: Db,
	ip: string,
	account: string | null,
	ok: boolean,
	now: number
): void {
	database
		.insert(loginAttempt)
		.values({ at: new Date(now).toISOString(), ip, username: account ?? NOT_AN_ACCOUNT, ok })
		.run();
}

/**
 * Whether this account was signed in to from this place before (kept as long as the attempts are):
 * by network, as the limits count. A device on IPv6 changes its own address every day, and its owner
 * was kept out by the lock that a stranger set off.
 */
function knownAddress(database: Db, username: string, ip: string): boolean {
	const place = networkOf(ip);
	return database
		.selectDistinct({ ip: loginAttempt.ip })
		.from(loginAttempt)
		.where(and(eq(loginAttempt.username, username.slice(0, 64)), eq(loginAttempt.ok, true)))
		.all()
		.some((r) => networkOf(r.ip) === place);
}

/**
 * The locks an attempt runs into. The one of the username stops guessing from many addresses, and
 * anybody who knows the name can set it off; so it does not hold where the account was signed in to
 * before, or a stranger could keep the administrator out. The one of the address always holds.
 */
function blockedFor(database: Db, username: string, ip: string): number {
	const own = longestBlock([[loginByIp, networkOf(ip)]]);
	const name = longestBlock([[loginByUsername, username]]);
	return name > own && !knownAddress(database, username, ip) ? name : own;
}

/**
 * Check a username and password with identical timing for unknown users, rate limits per IP and
 * per username, and a trail of what failed in `login_attempt` (`completeLogin` writes what did not). Every attempt holds a place in its limits
 * while its hash waits and runs; with none left it is refused as busy, not checked and not counted.
 */
export async function attemptPassword(
	username: string,
	password: string,
	ip: string,
	database: Db = getDb(),
	now = Date.now()
): Promise<PasswordResult> {
	const lockedFor = blockedFor(database, username, ip);
	if (lockedFor > 0) return { ok: false, lockedFor, refused: true };
	const known = knownAddress(database, username, ip);
	const release = reserveAll([
		() => loginByIp.reserve(networkOf(ip)),
		// as the lock of the name: strangers do not take the places of an address the account knows
		...(known ? [] : [() => loginByUsername.reserve(username)])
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
		if (!ok || !row || !current) {
			recordAttempt(database, ip, row?.username ?? null, false, now);
			loginByIp.fail(networkOf(ip));
			loginByUsername.fail(username);
			const after = blockedFor(database, username, ip);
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
 * was changed since. Before: the old password stayed good for the five minutes of the cookie.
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
	const elsewhere = newPlace(row, ctx.ip, database);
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
	// a place is known from the sign-in on, with a password or a passkey; the right password alone,
	// without the code that belongs to it, makes none known
	recordAttempt(database, ctx.ip, row.username, true, Date.now());
	audit(row.username, SIGNED_IN, undefined, undefined, ctx.ip, database);
	if (elsewhere) tellSignIn(row.username, ctx.ip, ctx.request.headers.get('user-agent'), database);
	return true;
}
