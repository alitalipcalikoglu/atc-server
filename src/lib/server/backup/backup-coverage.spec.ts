import { getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { PANEL_PARTS, RESTORE_AFTER } from '#lib/restore.js';
import * as schema from '#lib/server/db/schema.js';
import { UNFINISHED_SETTINGS } from '../../../../scripts/lib/unfinished-work.mjs';
import { SETTING_COVERAGE, TABLE_COVERAGE } from './backup-coverage.js';
import { PARTS } from './restore-panel-parts.js';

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

	// regression: the passed headers of the web server and the target of the audit log were in no part,
	// on no list and in no document: a server that was moved lost them without a word
	it('has every setting where its place says it is', () => {
		const of = (place: string) =>
			Object.entries(SETTING_COVERAGE)
				.flatMap(([key, p]) => (p === place ? [key] : []))
				.sort();
		expect(of('part')).toEqual(
			Object.values(PARTS)
				.flatMap((p) => p.settings)
				.sort()
		);
		expect(of('unfinished')).toEqual([...UNFINISHED_SETTINGS].sort());
	});
});
