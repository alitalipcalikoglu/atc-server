import { beforeEach, describe, expect, it } from 'vitest';
import { type Db } from '../db/index.js';
import { session, user } from '../db/schema.js';
import { setSetting } from '../settings.js';
import {
	createSession,
	describeUserAgent,
	endAllSessions,
	sessionDays,
	sessionsFollowScheme,
	hashToken,
	knewOldName,
	listSessions,
	openedElsewhere,
	otherAddress,
	pruneExpiredSessions,
	revokeOtherSessions,
	SESSION_TOUCH_MS,
	sessionCookieName,
	sessionsOpen,
	setSessionDays,
	sudoActive,
	validateSession
} from './sessions.js';
import { sameNetwork } from '../platform/network.js';
import { testDb } from '#lib/server/db/db-testing.js';

const DAY = 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 30 * DAY;
let db: Db;
let userId: number;

beforeEach(() => {
	db = testDb();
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

	// regression: the oldest sign-in went, although it was the browser in use
	it('ends the session unused for the longest time, not the one signed in first', () => {
		const t0 = Date.now();
		const tokens: string[] = [];
		for (let i = 0; i < 5; i++) tokens.push(createSession(userId, {}, db, t0 + i * 1000).token);
		const later = t0 + 10 * 60_000;
		expect(validateSession(tokens[0], db, later)?.touched).toBe(true);
		const fresh = createSession(userId, {}, db, later).token;
		const open = [...tokens, fresh].map((t) => validateSession(t, db, later) !== null);
		expect(open).toEqual([true, false, true, true, true, true]);
	});

	it('drops the sessions past their end and leaves the others', () => {
		const old = createSession(userId, {}, db, Date.now() - 2 * SESSION_TTL_MS);
		const live = createSession(userId, {}, db);
		expect(pruneExpiredSessions(db)).toBe(1);
		const left = db.select().from(session).all();
		expect(left.map((r) => r.id)).toEqual([hashToken(live.token)]);
		expect(left.map((r) => r.id)).not.toContain(hashToken(old.token));
		expect(pruneExpiredSessions(db)).toBe(0);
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
		expect(sessionsOpen([hashToken(token)], db, t0 + DAY - 1000).size).toBe(1);
		expect(sessionsOpen([hashToken(token)], db, t0 + DAY + 1000).size).toBe(0);
		// the same for many at once, as the open event streams are asked about
		expect([...sessionsOpen([hashToken(token), 'gone'], db, t0 + DAY - 1000)]).toEqual([
			hashToken(token)
		]);
		expect(sessionsOpen([hashToken(token)], db, t0 + DAY + 1000).size).toBe(0);
		expect(sessionsOpen([], db).size).toBe(0);
		setSessionDays(0, db);
		const never = createSession(userId, {}, db, t0);
		for (const x of [token, never.token])
			expect(validateSession(x, db, t0 + 5000 * DAY)?.touched).toBe(true);
	});

	// regression: a session past its end keeps its row until the night; a longer time opened it
	it('does not open an ended session again when the time gets longer', () => {
		const t0 = Date.now();
		setSessionDays(1, db, t0);
		const old = createSession(userId, {}, db, t0 - 2 * DAY);
		const live = createSession(userId, {}, db, t0);
		setSessionDays(30, db, t0);
		expect(validateSession(old.token, db, t0)).toBeNull();
		expect(listSessions(userId, db)).toHaveLength(1);
		expect(sessionsOpen([hashToken(live.token)], db, t0 + 29 * DAY).size).toBe(1);
	});

	it('changes the time and the sessions together or not at all', () => {
		const t0 = Date.now();
		setSessionDays(1, db, t0);
		createSession(userId, {}, db, t0);
		db.$client.exec(
			`create trigger no_update before update on session begin select raise(abort, 'stopped'); end`
		);
		expect(() => setSessionDays(30, db, t0)).toThrow();
		expect(sessionDays(db)).toBe(1);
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

	// regression: on a panel opened as http://IP the browser sends the session
	// cookie to every port of that address; an app hosted there saw it and could use the panel
	describe('on a panel over plain http', () => {
		it('counts only where it was opened', () => {
			const { token } = createSession(userId, { ip: '203.0.113.7' }, db);
			expect(validateSession(token, db, undefined, true, '203.0.113.7')?.user.username).toBe(
				'admin'
			);
			// the hosted app asking from the server itself, or whoever it gave the cookie to
			for (const elsewhere of ['127.0.0.1', '10.0.0.5', '203.0.113.8', '2001:db8::1', ''])
				expect(validateSession(token, db, undefined, true, elsewhere)).toBeNull();
			expect(openedElsewhere(token, '127.0.0.1', db)).toBe(true);
			expect(openedElsewhere(token, '203.0.113.7', db)).toBe(false);
			expect(openedElsewhere('bogus', '127.0.0.1', db)).toBe(false);
			expect(openedElsewhere(undefined, '127.0.0.1', db)).toBe(false);
			// refused, not ended: the one who shows it from elsewhere cannot sign the owner out
			expect(validateSession(token, db, undefined, true, '203.0.113.7')).not.toBeNull();
			// over HTTPS nobody else gets the cookie: the address is not asked about
			expect(validateSession(token, db)).not.toBeNull();
		});

		it('takes the same IPv4 address in either spelling and the same /64 of IPv6', () => {
			expect(sameNetwork('203.0.113.7', '::ffff:203.0.113.7')).toBe(true);
			expect(sameNetwork('203.0.113.7', '203.0.113.8')).toBe(false);
			// a device changes the second half of its IPv6 address by itself
			expect(sameNetwork('2001:db8:1:2:aaaa::1', '2001:db8:1:2:bbbb::9')).toBe(true);
			expect(sameNetwork('2001:db8:1:2::1', '2001:db8:1:3::1')).toBe(false);
			expect(sameNetwork('203.0.113.7', '2001:db8::1')).toBe(false);
			expect(sameNetwork('not an address', 'not an address')).toBe(false);
			const six = createSession(userId, { ip: '2001:db8:1:2:aaaa::1' }, db);
			expect(
				validateSession(six.token, db, undefined, true, '2001:db8:1:2:cccc::5')
			).not.toBeNull();
		});

		// regression: a name with an IPv4 and an IPv6 address was asked over both
		// in turn, and every change led back to the sign-in page, right after a sign-in too
		it('counts at both addresses of a browser that signed in at each', () => {
			const at = (token: string, ip: string) => validateSession(token, db, undefined, true, ip);
			const [four, six] = ['203.0.113.7', '2001:db8:1:2::1'];
			const first = createSession(userId, { ip: six }, db).token;
			expect(at(first, four)).toBeNull();
			const other = otherAddress(first, userId, four, db);
			expect(other).toBe(six);
			const second = createSession(userId, { ip: four, otherIp: other }, db).token;
			for (const ip of [four, six, '2001:db8:1:2::9']) expect(at(second, ip)).not.toBeNull();
			expect(openedElsewhere(second, six, db)).toBe(false);
			expect(at(second, '203.0.113.8')).toBeNull();
			// signed in again at either: both are kept
			expect(otherAddress(second, userId, four, db)).toBe(six);
			expect(otherAddress(second, userId, six, db)).toBe(four);
			// a second address of one kind, another account, no session, one that ended: nothing is kept
			expect(otherAddress(first, userId, '2001:db8:9:9::1', db)).toBeUndefined();
			expect(otherAddress(first, userId + 1, four, db)).toBeUndefined();
			expect(otherAddress('bogus', userId, four, db)).toBeUndefined();
			expect(otherAddress(undefined, userId, four, db)).toBeUndefined();
			expect(otherAddress(first, userId, four, db, Date.now() + 1000 * 86_400_000)).toBeUndefined();
		});

		it('a session whose address was never written down is not turned away', () => {
			const { token } = createSession(userId, {}, db);
			expect(validateSession(token, db, undefined, true, '203.0.113.7')).not.toBeNull();
			expect(openedElsewhere(token, '203.0.113.7', db)).toBe(false);
		});
	});

	it('knows the old cookie name only from sessions of before the new one', () => {
		// the update writes the moment down (0059_host_cookie.sql); every session here is later
		const { token } = createSession(userId, {}, db, Date.now() + 1000);
		const row = validateSession(token, db)!;
		expect(knewOldName(row.session.createdAt, db)).toBe(false);
		expect(knewOldName('2020-01-01T00:00:00.000Z', db)).toBe(true);
		expect(sessionCookieName(true)).toBe('__Host-atc_session');
		expect(sessionCookieName(false)).toBe('atc_session');
	});

	it('ends every session when the panel moves to HTTPS', () => {
		createSession(userId, {}, db);
		createSession(userId, {}, db);
		expect(endAllSessions(db)).toBe(2);
		expect(listSessions(userId, db)).toEqual([]);
	});

	// regression: only the panel's own page ended them; after `setup --ssl` at the command
	// line a cookie taken over plain http opened the panel over HTTPS, from anywhere
	it('ends the sessions of plain http at the first start over HTTPS, however it got there', () => {
		createSession(userId, {}, db);
		// the first start that looks: nothing is known of before, nothing ends
		expect(sessionsFollowScheme(false, db)).toBe(0);
		expect(sessionsFollowScheme(false, db)).toBe(0);
		expect(listSessions(userId, db)).toHaveLength(1);
		expect(sessionsFollowScheme(true, db)).toBe(1);
		expect(listSessions(userId, db)).toEqual([]);
		// over HTTPS from then on, and back to plain http, they stay
		createSession(userId, {}, db);
		expect(sessionsFollowScheme(true, db)).toBe(0);
		expect(sessionsFollowScheme(false, db)).toBe(0);
		expect(listSessions(userId, db)).toHaveLength(1);
	});

	// regression: the new state was written first; a stop before the sessions went left them open
	it('does not note HTTPS when the sessions could not be ended', () => {
		createSession(userId, {}, db);
		sessionsFollowScheme(false, db);
		db.$client.exec(
			`create trigger no_delete before delete on session begin select raise(abort, 'stopped'); end`
		);
		expect(() => sessionsFollowScheme(true, db)).toThrow();
		db.$client.exec('drop trigger no_delete');
		expect(sessionsFollowScheme(true, db)).toBe(1);
	});

	it('labels common user agents', () => {
		expect(
			describeUserAgent(
				'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36'
			)
		).toBe('Chrome · Linux');
		expect(describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/605.1')).toBe(
			'Safari · iOS'
		);
		// regression: a program was listed as "browser · os"
		expect(describeUserAgent('curl/8.5.0')).toBeNull();
		expect(describeUserAgent('node (linux) Firefox/130')).toBe('Firefox');
		expect(describeUserAgent(null)).toBeNull();
	});
});
