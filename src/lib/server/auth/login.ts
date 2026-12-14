import { eq, lt } from 'drizzle-orm';
import { getDb, type Db } from '../db/index.js';
import { loginAttempt, user } from '../db/schema.js';
import { loginByIp, loginByUsername, longestBlock } from '../security/ratelimit.js';
import { burnVerify, needsRehash, hashPassword, verifyHash } from '../security/password.js';
import { getUserByUsername, type UserRow } from './users.js';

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
	const lockedFor = longestBlock(
		[
			[loginByIp, ip],
			[loginByUsername, username]
		],
		now
	);
	if (lockedFor > 0) return { ok: false, lockedFor };

	const row = getUserByUsername(username, database);
	let ok = false;
	if (row) {
		ok = await verifyHash(row.passwordHash, password);
	} else {
		await burnVerify(password);
	}
	record(database, ip, username, ok, now);
	if (!ok || !row) {
		loginByIp.fail(ip, now);
		loginByUsername.fail(username, now);
		const after = longestBlock(
			[
				[loginByIp, ip],
				[loginByUsername, username]
			],
			now
		);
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

export function pruneLoginAttempts(database: Db = getDb(), now = Date.now()): void {
	const cutoff = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
	database.delete(loginAttempt).where(lt(loginAttempt.at, cutoff)).run();
}
