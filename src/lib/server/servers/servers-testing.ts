import { eq } from 'drizzle-orm';
import type { Db } from '#lib/server/db/index.js';
import { notificationEvent } from '#lib/server/db/schema.js';

export const openEvents = (db: Db) =>
	db.select().from(notificationEvent).where(eq(notificationEvent.state, 'firing')).all();
