import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, lt, ne } from 'drizzle-orm';
import { getDb, type Db } from '../db/index.js';
import { session, user } from '../db/schema.js';
import { getSetting, setSetting } from '../settings.js';
import { DEFAULT_SESSION_DAYS, SESSION_MAX, type SessionDays } from '#lib/session-lifetime.js';

export const SESSION_COOKIE = 'atc_session';
export const SESSION_TOUCH_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const NEVER = new Date('9999-12-31T00:00:00.000Z');

export const sessionDays = (database: Db = getDb()): SessionDays =>
	getSetting('session_days', database) ?? DEFAULT_SESSION_DAYS;

/** Sign-ins one user can have open at once. */
export const sessionMax = (database: Db = getDb()): number =>
	getSetting('session_max', database) ?? SESSION_MAX.default;

const expiryAfter = (from: number, days: SessionDays): Date =>
	days === 0 ? NEVER : new Date(from + days * DAY_MS);

/** Applies to the sessions that are open too, counted from their last use. */
export function setSessionDays(days: SessionDays, database: Db = getDb()): void {
	setSetting('session_days', days, database);
	for (const s of database.select().from(session).all())
		database
			.update(session)
			.set({ expiresAt: expiryAfter(Date.parse(s.lastSeenAt), days).toISOString() })
			.where(eq(session.id, s.id))
			.run();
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
}

export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export interface NewSession {
	token: string;
	expiresAt: Date;
}

/** Create a session; the sixth session of a user deletes the oldest ones. */
export function createSession(
	userId: number,
	meta: { ip?: string; userAgent?: string },
	database: Db = getDb(),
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
				userAgent: meta.userAgent?.slice(0, 300) ?? null
			})
			.run();
		const all = tx
			.select({ id: session.id })
			.from(session)
			.where(eq(session.userId, userId))
			.orderBy(asc(session.createdAt), asc(session.id))
			.all();
		for (const old of all.slice(0, Math.max(0, all.length - most))) {
			tx.delete(session).where(eq(session.id, old.id)).run();
		}
	});
	return { token, expiresAt };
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
	touch = true
): { user: SessionUser; session: SessionInfo; touched: boolean } | null {
	if (!token) return null;
	const id = hashToken(token);
	const row = database
		.select({
			s: session,
			u: { id: user.id, username: user.username, totpEnabled: user.totpEnabled }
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

export function pruneExpiredSessions(database: Db = getDb(), now = Date.now()): void {
	database
		.delete(session)
		.where(lt(session.expiresAt, new Date(now).toISOString()))
		.run();
}

/** Whether the sensitive-action guard is satisfied. Every session is opened with password and
 * TOTP, so a live session is enough: the panel never asks for a second code after sign-in
 * (decision 2026-12-14). `sudo_until` stays in the schema unused; migrations are forward-only. */
export function sudoActive(info: Pick<SessionInfo, 'sudoUntil'> | null | undefined): boolean {
	return !!info;
}

/** Short device label from a user agent, e.g. "Chrome · Linux". */
export function describeUserAgent(ua: string | null): { browser: string; os: string } | null {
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
						: 'browser';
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
						: 'os';
	return { browser, os };
}
