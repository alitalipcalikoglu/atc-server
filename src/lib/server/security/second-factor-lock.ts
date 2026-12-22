// Wrong codes of one account at sign-in over a day. Five every five minutes for ever is some 1400
// guesses a day at a six-digit code for somebody who has the password; this stops at twenty and
// waits twelve hours. A right code clears it. Kept in the database: in memory every restart and
// every update of the panel gave twenty new guesses (review).
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Db } from '#lib/server/db/index.js';
import { secondFactorLock } from '#lib/server/db/schema.js';

export const DAY_LIMIT = 20;
export const DAY_WINDOW_MS = 24 * 3600_000;
export const DAY_LOCK_MS = 12 * 3600_000;

const times = z.array(z.number());

/** Seconds the account waits before another code is looked at, or 0. */
export function secondFactorWait(userId: number, db: Db = getDb(), now = Date.now()): number {
	const row = db.select().from(secondFactorLock).where(eq(secondFactorLock.userId, userId)).get();
	if (!row?.lockedUntil) return 0;
	return Math.max(0, Math.ceil((Date.parse(row.lockedUntil) - now) / 1000));
}

const recent = (failedAt: string | undefined, now: number): number[] =>
	times.parse(JSON.parse(failedAt ?? '[]')).filter((t) => t > now - DAY_WINDOW_MS);

const pending = new Map<number, number>();
/** One attempt let in, as `RateLimiter.reserve`: never more at once than may still fail today. */
export function reserveSecondFactor(
	userId: number,
	db: Db = getDb(),
	now = Date.now()
): (() => void) | null {
	if (secondFactorWait(userId, db, now) > 0) return null;
	const row = db.select().from(secondFactorLock).where(eq(secondFactorLock.userId, userId)).get();
	const under = pending.get(userId) ?? 0;
	if (recent(row?.failedAt, now).length + under >= DAY_LIMIT) return null;
	pending.set(userId, under + 1);
	let done = false;
	return () => {
		if (done) return;
		done = true;
		const left = pending.get(userId)! - 1;
		if (left > 0) pending.set(userId, left);
		else pending.delete(userId);
	};
}

/** Notes a wrong code; the one that reaches the limit locks the account's codes. */
export function countSecondFactor(userId: number, db: Db = getDb(), now = Date.now()): void {
	db.transaction((tx) => {
		const row = tx.select().from(secondFactorLock).where(eq(secondFactorLock.userId, userId)).get();
		const failed = [...recent(row?.failedAt, now), now];
		const locked = failed.length >= DAY_LIMIT;
		const values = {
			failedAt: JSON.stringify(locked ? [] : failed),
			lockedUntil: locked ? new Date(now + DAY_LOCK_MS).toISOString() : null
		};
		tx.insert(secondFactorLock)
			.values({ userId, ...values })
			.onConflictDoUpdate({ target: secondFactorLock.userId, set: values })
			.run();
	});
}

/** A right code, or two-step sign-in set up or switched off: the count starts over. */
export function clearSecondFactor(userId: number, db: Db = getDb()): void {
	db.delete(secondFactorLock).where(eq(secondFactorLock.userId, userId)).run();
}
