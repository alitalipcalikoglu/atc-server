import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, lt, ne } from 'drizzle-orm';
import { getDb, type Db } from '../db/index.js';
import { session, user } from '../db/schema.js';

export const SESSION_COOKIE = 'atc_session';
export const SESSION_MAX_PER_USER = 5;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_TOUCH_MS = 5 * 60 * 1000;
export const SUDO_TTL_MS = 10 * 60 * 1000;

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
	const expiresAt = new Date(now + SESSION_TTL_MS);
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
		for (const old of all.slice(0, Math.max(0, all.length - SESSION_MAX_PER_USER))) {
			tx.delete(session).where(eq(session.id, old.id)).run();
		}
	});
	return { token, expiresAt };
}

/** Resolve a cookie token. Slides `last_seen_at` at most once per 5 minutes. */
export function validateSession(
	token: string | undefined,
	database: Db = getDb(),
	now = Date.now()
): { user: SessionUser; session: SessionInfo } | null {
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
	if (now - Date.parse(row.s.lastSeenAt) >= SESSION_TOUCH_MS) {
		info = {
			...row.s,
			lastSeenAt: new Date(now).toISOString(),
			expiresAt: new Date(now + SESSION_TTL_MS).toISOString()
		};
		database
			.update(session)
			.set({ lastSeenAt: info.lastSeenAt, expiresAt: info.expiresAt })
			.where(eq(session.id, id))
			.run();
	}
	return { user: row.u, session: info };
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

export function grantSudo(id: string, database: Db = getDb(), now = Date.now()): string {
	const until = new Date(now + SUDO_TTL_MS).toISOString();
	database.update(session).set({ sudoUntil: until }).where(eq(session.id, id)).run();
	return until;
}

export function sudoActive(
	info: Pick<SessionInfo, 'sudoUntil'> | null | undefined,
	now = Date.now()
) {
	return !!info?.sudoUntil && Date.parse(info.sudoUntil) > now;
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
