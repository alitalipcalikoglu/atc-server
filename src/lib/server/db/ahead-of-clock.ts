// Rows dated ahead of the clock. A server that started with a wrong hardware clock (a year ahead,
// until the time service corrected it) writes samples and their sums under that date. Every
// summariser goes on from its newest sum: with one of those in the table nothing was summed until
// the clock reached that date, the samples in between were pruned unsummed, and the charts stayed
// empty with no word about it (audit 2026-12-23). The three summarisers (metrics, usage, uptime)
// read their newest sum through here.
import { gt, type AnyColumn } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { log } from '#lib/server/log.js';
import type { Db } from './index.js';

/**
 * The date of the newest sum, as `newest` reads it, once nothing in `dated` lies more than `slackMs`
 * ahead of `now`. Rows ahead of that are no measurement of anything: they are removed, samples and
 * sums alike, and that is written down. In the usual case this costs nothing but the one read the
 * summariser made anyway.
 */
export function newestBehindClock(
	db: Db,
	what: string,
	newest: () => string | undefined,
	dated: readonly { table: SQLiteTable; at: AnyColumn }[],
	now: number,
	slackMs: number
): string | undefined {
	const last = newest();
	if (last === undefined || !(Date.parse(last) > now + slackMs)) return last;
	const limit = new Date(now + slackMs).toISOString();
	let removed = 0;
	for (const { table, at } of dated) removed += db.delete(table).where(gt(at, limit)).run().changes;
	log.warn(
		{ what, removed, newest: last, now: new Date(now).toISOString() },
		'rows dated ahead of the clock removed: the clock of the server was ahead when they were written'
	);
	return newest();
}
