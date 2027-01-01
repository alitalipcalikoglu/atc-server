import { describe, expect, it } from 'vitest';
import { notificationEvent } from '#lib/server/db/schema.js';
import * as m from '#lib/paraglide/messages.js';
import { tellMemoryEnds } from '#lib/server/notify/memory-ends.js';
import { setSetting } from '#lib/server/settings.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('what was ended for want of memory', () => {
	it('is told once, with what it used and whether it stays stopped', () => {
		const db = testDb();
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
		const own = { ...end, at: '2026-12-26T00:18:00.000Z', ownLimit: true };
		tellMemoryEnds([end, again, failed, own], db);
		expect(db.select().from(notificationEvent).all().at(-1)!.title).toBe(
			m.event_memory_app_limit({ name: 'pdf-1' })
		);
		const rows = db.select().from(notificationEvent).all();
		tellMemoryEnds(
			[
				{ ...end, at: '2026-12-26T00:19:00.000Z', name: 'step1', work: true },
				{ ...end, at: '2026-12-26T00:20:00.000Z', name: '?', unknown: true }
			],
			db
		);
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.slice(-2)
				.map((r) => r.title)
		).toEqual([m.event_memory_work(), m.event_memory_unknown()]);
		expect(rows.map((r) => [r.kind, r.severity])).toEqual([
			['memory.ended', 'critical'],
			['memory.ended', 'critical'],
			['memory.ended', 'critical'],
			['memory.ended', 'critical']
		]);
	});

	// regression: with the clock set back nothing was "newer than the last one told" for hours
	it('is told also after the clock was set back, and once', () => {
		const db = testDb();
		const end = (at: string, name: string) => ({
			at: `2026-12-26T${at}:00.000Z`,
			kind: 'app' as const,
			name,
			bytes: 1,
			freeBytes: 1,
			stopped: false
		});
		const ahead = end('13:00', 'shop');
		expect(tellMemoryEnds([ahead], db)).toEqual(['shop']);
		const after = [ahead, end('10:05', 'blog'), end('10:05', 'wiki')];
		expect(tellMemoryEnds(after, db)).toEqual(['blog', 'wiki']);
		expect(tellMemoryEnds(after, db)).toEqual([]);
		// what a panel of before left: the time of the last one told
		setSetting('memory_ends_told', after[1].at, db);
		expect(tellMemoryEnds(after, db)).toEqual(['shop']);
		expect(tellMemoryEnds(after, db)).toEqual([]);
	});
});
