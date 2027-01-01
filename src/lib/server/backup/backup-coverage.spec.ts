import { getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { PANEL_PARTS, RESTORE_AFTER } from '#lib/restore.js';
import * as schema from '#lib/server/db/schema.js';
import { TABLE_COVERAGE } from './backup-coverage.js';

describe('backup coverage', () => {
	// a new feature with a table decides how its records come back (src/lib/server/backup/backup-coverage.ts)
	it('places every table of the panel database', () => {
		const tables = Object.values(schema)
			.filter((v) => is(v, SQLiteTable))
			.map((t): string => getTableName(t))
			.sort();
		expect(tables.filter((t) => !(t in TABLE_COVERAGE))).toEqual([]);
		expect(Object.keys(TABLE_COVERAGE).filter((t) => !tables.includes(t))).toEqual([]);
		for (const c of Object.values(TABLE_COVERAGE))
			if (c.kind === 'part') expect(PANEL_PARTS as readonly string[]).toContain(c.part);
	});

	// regression: the page listed what does not come back by hand, and the tables of the backup
	// service, of other servers and of kept store data were not on it
	it('has a line of the page for every table no restore of the panel brings back', () => {
		const whole = Object.values(TABLE_COVERAGE).flatMap((c) =>
			c.kind === 'whole' ? [c.after] : []
		);
		expect(whole.length).toBeGreaterThan(5);
		for (const after of whole) expect(RESTORE_AFTER).toContain(after);
		for (const table of ['depot_client', 'remote_server', 'store_kept'])
			expect(TABLE_COVERAGE[table]).toEqual({ kind: 'whole', after: 'depot' });
	});
});
