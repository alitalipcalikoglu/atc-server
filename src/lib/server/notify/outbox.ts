// Outbox worker: every minute it takes the due rows, folds several rows for the same channel into
// one digest, hands them to the channel sender and schedules a retry on failure
// (1m, 5m, 15m, 1h, 6h; then the row is dead and the channel remembers the error).
// Delivery is at-least-once: a row is marked sent after the send returned, so a crash or a timeout
// in between sends it again; every attempt carries the same delivery id for the receiver to dedupe.
import { createHash } from 'node:crypto';
import { and, asc, eq, gt, lte, or } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { notificationChannel, notificationOutbox } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import type { ChannelRow } from '#lib/server/notify/events.js';
import type { Message } from '#lib/shared/notify.js';

export type OutboxRow = typeof notificationOutbox.$inferSelect;
export type SendResult =
	| { ok: true; detail?: string }
	| {
			ok: false;
			error: string;
			/** 410/404: the target is gone, stop retrying. */ permanent?: boolean;
	  };
/** What every attempt of one delivery shares: its id stays the same across retries. */
export type Delivery = { id: string };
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

export function dueRows(db: Db, now: Date): OutboxRow[] {
	return db
		.select()
		.from(notificationOutbox)
		.where(
			and(
				eq(notificationOutbox.status, 'pending'),
				lte(notificationOutbox.nextAt, now.toISOString())
			)
		)
		.orderBy(asc(notificationOutbox.id))
		.limit(BATCH)
		.all();
}

/** Folds messages into one digest when there are many; the newest message leads. */
export function digest(messages: Message[]): Message {
	if (messages.length === 1) return messages[0];
	const top = [...messages].sort((a, b) =>
		a.severity === b.severity
			? 0
			: a.severity === 'critical'
				? -1
				: b.severity === 'critical'
					? 1
					: a.severity === 'warning'
						? -1
						: 1
	)[0];
	return {
		kind: top.kind,
		key: '',
		severity: top.severity,
		state: 'oneshot',
		title: `${messages.length} notifications`,
		body: messages.map((m) => `• ${m.title}`).join('\n'),
		data: {},
		at: messages[messages.length - 1].at,
		digest: messages
	};
}

/**
 * A stable id for one delivery: the same rows give the same id on every attempt, so a receiver can
 * drop a repeat (delivery is at-least-once: a crash or a timeout after the send but before it was
 * recorded sends it again). UUID-shaped; a digest that gains new rows on a retry gets a new id.
 */
export function deliveryId(rows: Pick<OutboxRow, 'id' | 'channelId' | 'createdAt'>[]): string {
	const ids = rows.map((r) => r.id).sort((a, b) => a - b);
	const first = rows.find((r) => r.id === ids[0]);
	const h = createHash('sha256')
		.update(`${first?.channelId ?? ''}\n${first?.createdAt ?? ''}\n${ids.join(',')}`)
		.digest('hex');
	// version 5 style: the version and variant bits mark it as a name-based UUID
	const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Channels delivered side by side at most; each channel's own messages go one after another. */
export const CHANNEL_PARALLEL = 3;
/**
 * One send may take at most this long; past it the attempt counts as failed and is retried. Longer
 * than every sender's own timeouts (SMTP 15 s connect + 15 s greeting + 30 s idle, fetch 10 s), so
 * it only cuts a sender that hangs in a way its own timeouts do not cover.
 */
export const SEND_TIMEOUT_MS = 90_000;

async function sendWithin(
	send: Sender,
	channel: ChannelRow,
	message: Message,
	delivery: Delivery,
	ms: number
): Promise<SendResult> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<SendResult>((done) => {
		timer = setTimeout(
			() => done({ ok: false, error: `no answer within ${Math.round(ms / 1000)} s` }),
			ms
		);
	});
	const attempt = (async (): Promise<SendResult> => {
		try {
			return await send(channel, message, delivery);
		} catch (e) {
			return { ok: false, error: e instanceof Error ? e.message : String(e) };
		}
	})();
	try {
		return await Promise.race([attempt, late]);
	} finally {
		clearTimeout(timer);
	}
}

let running = false;
/**
 * One pass; returns how many rows were sent / failed. Exported for tests and the scheduler. Up to
 * CHANNEL_PARALLEL channels are delivered at once, so a slow mail server never holds the others
 * back; one channel's messages keep their order, and a channel that failed for a passing reason is
 * not tried again with its later messages in the same pass (they wait for the next one).
 */
export async function processOutbox(
	send: Sender,
	deps: { db?: Db; now?: () => Date; parallel?: number; timeoutMs?: number } = {}
): Promise<{ sent: number; failed: number; dead: number }> {
	if (running) return { sent: 0, failed: 0, dead: 0 };
	running = true;
	const db = deps.db ?? getDb();
	const nowFn = deps.now ?? (() => new Date());
	const timeoutMs = deps.timeoutMs ?? SEND_TIMEOUT_MS;
	const stats = { sent: 0, failed: 0, dead: 0 };
	try {
		// a removed event's rows (their key became null): it is not sent any more
		db.$client.prepare(`delete from notification_outbox where event_id is null`).run();
		const rows = dueRows(db, nowFn());
		if (!rows.length) return stats;
		const channels = new Map(
			db
				.select()
				.from(notificationChannel)
				.all()
				.map((c) => [c.id, c])
		);
		const byChannel = new Map<string, OutboxRow[]>();
		for (const r of rows)
			(byChannel.get(r.channelId) ?? byChannel.set(r.channelId, []).get(r.channelId)!).push(r);
		const work: { channel: ChannelRow; group: OutboxRow[] }[] = [];
		for (const [channelId, group] of byChannel) {
			const channel = channels.get(channelId);
			if (!channel) {
				db.delete(notificationOutbox).where(eq(notificationOutbox.channelId, channelId)).run();
				continue;
			}
			work.push({ channel, group });
		}
		const deliverChannel = async ({ channel, group }: (typeof work)[number]): Promise<void> => {
			const messages = group.map((r) => JSON.parse(r.payload) as Message);
			const batches: { rows: OutboxRow[]; message: Message }[] =
				group.length > DIGEST_THRESHOLD
					? [{ rows: group, message: digest(messages) }]
					: group.map((r, i) => ({ rows: [r], message: messages[i] }));
			for (const b of batches) {
				const result: SendResult = channel.enabled
					? await sendWithin(send, channel, b.message, { id: deliveryId(b.rows) }, timeoutMs)
					: { ok: false, error: 'channel disabled', permanent: true };
				record(db, channel, b.rows, result, nowFn(), stats);
				// the target is down or slow: the rest waits for the next pass, still in order
				if (!result.ok && !result.permanent) break;
			}
		};
		// a small pool: each worker takes the next channel when its current one is done
		let next = 0;
		const worker = async (): Promise<void> => {
			while (next < work.length) await deliverChannel(work[next++]);
		};
		const parallel = Math.max(1, Math.min(deps.parallel ?? CHANNEL_PARALLEL, work.length));
		await Promise.all(Array.from({ length: parallel }, worker));
		return stats;
	} finally {
		running = false;
	}
}

/** Stores the outcome of one delivery on its rows and on the channel. */
function record(
	db: Db,
	channel: ChannelRow,
	rows: OutboxRow[],
	result: SendResult,
	now: Date,
	stats: { sent: number; failed: number; dead: number }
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
		return;
	}
	for (const r of rows) {
		const attempts = r.attempts + 1;
		const retry = result.permanent ? null : nextRetry(attempts, now);
		db.update(notificationOutbox)
			.set({
				attempts,
				lastError: result.error.slice(0, 500),
				status: retry ? 'pending' : 'dead',
				nextAt: (retry ?? now).toISOString()
			})
			.where(eq(notificationOutbox.id, r.id))
			.run();
		if (retry) stats.failed++;
		else stats.dead++;
	}
	db.update(notificationChannel)
		.set({ lastError: result.error.slice(0, 500) })
		.where(eq(notificationChannel.id, channel.id))
		.run();
	log.warn(
		{ channel: channel.name, kind: channel.kind, err: result.error },
		'notification delivery failed'
	);
}

export function outboxSummary(db: Db = getDb()): { pending: number; dead: number } {
	const row = db.$client
		.prepare(
			`select sum(status='pending') as pending, sum(status='dead') as dead from notification_outbox`
		)
		.get() as { pending: number | null; dead: number | null };
	return { pending: row.pending ?? 0, dead: row.dead ?? 0 };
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
