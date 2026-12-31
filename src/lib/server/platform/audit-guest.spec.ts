import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, sql } from 'drizzle-orm';
import { AUDIT_GUEST_ROWS_MAX, AUDIT_ROWS_MAX, audit, trimAudit } from './audit.js';
import {
	auditGuest,
	countGuest,
	flushGuests,
	forgetGuests,
	GUEST_LINES,
	GUEST_WINDOW_MS
} from './audit-guest.js';
import { keepNewest } from '#lib/server/db/chunked.js';
import { type Db } from '#lib/server/db/index.js';
import { auditLog } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';

let db: Db;
const lines = () =>
	db
		.select({ action: auditLog.action, ip: auditLog.ip, detail: auditLog.detail })
		.from(auditLog)
		.orderBy(asc(auditLog.id))
		.all()
		.map((r) => `${r.action} ${r.ip ?? '-'} ${r.detail ?? ''}`.trim());
const T0 = Date.parse('2026-12-24T10:00:00Z');

beforeEach(() => {
	db = testDb();
	forgetGuests();
});

// regression: every request to a locked sign-in wrote a line; the log grew without a bound
describe('lines that requests without a session cause', () => {
	it('are counted, not written, while their address is locked', () => {
		const before = db.$client.prepare('select total_changes() as n').get() as { n: number };
		for (let i = 0; i < 1000; i++) countGuest('auth.login.fail', '203.0.113.7', db, T0 + i);
		expect(lines()).toEqual([]);
		expect(db.$client.prepare('select total_changes() as n').get()).toEqual(before);
		// the quarter is over: one line says how many there were
		expect(flushGuests(T0 + GUEST_WINDOW_MS, db)).toBe(1);
		expect(lines()).toEqual([
			`auth.login.fail 203.0.113.7 {"count":1000,"since":"2026-12-24T10:00:00.000Z"}`
		]);
		expect(flushGuests(T0 + 2 * GUEST_WINDOW_MS, db)).toBe(0);
	});

	it('get a few lines for each address in a quarter of an hour, and one for the rest', () => {
		for (let i = 0; i < GUEST_LINES + 30; i++)
			auditGuest('unknown', 'auth.login.fail', { known: false }, '203.0.113.7', db, T0 + i);
		auditGuest('unknown', 'auth.login.fail', { known: false }, '203.0.113.8', db, T0);
		expect(lines()).toHaveLength(GUEST_LINES + 1);
		// a line that arrives after the quarter writes what was counted, and has its own again
		auditGuest('admin', 'auth.totp.fail', undefined, '203.0.113.7', db, T0 + GUEST_WINDOW_MS + 1);
		expect(lines().slice(GUEST_LINES + 1)).toEqual([
			`auth.login.fail 203.0.113.7 {"count":30,"since":"2026-12-24T10:00:00.000Z"}`,
			'auth.totp.fail 203.0.113.7'
		]);
	});

	// regression: with the clock set back, what was counted waited until it had caught up
	it('are written although the clock was set back', () => {
		flushGuests(T0, db);
		countGuest('auth.login.fail', '203.0.113.7', db, T0 + 1);
		const back = T0 - 86_400_000;
		auditGuest('unknown', 'auth.login.fail', undefined, '203.0.113.8', db, back);
		auditGuest('unknown', 'auth.login.fail', undefined, '203.0.113.8', db, back + GUEST_WINDOW_MS);
		expect(lines().some((l) => l.includes('203.0.113.7 {"count":1'))).toBe(true);
	});

	// regression: by the full address every address of one device's /64 had lines of its own
	it('takes the addresses of one /64 of IPv6 for one place', () => {
		for (let i = 0; i < GUEST_LINES + 30; i++)
			auditGuest('unknown', 'auth.login.fail', undefined, `2001:db8:1:2::${i + 1}`, db, T0 + i);
		expect(lines()).toHaveLength(GUEST_LINES);
		expect(flushGuests(T0 + GUEST_WINDOW_MS, db)).toBe(1);
		expect(lines().at(-1)).toBe(
			`auth.login.fail 2001:db8:1:2::/64 {"count":30,"since":"2026-12-24T10:00:00.000Z"}`
		);
	});

	it('writes what it counted when the panel stops', () => {
		countGuest('auth.login.fail', '203.0.113.7', db, T0);
		expect(flushGuests(T0 + 1000, db)).toBe(0);
		expect(flushGuests(T0 + 1000, db, true)).toBe(1);
		expect(lines()).toHaveLength(1);
	});
});

describe('the bound of the audit log', () => {
	it('keeps the newest lines of a table and removes the oldest', async () => {
		for (let i = 0; i < 25; i++) audit('admin', `a.${i}`, undefined, undefined, undefined, db);
		expect(await keepNewest(db, auditLog, 30)).toBe(0);
		expect(await keepNewest(db, auditLog, 10)).toBe(15);
		expect(lines()).toHaveLength(10);
		expect(lines()[0]).toBe('a.15 -');
		// lines went from the old end already: the span of the ids is still the number of lines
		expect(await trimAudit(db, 4)).toBe(6);
		expect(lines().map((l) => l.split(' ')[0])).toEqual(['a.21', 'a.22', 'a.23', 'a.24']);
		expect(await trimAudit(db, 4)).toBe(0);
		// regression: with holes between them the span of the ids is longer than the list, and lines
		// went although there were fewer than are kept
		db.run(sql`DELETE FROM audit_log WHERE action IN ('a.22', 'a.23')`);
		audit('admin', 'a.25', undefined, undefined, undefined, db);
		expect(await trimAudit(db, 3)).toBe(0);
		expect(await trimAudit(db, 2)).toBe(1);
	});

	// regression: under the one bound the lines anybody can cause pushed out what the
	// administrators did
	it('keeps fewer of the lines a request without a session causes, whatever else is there', async () => {
		audit('admin', 'sites.create', undefined, undefined, undefined, db);
		for (let i = 0; i < 12; i++)
			audit('unknown', 'auth.login.fail', undefined, { n: i }, undefined, db);
		audit('admin', 'sites.delete', undefined, undefined, undefined, db);
		for (let i = 0; i < 3; i++)
			audit('unknown', 'sites.password.fail', undefined, { n: i }, undefined, db);
		// a bound of 50: five of each such action stay, the newest ones
		expect(await trimAudit(db, 50)).toBe(7);
		expect(lines().map((l) => l.replace(' -', ''))).toEqual([
			'sites.create',
			...[7, 8, 9, 10, 11].map((n) => `auth.login.fail {"n":${n}}`),
			'sites.delete',
			...[0, 1, 2].map((n) => `sites.password.fail {"n":${n}}`)
		]);
		expect(await trimAudit(db, 50)).toBe(0);
	});

	it('is looked at as lines are written, the first one after a start too', async () => {
		expect(AUDIT_ROWS_MAX).toBeGreaterThanOrEqual(100_000);
		const fresh = testDb();
		// an earlier run left more than the bound of what a request without a session causes
		fresh.$client.exec(
			`with recursive n(i) as (select 1 union all select i + 1 from n where i < ${AUDIT_GUEST_ROWS_MAX + 5})
			insert into audit_log (at, actor, action) select 'x', 'a', 'auth.login.fail' from n`
		);
		audit('admin', 'first.after.start', undefined, undefined, undefined, fresh);
		const left = () => fresh.$client.prepare('select count(*) from audit_log').pluck().get();
		await vi.waitFor(() => expect(left()).toBe(AUDIT_GUEST_ROWS_MAX + 1));
	});
});
