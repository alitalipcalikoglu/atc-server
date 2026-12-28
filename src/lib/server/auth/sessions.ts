import { isIP } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, lte, ne } from 'drizzle-orm';
import { getDb, type Db, type DbOrTx } from '../db/index.js';
import { session, user } from '../db/schema.js';
import { networkOf, sameNetwork } from '../platform/network.js';
import { getSetting, setSetting } from '../settings.js';
import type { Role } from '#lib/access.js';
import { DEFAULT_SESSION_DAYS, SESSION_MAX, type SessionDays } from '#lib/session-lifetime.js';

export const SESSION_COOKIE = 'atc_session';
/**
 * Its name where the panel is opened over HTTPS. A browser takes a `__Host-` cookie only from the
 * HTTPS address itself, for that host alone and for all of it: no plain-http page of the same host
 * (a hosted app on another port, somebody on the network between) and no neighbouring subdomain
 * can put one in its place.
 */
export const HOST_SESSION_COOKIE = '__Host-atc_session';
export const sessionCookieName = (secure: boolean): string =>
	secure ? HOST_SESSION_COOKIE : SESSION_COOKIE;
export const SESSION_TOUCH_MS = 5 * 60 * 1000;

/**
 * A session opened before the panel learned the `__Host-` name still comes under the old one, once:
 * the answer moves it. One opened later never does (0059_host_cookie.sql keeps the moment).
 */
export function knewOldName(createdAt: string, database: Db = getDb()): boolean {
	const since = getSetting('host_cookie_since', database);
	return since !== undefined && createdAt < since;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NEVER = new Date('9999-12-31T00:00:00.000Z');

export const sessionDays = (database: DbOrTx = getDb()): SessionDays =>
	getSetting('session_days', database) ?? DEFAULT_SESSION_DAYS;

/** Sign-ins one user can have open at once. */
export const sessionMax = (database: DbOrTx = getDb()): number =>
	getSetting('session_max', database) ?? SESSION_MAX.default;

const expiryAfter = (from: number, days: SessionDays): Date =>
	days === 0 ? NEVER : new Date(from + days * DAY_MS);

/**
 * Applies to the sessions that are open too, counted from their last use. One that had ended goes
 * first: its row waits for the nightly clean-up, and a longer time opened it again.
 */
export function setSessionDays(days: SessionDays, database: Db = getDb(), now = Date.now()): void {
	database.transaction((tx) => {
		pruneExpiredSessions(tx, now);
		setSetting('session_days', days, tx);
		for (const s of tx.select().from(session).all())
			tx.update(session)
				.set({ expiresAt: expiryAfter(Date.parse(s.lastSeenAt), days).toISOString() })
				.where(eq(session.id, s.id))
				.run();
	});
}

/** Whether the session is still open; unlike `validateSession` this does not count as a use. */
export function sessionOpen(id: string, database: Db = getDb(), now = Date.now()): boolean {
	const row = database
		.select({ expiresAt: session.expiresAt })
		.from(session)
		.where(eq(session.id, id))
		.get();
	return !!row && Date.parse(row.expiresAt) > now;
}

/** Which of `ids` are still open, in one question (the streams of every signed-in page). */
export function sessionsOpen(
	ids: readonly string[],
	database: Db = getDb(),
	now = Date.now()
): Set<string> {
	if (ids.length === 0) return new Set();
	return new Set(
		database
			.select({ id: session.id, expiresAt: session.expiresAt })
			.from(session)
			.where(inArray(session.id, [...ids]))
			.all()
			.filter((row) => Date.parse(row.expiresAt) > now)
			.map((row) => row.id)
	);
}

export interface SessionInfo {
	id: string;
	createdAt: string;
	lastSeenAt: string;
	expiresAt: string;
	ip: string | null;
	userAgent: string | null;
	sudoUntil: string | null;
}

export interface SessionUser {
	id: number;
	username: string;
	totpEnabled: boolean;
	/** What the account may do (src/lib/access.ts), read with every request. */
	role: Role;
}

export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export interface NewSession {
	token: string;
	expiresAt: Date;
}

/**
 * Create a session; one too many ends those not used for the longest time, never the new one. It went
 * by the time of the sign-in: the browser used every day was signed out for one forgotten last week.
 */
export function createSession(
	userId: number,
	meta: { ip?: string; otherIp?: string; userAgent?: string },
	database: DbOrTx = getDb(),
	now = Date.now()
): NewSession {
	const token = randomBytes(32).toString('base64url');
	const expiresAt = expiryAfter(now, sessionDays(database));
	const most = sessionMax(database);
	database.transaction((tx) => {
		tx.insert(session)
			.values({
				id: hashToken(token),
				userId,
				createdAt: new Date(now).toISOString(),
				lastSeenAt: new Date(now).toISOString(),
				expiresAt: expiresAt.toISOString(),
				ip: meta.ip ?? null,
				otherIp: meta.otherIp ?? null,
				userAgent: meta.userAgent?.slice(0, 300) ?? null
			})
			.run();
		const all = tx
			.select({ id: session.id })
			.from(session)
			.where(and(eq(session.userId, userId), ne(session.id, hashToken(token))))
			.orderBy(asc(session.lastSeenAt), asc(session.createdAt), asc(session.id))
			.all();
		for (const old of all.slice(0, Math.max(0, all.length + 1 - most))) {
			tx.delete(session).where(eq(session.id, old.id)).run();
		}
	});
	return { token, expiresAt };
}

/** Whether a session counts at `address`; one whose address was never written down counts anywhere. */
const openedAt = (s: { ip: string | null; otherIp: string | null }, address: string): boolean =>
	!s.ip || [s.ip, s.otherIp].some((a) => a !== null && sameNetwork(a, address));

const kindOf = (address: string): number => isIP(networkOf(address).replace('/64', ''));

/**
 * A name with an IPv4 and an IPv6 address is asked over either, as the browser likes: over plain
 * http, where a session counts only at its address, each change led back to the sign-in page, right
 * after a sign-in too. Whoever signs in with the password while holding an open session of the same
 * account from the other kind of address has shown that both are theirs: the new session counts at
 * both. Never a second address of the same kind, and never without the password.
 */
export function otherAddress(
	token: string | undefined,
	userId: number,
	ip: string,
	database: DbOrTx = getDb(),
	now = Date.now()
): string | undefined {
	if (!token) return undefined;
	const row = database
		.select()
		.from(session)
		.where(eq(session.id, hashToken(token)))
		.get();
	if (!row?.ip || row.userId !== userId || Date.parse(row.expiresAt) <= now) return undefined;
	const known = sameNetwork(row.ip, ip) ? row.otherIp : row.ip;
	const kinds = [kindOf(ip), known ? kindOf(known) : 0];
	return known && !kinds.includes(0) && kinds[0] !== kinds[1] ? known : undefined;
}

/**
 * Resolve a cookie token. Slides `last_seen_at` at most once per 5 minutes; `touched` says that it
 * did, and the cookie has to follow.
 */
export function validateSession(
	token: string | undefined,
	database: Db = getDb(),
	now = Date.now(),
	/** False for a check that is no use of the panel. */
	touch = true,
	/**
	 * The address the request came from, on a panel that is opened over plain http: there the
	 * session counts only where it was opened. A browser sends a cookie to every port of a host,
	 * so an app hosted on the same address sees the cookie of an administrator who opens that app;
	 * from the app's own address, or from anybody it passed the cookie to, it
	 * opens nothing.
	 */
	boundTo?: string
): { user: SessionUser; session: SessionInfo; touched: boolean } | null {
	if (!token) return null;
	const id = hashToken(token);
	const row = database
		.select({
			s: session,
			u: {
				id: user.id,
				username: user.username,
				totpEnabled: user.totpEnabled,
				role: user.role
			}
		})
		.from(session)
		.innerJoin(user, eq(user.id, session.userId))
		.where(eq(session.id, id))
		.get();
	if (!row) return null;
	if (Date.parse(row.s.expiresAt) <= now) {
		database.delete(session).where(eq(session.id, id)).run();
		return null;
	}
	// kept, not removed: whoever shows the cookie from elsewhere must not be able to end the session
	if (boundTo !== undefined && !openedAt(row.s, boundTo)) return null;
	let info: SessionInfo = row.s;
	const touched = touch && now - Date.parse(row.s.lastSeenAt) >= SESSION_TOUCH_MS;
	if (touched) {
		info = {
			...row.s,
			lastSeenAt: new Date(now).toISOString(),
			expiresAt: expiryAfter(now, sessionDays(database)).toISOString()
		};
		database
			.update(session)
			.set({ lastSeenAt: info.lastSeenAt, expiresAt: info.expiresAt })
			.where(eq(session.id, id))
			.run();
	}
	return { user: row.u, session: info, touched };
}

/**
 * Whether `token` is an open session that was opened somewhere else than `address`: the sign-in
 * page then says why it is asked for again.
 */
export function openedElsewhere(
	token: string | undefined,
	address: string,
	database: Db = getDb(),
	now = Date.now()
): boolean {
	if (!token) return false;
	const row = database
		.select({ ip: session.ip, otherIp: session.otherIp, expiresAt: session.expiresAt })
		.from(session)
		.where(eq(session.id, hashToken(token)))
		.get();
	return !!row && Date.parse(row.expiresAt) > now && !openedAt(row, address);
}

/** Every session ends: the panel moved from plain http to HTTPS, where none of them was opened. */
export function endAllSessions(database: DbOrTx = getDb()): number {
	return database.delete(session).run().changes;
}

/**
 * At every start: a session opened over plain http does not go on over HTTPS. Its cookie travelled
 * in the clear and to every port of the address, and over HTTPS nothing binds it to an address
 * any more. Whichever way the panel got to HTTPS: its own page, the setup at the command line
 * (before: only the page ended them), a restored configuration. Answers how many ended.
 */
export function sessionsFollowScheme(secure: boolean, database: Db = getDb()): number {
	// written together: a stop between the two left the sessions open and nothing to end them by
	return database.transaction((tx) => {
		const before = getSetting('sessions_secure', tx);
		if (before === secure) return 0;
		setSetting('sessions_secure', secure, tx);
		return before === false && secure ? endAllSessions(tx) : 0;
	});
}

export function deleteSession(id: string, database: Db = getDb()): void {
	database.delete(session).where(eq(session.id, id)).run();
}

/** Delete one session of a user; returns false when it does not exist. */
export function revokeSession(userId: number, id: string, database: Db = getDb()): boolean {
	return (
		database
			.delete(session)
			.where(and(eq(session.userId, userId), eq(session.id, id)))
			.run().changes > 0
	);
}

export function revokeOtherSessions(
	userId: number,
	keepId: string,
	database: Db = getDb()
): number {
	return database
		.delete(session)
		.where(and(eq(session.userId, userId), ne(session.id, keepId)))
		.run().changes;
}

export function listSessions(userId: number, database: Db = getDb()): SessionInfo[] {
	return database
		.select()
		.from(session)
		.where(eq(session.userId, userId))
		.orderBy(desc(session.lastSeenAt))
		.all();
}

/** Sessions past their end, taken out each night; returns how many. They opened nothing any more. */
export function pruneExpiredSessions(database: DbOrTx = getDb(), now = Date.now()): number {
	return database
		.delete(session)
		.where(lte(session.expiresAt, new Date(now).toISOString()))
		.run().changes;
}

/** Whether the sensitive-action guard is satisfied. Every session is opened with password and
 * TOTP, so a live session is enough: the panel never asks for a second code after sign-in
 * (decision 2026-12-14). `sudo_until` stays in the schema unused; migrations are forward-only. */
export function sudoActive(info: Pick<SessionInfo, 'sudoUntil'> | null | undefined): boolean {
	return !!info;
}

/** Short device label from a user agent, e.g. "Chrome · Linux"; null when it names neither. */
export function describeUserAgent(ua: string | null): string | null {
	if (!ua) return null;
	const browser = /Edg\//.test(ua)
		? 'Edge'
		: /OPR\/|Opera/.test(ua)
			? 'Opera'
			: /Firefox\//.test(ua)
				? 'Firefox'
				: /Chrome\/|CriOS\//.test(ua)
					? 'Chrome'
					: /Safari\//.test(ua)
						? 'Safari'
						: null;
	const os = /Android/.test(ua)
		? 'Android'
		: /iPhone|iPad|iPod/.test(ua)
			? 'iOS'
			: /Windows/.test(ua)
				? 'Windows'
				: /Mac OS X|Macintosh/.test(ua)
					? 'macOS'
					: /Linux|X11/.test(ua)
						? 'Linux'
						: null;
	return [browser, os].filter(Boolean).join(' · ') || null;
}
