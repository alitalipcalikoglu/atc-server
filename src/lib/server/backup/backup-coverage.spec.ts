import { getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { PANEL_PARTS } from '#lib/restore.js';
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
});
