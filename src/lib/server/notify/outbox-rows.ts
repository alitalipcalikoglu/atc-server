// Which of the queued messages still go out (outbox.ts sends them): those that read, that their
// channel still wants and that are not the beginning of something that is over.
import { and, eq, gt, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '#lib/server/db/index.js';
import { notificationEvent, notificationOutbox } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { kindsOf, matchingChannels, type ChannelRow } from '#lib/server/notify/events.js';
import { storeReason } from '#lib/server/notify/text.js';
import { storedJson } from '#lib/server/platform/stored-list.js';
import type { Message } from '#lib/shared/notify.js';

export type OutboxRow = typeof notificationOutbox.$inferSelect;

/** A message that died is sent again when its channel is back within this time. */
export const MISSED_HOURS = 24;

/** What every later step takes from a stored message. */
const storedMessage = z.looseObject({
	kind: z.string(),
	key: z.string(),
	severity: z.enum(['info', 'warning', 'critical']),
	title: z.string(),
	body: z.string(),
	at: z.string(),
	state: z.string().optional()
});
/**
 * The rows whose message reads. One that does not is closed as not delivered: it stopped its
 * channel for good, with every message behind it.
 */
export function readable(db: Db, rows: OutboxRow[], now: Date): OutboxRow[] {
	const good = rows.filter((r) => storedJson(storedMessage, r.payload, () => null) !== null);
	for (const { id } of rows.filter((r) => !good.includes(r))) {
		db.update(notificationOutbox)
			.set({
				status: 'dead',
				lastError: storeReason('the stored message does not read'),
				nextAt: now.toISOString()
			})
			.where(eq(notificationOutbox.id, id))
			.run();
		log.error({ id }, 'a stored notification does not read; it is not sent');
	}
	return good;
}

/** How long messages wait while the choice of events of their channel does not read. */
const HOLD_MS = 15 * 60_000;
/**
 * The rows the channel would still get today: its choice may have changed, or been damaged, since
 * they were queued, and a message that died and is sent again was chosen long ago.
 * What it no longer wants goes. While its choice does not read nobody can tell: the
 * rows wait for it, a day at most.
 */
export function stillWanted(
	db: Db,
	channel: ChannelRow,
	rows: OutboxRow[],
	now: Date
): OutboxRow[] {
	const wanted = rows.filter(
		(r) => matchingChannels([channel], JSON.parse(r.payload) as Message).length > 0
	);
	const rest = rows.filter((r) => !wanted.includes(r));
	const oldest = new Date(now.getTime() - MISSED_HOURS * 3_600_000).toISOString();
	const held = kindsOf(channel) === null ? rest.filter((r) => r.createdAt >= oldest) : [];
	const gone = rest.filter((r) => !held.includes(r));
	const ids = (list: OutboxRow[]) =>
		inArray(
			notificationOutbox.id,
			list.map((r) => r.id)
		);
	if (held.length)
		db.update(notificationOutbox)
			// a delivery of its own later: what went out now had this one's id
			.set({ nextAt: new Date(now.getTime() + HOLD_MS).toISOString(), deliveryId: null })
			.where(ids(held))
			.run();
	if (gone.length) {
		db.delete(notificationOutbox).where(ids(gone)).run();
		log.info({ channel: channel.name, count: gone.length }, 'messages the channel no longer wants');
	}
	return wanted;
}

/**
 * The rows without the beginnings of events that are over. A channel that was down tried the message
 * "the site is down" again hours after "it is up again" had gone out, and it read like a new outage.
 * While the end still waits for its turn the beginning goes before it, as it was; when the end waits
 * for the quiet hours to be over, the beginning waits with it.
 */
export function withoutOld(db: Db, channel: ChannelRow, rows: OutboxRow[], now: Date): OutboxRow[] {
	const gone: number[] = [];
	const later: { id: number; nextAt: string }[] = [];
	for (const r of rows) {
		if ((JSON.parse(r.payload) as Message).state !== 'firing' || r.eventId === null) continue;
		const event = db
			.select({ state: notificationEvent.state })
			.from(notificationEvent)
			.where(eq(notificationEvent.id, r.eventId))
			.get();
		if (event?.state !== 'resolved') continue;
		const end = db
			.select()
			.from(notificationOutbox)
			.where(
				and(
					eq(notificationOutbox.eventId, r.eventId),
					eq(notificationOutbox.channelId, channel.id),
					eq(notificationOutbox.status, 'pending'),
					gt(notificationOutbox.id, r.id)
				)
			)
			.all()
			.find((e) => storedJson(storedMessage, e.payload, () => null)?.state === 'resolved');
		if (!end) gone.push(r.id);
		else if (end.attempts === 0 && end.nextAt > now.toISOString())
			later.push({ id: r.id, nextAt: end.nextAt });
	}
	if (gone.length) {
		db.delete(notificationOutbox).where(inArray(notificationOutbox.id, gone)).run();
		log.info({ channel: channel.name, count: gone.length }, 'messages about what is over by now');
	}
	for (const { id, nextAt } of later)
		db.update(notificationOutbox)
			.set({ nextAt, deliveryId: null })
			.where(eq(notificationOutbox.id, id))
			.run();
	return rows.filter((r) => !gone.includes(r.id) && !later.some((l) => l.id === r.id));
}
