// Outbox worker: every minute it takes the due rows, folds several rows for the same channel into
// one digest, hands them to the channel sender and schedules a retry on failure
// (1m, 5m, 15m, 1h, 6h; then the row is dead and the channel remembers the error).
// Delivery is at-least-once: a row is marked sent after the send returned, so a crash or a timeout
// in between sends it again; every attempt carries the same delivery id for the receiver to dedupe.
import { digest } from './digest.js';
import { z } from 'zod';
import { storedJson } from '#lib/server/platform/stored-list.js';
import { errMessage } from '#lib/shared/error-message.js';
import { renderText, say, storeReason, type EventText } from './text.js';
import { fire, getRules, kindsOf, matchingChannels, resolve } from './events.js';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, inArray, lte, notInArray, or } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import {
	notificationChannel,
	notificationEvent,
	notificationOutbox
} from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import type { ChannelRow } from '#lib/server/notify/events.js';
import type { Message } from '#lib/shared/notify.js';

export type OutboxRow = typeof notificationOutbox.$inferSelect;
export type SendResult =
	| { ok: true; detail?: string }
	| {
			ok: false;
			error: EventText;
			/** 410/404: the target is gone, stop retrying. */ permanent?: boolean;
	  };
/** One attempt of a delivery: its id stays the same across retries; `signal` ends the attempt. */
export type Delivery = { id: string; signal?: AbortSignal };
export type Sender = (
	channel: ChannelRow,
	message: Message,
	delivery?: Delivery
) => Promise<SendResult>;

export const RETRY_MINUTES = [1, 5, 15, 60, 360] as const;
/** More than this many due rows for one channel become one digest delivery. */
export const DIGEST_THRESHOLD = 3;
export const BATCH = 200;

export function nextRetry(attempts: number, now: Date): Date | null {
	const m = RETRY_MINUTES[attempts - 1];
	return m === undefined ? null : new Date(now.getTime() + m * 60_000);
}

/** The oldest due rows; `skip` leaves out channels whose deliveries are still going on. */
export function dueRows(db: Db, now: Date, skip: string[] = []): OutboxRow[] {
	return db
		.select()
		.from(notificationOutbox)
		.where(
			and(
				eq(notificationOutbox.status, 'pending'),
				or(
					lte(notificationOutbox.nextAt, now.toISOString()),
					// further off than any wait (the quiet hours): written while the clock was ahead
					gt(notificationOutbox.nextAt, new Date(now.getTime() + 25 * 3_600_000).toISOString())
				),
				skip.length > 0 ? notInArray(notificationOutbox.channelId, skip) : undefined
			)
		)
		.orderBy(asc(notificationOutbox.id))
		.limit(BATCH)
		.all();
}

type Batch = { id: string; rows: OutboxRow[] };

/**
 * Splits a channel's due rows into deliveries, oldest first. Rows tried before stay in the delivery
 * they were in; new rows become one digest when there are many. The id is stored before the first
 * attempt, so a retry (also after a crash between the send and its record) sends the same rows
 * under the same id and the receiver can drop the repeat.
 */
function deliveries(db: Db, due: OutboxRow[]): Batch[] {
	const out: Batch[] = [];
	for (const id of new Set(due.flatMap((r) => (r.deliveryId ? [r.deliveryId] : []))))
		out.push({
			id,
			// read whole: the due list is capped and may hold only a part of it
			rows: db
				.select()
				.from(notificationOutbox)
				.where(and(eq(notificationOutbox.deliveryId, id), eq(notificationOutbox.status, 'pending')))
				.orderBy(asc(notificationOutbox.id))
				.all()
		});
	const fresh = due.filter((r) => !r.deliveryId);
	const groups = fresh.length > DIGEST_THRESHOLD ? [fresh] : fresh.map((r) => [r]);
	for (const rows of groups) {
		const id = randomUUID();
		db.update(notificationOutbox)
			.set({ deliveryId: id })
			.where(
				inArray(
					notificationOutbox.id,
					rows.map((r) => r.id)
				)
			)
			.run();
		out.push({ id, rows });
	}
	return out.sort((a, b) => a.rows[0].id - b.rows[0].id);
}

/** Sends running at once, over all channels; a channel's own messages go one after another. */
export const CHANNEL_PARALLEL = 4;
/**
 * One send may take at most this long; past it the attempt counts as failed and is retried. Longer
 * than the senders' own timeouts (SMTP 15 s connect + 15 s greeting + 30 s idle, fetch 10 s), so it
 * only cuts a send that keeps trickling or hangs outside them.
 */
export const SEND_TIMEOUT_MS = 90_000;
/** A send told to stop closes its connection at once; this is how long that is waited for. */
const STOP_GRACE_MS = 5_000;

// A slot is held for one send, not for a channel's whole queue: waiting channels take turns.
let active = 0;
const slotQueue: (() => void)[] = [];
async function withSlot<T>(limit: number, run: () => Promise<T>): Promise<T> {
	if (active >= limit) await new Promise<void>((go) => slotQueue.push(go));
	else active++;
	try {
		return await run();
	} finally {
		// the slot is handed on, or given back when nobody waits
		const next = slotQueue.shift();
		if (next) next();
		else active--;
	}
}

async function sendWithin(
	send: Sender,
	channel: ChannelRow,
	message: Message,
	delivery: Delivery,
	ms: number
): Promise<SendResult> {
	const stop = new AbortController();
	const timers: NodeJS.Timeout[] = [];
	const after = (wait: number) =>
		new Promise<void>((done) => timers.push(setTimeout(() => done(), wait)));
	const attempt = (async (): Promise<SendResult> => {
		try {
			return await send(channel, message, { ...delivery, signal: stop.signal });
		} catch (e) {
			return { ok: false, error: errMessage(e) };
		}
	})();
	try {
		const first = await Promise.race([attempt, after(ms)]);
		if (first) return first;
		// past its time: its connection is closed, and the next attempt starts only once it is
		stop.abort();
		const last = await Promise.race([attempt, after(STOP_GRACE_MS)]);
		return last?.ok
			? last
			: { ok: false, error: say('no_answer_within', { seconds: Math.round(ms / 1000) }) };
	} finally {
		timers.forEach(clearTimeout);
	}
}

/** Channels being delivered to now; a later pass leaves them alone and serves the others. */
const busy = new Set<string>();

type Stats = { sent: number; failed: number; dead: number };

/**
 * One pass; returns how many rows were sent / failed once all its sends ended. Passes may overlap:
 * a channel still busy from an earlier one is skipped, so a hanging channel holds back only itself.
 */
export async function processOutbox(
	send: Sender,
	deps: { db?: Db; now?: () => Date; parallel?: number; timeoutMs?: number } = {}
): Promise<Stats> {
	const db = deps.db ?? getDb();
	const nowFn = deps.now ?? (() => new Date());
	const limit = deps.parallel ?? CHANNEL_PARALLEL;
	const timeoutMs = deps.timeoutMs ?? SEND_TIMEOUT_MS;
	const stats: Stats = { sent: 0, failed: 0, dead: 0 };
	// a removed event's rows (their key became null): it is not sent any more
	db.$client.prepare(`delete from notification_outbox where event_id is null`).run();
	const byChannel = new Map<string, OutboxRow[]>();
	for (const r of dueRows(db, nowFn(), [...busy])) {
		const group = byChannel.get(r.channelId);
		if (group) group.push(r);
		else byChannel.set(r.channelId, [r]);
	}

	const deliverChannel = async (channelId: string, due: OutboxRow[]): Promise<void> => {
		busy.add(channelId);
		try {
			for (const b of deliveries(db, due))
				await withSlot(limit, async () => {
					// read again: the channel or its queue may have changed while this waited
					const channel = db
						.select()
						.from(notificationChannel)
						.where(eq(notificationChannel.id, channelId))
						.get();
					let rows = db
						.select()
						.from(notificationOutbox)
						.where(
							and(eq(notificationOutbox.deliveryId, b.id), eq(notificationOutbox.status, 'pending'))
						)
						.orderBy(asc(notificationOutbox.id))
						.all();
					const now = nowFn();
					rows = readable(db, rows, now);
					if (!channel || rows.length === 0) return;
					if (channel.enabled)
						rows = withoutOld(db, channel, stillWanted(db, channel, rows, now), now);
					if (rows.length === 0) return;
					const message = digest(
						rows.map((r) => JSON.parse(r.payload) as Message),
						getRules(db).language
					);
					const result: SendResult = channel.enabled
						? await sendWithin(send, channel, message, { id: b.id }, timeoutMs)
						: { ok: false, error: say('channel_off'), permanent: true };
					record(db, channel, rows, result, now, stats);
				});
		} finally {
			busy.delete(channelId);
		}
	};
	// every channel settles before an unexpected error is reported
	const ended = await Promise.allSettled(
		[...byChannel].map(([id, due]) => deliverChannel(id, due))
	);
	const broken = ended.find((e) => e.status === 'rejected');
	if (broken) throw broken.reason;
	return stats;
}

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
function readable(db: Db, rows: OutboxRow[], now: Date): OutboxRow[] {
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
function stillWanted(db: Db, channel: ChannelRow, rows: OutboxRow[], now: Date): OutboxRow[] {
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
function withoutOld(db: Db, channel: ChannelRow, rows: OutboxRow[], now: Date): OutboxRow[] {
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

/** Stores the outcome of one delivery on its rows and on the channel. */
function record(
	db: Db,
	channel: ChannelRow,
	rows: OutboxRow[],
	result: SendResult,
	now: Date,
	stats: Stats
): void {
	if (result.ok) {
		for (const r of rows)
			db.update(notificationOutbox)
				.set({
					status: 'sent',
					sentAt: now.toISOString(),
					attempts: r.attempts + 1,
					lastError: null
				})
				.where(eq(notificationOutbox.id, r.id))
				.run();
		db.update(notificationChannel)
			.set({ lastOkAt: now.toISOString(), lastError: null })
			.where(eq(notificationChannel.id, channel.id))
			.run();
		stats.sent += rows.length;
		// it delivers again: what waits for its next attempt need not sit out the hours
		db.update(notificationOutbox)
			.set({ nextAt: now.toISOString() })
			.where(
				and(
					eq(notificationOutbox.channelId, channel.id),
					eq(notificationOutbox.status, 'pending'),
					gt(notificationOutbox.attempts, 0)
				)
			)
			.run();
		// the channel is back: said, and what it missed lately is sent after all, as one summary
		const back = resolve(
			'notify.undelivered',
			channel.id,
			{ title: say('channel_back', { name: channel.name }) },
			{ db, now: () => now }
		);
		if (back) requeueMissed(db, channel.id, now);
		return;
	}
	for (const r of rows) {
		const attempts = r.attempts + 1;
		const retry = result.permanent ? null : nextRetry(attempts, now);
		db.update(notificationOutbox)
			.set({
				attempts,
				lastError: storeReason(result.error),
				status: retry ? 'pending' : 'dead',
				nextAt: (retry ?? now).toISOString()
			})
			.where(eq(notificationOutbox.id, r.id))
			.run();
		if (retry) stats.failed++;
		else stats.dead++;
	}
	tellUndelivered(db, channel, rows, result, now);
	db.update(notificationChannel)
		.set({ lastError: storeReason(result.error) })
		.where(eq(notificationChannel.id, channel.id))
		.run();
	log.warn(
		{ channel: channel.name, kind: channel.kind, err: renderText(result.error, 'en') },
		'notification delivery failed'
	);
}

/** A message that died is sent again when its channel is back within this time. */
export const MISSED_HOURS = 24;
/** Kinds whose loss is not told: the test of a channel shows its own result, and this alert itself. */
const UNTOLD = new Set<Message['kind']>(['test', 'notify.undelivered']);

/**
 * Messages that will not be tried again. They died after about seven hours of retries and nobody
 * was told: the channel's own page showed a count, and whoever relied on that channel alone heard
 * nothing. The other channels are told; the alert's own row for the channel
 * that cannot deliver is taken out again, it would only die there too.
 */
function tellUndelivered(
	db: Db,
	channel: ChannelRow,
	rows: OutboxRow[],
	result: Extract<SendResult, { ok: false }>,
	now: Date
): void {
	// switched off by the administrator: nothing of it is expected
	if (!channel.enabled) return;
	const dead = rows.filter(
		(r) =>
			(result.permanent || nextRetry(r.attempts + 1, now) === null) &&
			!UNTOLD.has((JSON.parse(r.payload) as Message).kind)
	);
	if (dead.length === 0) return;
	const total = (
		db.$client
			.prepare(
				`select count(*) as n from notification_outbox where channel_id = ? and status = 'dead'`
			)
			.get(channel.id) as { n: number }
	).n;
	const { event } = fire(
		'notify.undelivered',
		channel.id,
		{
			severity: 'warning',
			title: say('channel_dead', { name: channel.name }),
			body: say('channel_dead_body', { count: total, error: result.error }),
			data: { channel: channel.id, name: channel.name, dead: total }
		},
		{ db, now: () => now }
	);
	db.delete(notificationOutbox)
		.where(
			and(
				eq(notificationOutbox.eventId, event.id),
				eq(notificationOutbox.channelId, channel.id),
				eq(notificationOutbox.status, 'pending')
			)
		)
		.run();
}

/** Puts what a channel missed lately back in its queue, as new rows that are folded into one. */
export function requeueMissed(db: Db, channelId: string, now: Date): number {
	const since = new Date(now.getTime() - MISSED_HOURS * 3600_000).toISOString();
	return db.$client
		.prepare(
			`update notification_outbox
			 set status = 'pending', attempts = 0, delivery_id = null, next_at = ?
			 where channel_id = ? and status = 'dead' and created_at >= ?
			   and json_extract(payload, '$.kind') not in ('test', 'notify.undelivered')`
		)
		.run(now.toISOString(), channelId, since).changes;
}

export type ChannelDelivery = { pending: number; dead: number };

/** Waiting and dead rows per channel (channels without rows are absent). */
export function channelDelivery(db: Db = getDb()): Map<string, ChannelDelivery> {
	const rows = db.$client
		.prepare(
			`select channel_id as channelId, sum(status='pending') as pending, sum(status='dead') as dead
			 from notification_outbox where status != 'sent' group by channel_id`
		)
		.all() as { channelId: string; pending: number | null; dead: number | null }[];
	return new Map(
		rows.map((r) => [r.channelId, { pending: r.pending ?? 0, dead: r.dead ?? 0 }] as const)
	);
}

/** Drops a channel's waiting and dead rows unsent; returns how many. Sent rows stay as history. */
export function clearChannelQueue(channelId: string, db: Db = getDb()): number {
	return db
		.delete(notificationOutbox)
		.where(
			and(
				eq(notificationOutbox.channelId, channelId),
				or(eq(notificationOutbox.status, 'pending'), eq(notificationOutbox.status, 'dead'))
			)
		)
		.returning({ id: notificationOutbox.id })
		.all().length;
}

/** Puts a channel's dead and retrying rows back in the queue, due now; returns how many. */
export function retryChannel(channelId: string, db: Db = getDb(), now = new Date()): number {
	const rows = db
		.update(notificationOutbox)
		.set({ status: 'pending', attempts: 0, nextAt: now.toISOString() })
		.where(
			and(
				eq(notificationOutbox.channelId, channelId),
				or(
					eq(notificationOutbox.status, 'dead'),
					and(eq(notificationOutbox.status, 'pending'), gt(notificationOutbox.attempts, 0))
				)
			)
		)
		.returning({ id: notificationOutbox.id })
		.all();
	return rows.length;
}

/** How many outbox rows an event produced, and how many of them were delivered. */
export function eventDeliveries(
	eventIds: number[],
	db: Db = getDb()
): Map<number, { queued: number; sent: number }> {
	if (eventIds.length === 0) return new Map();
	const rows = db.$client
		.prepare(
			`select event_id as eventId, count(*) as queued, sum(status='sent') as sent
			 from notification_outbox where event_id in (${eventIds.map(() => '?').join(',')})
			 group by event_id`
		)
		.all(...eventIds) as { eventId: number; queued: number; sent: number | null }[];
	return new Map(rows.map((r) => [r.eventId, { queued: r.queued, sent: r.sent ?? 0 }] as const));
}
