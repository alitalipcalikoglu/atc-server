import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb, runMigrations } from './index.js';

/**
 * Columns that point at a row of another table without an index of their own, each with why that
 * is right. Anything else that points at a parent needs an index that starts with it.
 */
const WITHOUT: Record<string, string> = {
	'db_standby.server_id': 'a handful of copies, and a server is removed once in years',
	'db_standby.witness_id': 'a handful of copies, and a server is removed once in years',
	'task.app_id': 'a handful of tasks per server: read whole faster than through an index',
	'user_invite.created_by': 'at most fifty invitations, and each ends after three days',
	'api_key.created_by': 'a handful of keys, and an administrator is removed once in years',
	'push_subscription.user_id': 'a few browsers per administrator, who is removed once in years'
};

// regression: removing a parent row makes SQLite look for its children. Without an index on
// the child's column that is a read of the whole child table for every parent removed: the nightly
// prune of events read the notification outbox once per event and held the panel for seconds
describe('columns that point at a parent row', () => {
	const db = createDb(':memory:');
	runMigrations(db);
	const rows = <T>(q: string): T[] => db.all<T>(sql.raw(q));
	const tables = rows<{ name: string }>(
		"select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'"
	).map((t) => t.name);
	const pointing = tables.flatMap((table) => {
		const first = new Set<string>();
		for (const ix of rows<{ name: string }>(`pragma index_list("${table}")`)) {
			const [column] = rows<{ name: string }>(`pragma index_info("${ix.name}")`);
			if (column) first.add(column.name);
		}
		for (const c of rows<{ name: string; pk: number }>(`pragma table_info("${table}")`))
			if (c.pk === 1) first.add(c.name);
		return rows<{ from: string }>(`pragma foreign_key_list("${table}")`).map((fk) => ({
			column: `${table}.${fk.from}`,
			indexed: first.has(fk.from)
		}));
	});

	it('finds the tables and what points where', () => {
		expect(tables.length).toBeGreaterThan(40);
		expect(pointing.length).toBeGreaterThanOrEqual(15);
		expect(pointing.map((p) => p.column)).toContain('notification_outbox.event_id');
	});

	it('each start an index, or are listed with the reason why not', () => {
		expect(
			pointing.filter((p) => !p.indexed && !(p.column in WITHOUT)).map((p) => p.column)
		).toEqual([]);
	});

	it('are not listed as exceptions once they have an index, or once they are gone', () => {
		const bare = pointing.filter((p) => !p.indexed).map((p) => p.column);
		expect(Object.keys(WITHOUT).filter((column) => !bare.includes(column))).toEqual([]);
	});
});
