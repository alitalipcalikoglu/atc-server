import { describe, expect, it } from 'vitest';
import { lt } from 'drizzle-orm';
import { createDb, runMigrations } from './index.js';
import { auditLog } from './schema.js';
import { deleteInChunks } from './chunked.js';

describe('deleteInChunks', () => {
	it('deletes every matching row in slices and lets other work run between them', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
		const rows = Array.from({ length: 2_500 }, (_, i) => ({
			at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
			actor: 'a',
			action: 'x.y'
		}));
		for (let i = 0; i < rows.length; i += 500)
			db.insert(auditLog)
				.values(rows.slice(i, i + 500))
				.run();
		let turns = 0;
		// (a timer comes a millisecond later, which a fast machine needs for all of it)
		let ticking = true;
		const tick = (): void => {
			turns++;
			if (ticking) setImmediate(tick);
		};
		setImmediate(tick);
		const gone = await deleteInChunks(db, auditLog, lt(auditLog.at, rows[2_000].at), {
			chunk: 300
		});
		ticking = false;
		expect(gone).toBe(2_000);
		expect(db.select().from(auditLog).all()).toHaveLength(500);
		expect(turns).toBeGreaterThan(0);
	});
});
