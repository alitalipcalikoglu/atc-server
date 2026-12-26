import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import * as m from '#lib/paraglide/messages.js';
import { tellMemoryEnds } from './memory-ends.js';

describe('what was ended for want of memory', () => {
	it('is told once, with what it used and whether it stays stopped', () => {
		const db = createDb(':memory:');
		runMigrations(db);
		const end = {
			at: '2026-12-26T00:15:00.000Z',
			kind: 'container' as const,
			name: 'pdf-1',
			bytes: 2 * 1024 ** 3,
			freeBytes: 90 * 1024 ** 2,
			stopped: false
		};
		expect(tellMemoryEnds([end], db)).toEqual(['pdf-1']);
		expect(tellMemoryEnds([end], db)).toEqual([]);
		const again = { ...end, at: '2026-12-26T00:16:00.000Z', stopped: true };
		expect(tellMemoryEnds([end, again], db)).toEqual(['pdf-1']);
		const failed = { ...end, at: '2026-12-26T00:17:00.000Z', stopFailed: true };
		expect(tellMemoryEnds([end, again, failed], db)).toEqual(['pdf-1']);
		const last = db.select().from(notificationEvent).all().at(-1)!;
		expect(last.body).toContain(
			m.event_memory_ended_not_stopped({ free: '', used: '' }).slice(-20)
		);
		const rows = db.select().from(notificationEvent).all();
		expect(rows.map((r) => [r.kind, r.severity])).toEqual([
			['memory.ended', 'critical'],
			['memory.ended', 'critical'],
			['memory.ended', 'critical']
		]);
	});
});
