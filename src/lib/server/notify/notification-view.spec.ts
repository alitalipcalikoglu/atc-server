import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { notificationChannel } from '#lib/server/db/schema.js';
import { channelView } from './notification-view.js';
import { createChannel } from './index.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('channelView', () => {
	it.each(['{', 'null', '{"a":1}'])(
		'shows a channel whose event list is damaged (%s) as one that has to be chosen again',
		(events) => {
			const db = testDb();
			const made = createChannel(
				{
					kind: 'webhook',
					name: 'c',
					config: { url: 'https://example.com/x' },
					events: ['disk.high'],
					minSeverity: 'info'
				},
				db
			);
			expect(channelView(made, undefined).kinds).toEqual(['disk.high']);
			// one such row kept the Notifications page from opening (audit 2026-12-23)
			db.update(notificationChannel)
				.set({ events })
				.where(eq(notificationChannel.id, made.id))
				.run();
			const row = db.select().from(notificationChannel).get()!;
			expect(channelView(row, undefined)).toMatchObject({ kinds: [], kindsDamaged: true });
		}
	);
});
