import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb, runMigrations } from './index.js';

// audit 2026-12-23: lists that grow with the server's age were read by a walk over the whole table,
// or sorted again after the read. The plans of those queries, as SQLite makes them on a database
// built from the migrations: each one names where the query lives.
const LISTS: Record<string, string> = {
	// audit-view.ts: one person's lines, newest first
	'the audit log of one person':
		"select id from audit_log where actor = 'a' order by at desc, id desc limit 50",
	// audit-view.ts: the whole log, newest first
	'the audit log': 'select id from audit_log order by at desc, id desc limit 50',
	// apps.ts, site-deploy.ts, restore-files.ts, maintenance.ts: the deploys of one target
	'the deploys of one target':
		"select id from deploy where target_kind = 'app' and target_id = 'x' order by id desc limit 20",
	// auth/login.ts: old attempts are removed by time alone
	'the attempts to sign in before a time': "delete from login_attempt where at < '2026-01-01'",
	// auth/login.ts: the attempts of one address since a time
	'the attempts of one address':
		"select count(*) from login_attempt where ip = '::1' and at > '2026-01-01'"
};

describe('lists that grow with the age of the server', () => {
	const db = createDb(':memory:');
	runMigrations(db);
	const plan = (q: string): string =>
		db
			.all<{ detail: string }>(sql.raw(`explain query plan ${q}`))
			.map((r) => r.detail)
			.join(' | ');

	for (const [name, query] of Object.entries(LISTS))
		it(`${name}: read through an index, in its order`, () => {
			const steps = plan(query);
			expect(steps).toMatch(/USING (COVERING )?INDEX|USING INTEGER PRIMARY KEY/);
			expect(steps).not.toMatch(/\bSCAN \w+$|\bSCAN \w+ \|/);
			expect(steps).not.toContain('TEMP B-TREE');
		});

	it('knows a walk over a table and a sort when it sees them', () => {
		expect(plan("select id from audit_log where detail like '%x%'")).toMatch(/SCAN audit_log$/);
		expect(plan('select id from deploy order by "commit"')).toContain('TEMP B-TREE');
	});
});
