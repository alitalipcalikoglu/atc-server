import { and, eq, lt } from 'drizzle-orm';
import { deleteInChunks } from '#lib/server/db/chunked.js';
import { getDb, type Db } from '../db/index.js';
import { loginAttempt, user } from '../db/schema.js';
import { loginByIp, loginByUsername, longestBlock } from '../security/ratelimit.js';
import { burnVerify, needsRehash, hashPassword, verifyHash } from '../security/password.js';
import { getUserByUsername, type UserRow } from './users.js';
import { createSession } from './sessions.js';
import { clearSessionCookie, setSessionCookie } from './cookies.js';
import { audit } from '../audit.js';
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
 * per username, and an audit trail in `login_attempt`.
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

	const row = getUserByUsername(username, database);
	let ok = false;
	if (row) {
		ok = await verifyHash(row.passwordHash, password, {
			first: knownAddress(database, username, ip)
		});
	} else {
		await burnVerify(password);
	}
	record(database, ip, username, ok, now);
	if (!ok || !row) {
		loginByIp.fail(ip, now);
		loginByUsername.fail(username, now);
		const after = blockedFor(database, username, ip, now);
		return { ok: false, lockedFor: after > 0 ? after : undefined };
	}
	loginByUsername.reset(username);
	if (needsRehash(row.passwordHash)) {
		database
			.update(user)
			.set({ passwordHash: await hashPassword(password) })
			.where(eq(user.id, row.id))
			.run();
	}
	return { ok: true, user: row };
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

/**
 * The last step of a sign-in, after the password and (when enabled) the second factor passed:
 * a fresh session replaces any old cookie, the pending-login cookie goes, the audit trail notes it.
 */
export function completeLogin(
	row: Pick<UserRow, 'id' | 'username'>,
	ctx: { cookies: Cookies; request: Request; ip: string }
): void {
	const created = createSession(row.id, {
		ip: ctx.ip,
		userAgent: ctx.request.headers.get('user-agent') ?? undefined
	});
	clearSessionCookie(ctx.cookies);
	setSessionCookie(ctx.cookies, created.token, created.expiresAt);
	ctx.cookies.delete(LOGIN_COOKIE, { path: '/' });
	audit(row.username, 'auth.login.ok', undefined, undefined, ctx.ip);
}
