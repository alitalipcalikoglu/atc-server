import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, runMigrations, type Db } from '../db/index.js';
import { session, user } from '../db/schema.js';
import { setSetting } from '../settings.js';
import {
	createSession,
	describeUserAgent,
	hashToken,
	listSessions,
	revokeOtherSessions,
	SESSION_TOUCH_MS,
	sessionOpen,
	setSessionDays,
	sudoActive,
	validateSession
} from './sessions.js';

const DAY = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 30 * DAY;
let db: Db;
let userId: number;

beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db);
	const now = new Date().toISOString();
	userId = db
		.insert(user)
		.values({ username: 'admin', passwordHash: 'x', createdAt: now, updatedAt: now })
		.returning({ id: user.id })
		.get().id;
});

describe('sessions', () => {
	it('stores only the token hash and resolves the cookie token', () => {
		const { token } = createSession(userId, { ip: '1.2.3.4', userAgent: 'UA' }, db);
		const rows = db.select().from(session).all();
		expect(rows).toHaveLength(1);
		expect(rows[0].id).toBe(hashToken(token));
		expect(rows[0].id).not.toContain(token);
		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const found = validateSession(token, db);
		expect(found?.user.username).toBe('admin');
		expect(validateSession('bogus', db)).toBeNull();
		expect(validateSession(undefined, db)).toBeNull();
	});

	it('keeps at most five sessions and deletes the oldest', () => {
		const tokens: string[] = [];
		const t0 = Date.now();
		for (let i = 0; i < 6; i++) tokens.push(createSession(userId, {}, db, t0 + i * 1000).token);
		expect(listSessions(userId, db)).toHaveLength(5);
		expect(validateSession(tokens[0], db)).toBeNull();
		expect(validateSession(tokens[5], db)).not.toBeNull();
	});

	it('keeps as many sessions as the setting says', () => {
		const t0 = Date.now();
		setSetting('session_max', 2, db);
		for (let i = 0; i < 4; i++) createSession(userId, {}, db, t0 + i * 1000);
		expect(listSessions(userId, db)).toHaveLength(2);
		setSetting('session_max', 7, db);
		for (let i = 4; i < 10; i++) createSession(userId, {}, db, t0 + i * 1000);
		expect(listSessions(userId, db)).toHaveLength(7);
	});

	it('slides last_seen at most once per five minutes and extends expiry', () => {
		const t0 = Date.now();
		const { token } = createSession(userId, {}, db, t0);
		const first = validateSession(token, db, t0 + 60_000)!;
		expect(Date.parse(first.session.lastSeenAt)).toBe(t0);
		const later = validateSession(token, db, t0 + SESSION_TOUCH_MS + 1)!;
		expect(Date.parse(later.session.lastSeenAt)).toBe(t0 + SESSION_TOUCH_MS + 1);
		expect(Date.parse(later.session.expiresAt)).toBe(t0 + SESSION_TOUCH_MS + 1 + SESSION_TTL_MS);
		const again = validateSession(token, db, t0 + SESSION_TOUCH_MS + 2000)!;
		expect(again.session.lastSeenAt).toBe(later.session.lastSeenAt);
	});

	it('expires after 30 days without activity and removes the row', () => {
		const t0 = Date.now();
		const { token } = createSession(userId, {}, db, t0);
		expect(validateSession(token, db, t0 + SESSION_TTL_MS + 1)).toBeNull();
		expect(db.select().from(session).all()).toHaveLength(0);
	});

	it('ends after the chosen time, for the sessions that are open too', () => {
		const t0 = Date.now();
		const { token } = createSession(userId, {}, db, t0);
		setSessionDays(1, db);
		expect(sessionOpen(hashToken(token), db, t0 + DAY - 1000)).toBe(true);
		expect(sessionOpen(hashToken(token), db, t0 + DAY + 1000)).toBe(false);
		setSessionDays(0, db);
		const never = createSession(userId, {}, db, t0);
		for (const x of [token, never.token])
			expect(validateSession(x, db, t0 + 5000 * DAY)?.touched).toBe(true);
	});

	it('a check that is no use does not prolong the session', () => {
		const t0 = Date.now();
		const { token } = createSession(userId, {}, db, t0);
		const later = t0 + DAY;
		const seen = validateSession(token, db, later, false)!;
		expect(seen.touched).toBe(false);
		expect(Date.parse(seen.session.lastSeenAt)).toBe(t0);
		expect(validateSession(token, db, later)!.touched).toBe(true);
	});

	it('treats every live session as verified and asks for no second code', () => {
		const t0 = Date.now();
		const { token } = createSession(userId, {}, db, t0);
		expect(sudoActive(validateSession(token, db, t0)!.session)).toBe(true);
		expect(sudoActive(null)).toBe(false);
		expect(sudoActive(undefined)).toBe(false);
	});

	it('revokes every other session but keeps the current one', () => {
		const a = createSession(userId, {}, db);
		createSession(userId, {}, db);
		createSession(userId, {}, db);
		expect(revokeOtherSessions(userId, hashToken(a.token), db)).toBe(2);
		expect(listSessions(userId, db).map((s) => s.id)).toEqual([hashToken(a.token)]);
	});

	it('labels common user agents', () => {
		expect(
			describeUserAgent(
				'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36'
			)
		).toEqual({ browser: 'Chrome', os: 'Linux' });
		expect(describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/605.1')).toEqual({
			browser: 'Safari',
			os: 'iOS'
		});
		expect(describeUserAgent(null)).toBeNull();
	});
});
