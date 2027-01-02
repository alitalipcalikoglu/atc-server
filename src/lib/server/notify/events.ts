// Alert events with identity. `fire(kind, key)` opens (or repeats) an event, `resolve(kind, key)`
// closes it and announces the recovery, `notify(kind)` is a one-shot. Every announcement becomes
// outbox rows for the channels whose filter matches; the outbox worker delivers them.
import { storedJson, storedList } from '#lib/server/platform/stored-list.js';
import { z } from 'zod';
import { and, count, desc, eq, gt, inArray, isNull, lte, ne, or } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import {
	notificationChannel,
	notificationEvent,
	notificationOutbox
} from '#lib/server/db/schema.js';
import { getSetting, settingSchemas, type SettingValue } from '#lib/server/settings.js';
import { log } from '#lib/server/log.js';
import { renderText, say, type EventLanguage, type EventText, type StoredText } from './text.js';
import { severityRank, type EventKind, type Message, type Severity } from '#lib/shared/notify.js';

export type EventRow = typeof notificationEvent.$inferSelect;
export type ChannelRow = typeof notificationChannel.$inferSelect;
export type NotifyRules = SettingValue<'notify_rules'>;
export const DEFAULT_RULES: NotifyRules = settingSchemas.notify_rules.parse({});
export const getRules = (db: Db = getDb()): NotifyRules =>
	getSetting('notify_rules', db) ?? DEFAULT_RULES;

export type EventInput = {
	severity: Severity;
	title: EventText;
	body?: EventText;
	data?: Record<string, unknown>;
};
type Clock = () => Date;
/** A time further ahead than this was written while the clock was wrong. */
const CLOCK_SLACK_MS = 60_000;

/** The columns a text fills: as it was said, and as it is sent. */
function textColumns(title: EventText, body: EventText, language: EventLanguage) {
	return {
		title: renderText(title, language),
		body: renderText(body, language),
		text: JSON.stringify({ title, body } satisfies StoredText)
	};
}

/** The kinds a channel asked for; null when its stored choice does not read. */
export function kindsOf(c: Pick<ChannelRow, 'events'>): string[] | null {
	let damaged = false;
	const kinds = storedList(c.events, () => {
		damaged = true;
		return [];
	});
	return damaged ? null : kinds;
}
/** The key of the alert about a channel whose choice of events does not read. */
const FILTER_KEY = 'filter:';

/**
 * Channels that want this message, by kind filter and minimum severity. A channel whose filter does
 * not read gets one message only, the alert that says so: it may lead outside the company, and what
 * it was not meant to hear must not go there (before: it counted as "all" before).
 */
export function matchingChannels(
	channels: ChannelRow[],
	m: Pick<Message, 'kind' | 'severity' | 'closes'> & { key?: string }
): ChannelRow[] {
	return channels.filter((c) => {
		if (!c.enabled) return false;
		// who was told of the alert is told of its end, which itself is no more than information
		if (severityRank[m.closes ?? m.severity] < severityRank[c.minSeverity]) return false;
		const kinds = kindsOf(c);
		if (!kinds) return m.kind === 'notify.undelivered' && m.key === FILTER_KEY + c.id;
		return kinds.includes('*') || kinds.includes(m.kind);
	});
}

/**
 * When a message may go out: at once, or at the end of the quiet hours. Critical ones and the test
 * of a channel never wait, and neither does the end of a critical alert: whoever was woken by it is
 * told that it is over.
 */
export function sendAt(
	m: Pick<Message, 'kind' | 'severity' | 'closes'>,
	rules: Pick<NotifyRules, 'quietFrom' | 'quietTo'>,
	now: Date
): Date {
	const { quietFrom: from, quietTo: to } = rules;
	if (from === null || to === null || from === to) return now;
	if ((m.closes ?? m.severity) === 'critical' || m.kind === 'test') return now;
	const hour = now.getHours();
	const quiet = from < to ? hour >= from && hour < to : hour >= from || hour < to;
	if (!quiet) return now;
	const end = new Date(now);
	end.setHours(to, 0, 0, 0);
	if (end <= now) end.setDate(end.getDate() + 1);
	return end;
}

export function enqueue(
	db: Db,
	m: Message,
	eventId: number | null,
	now: Date,
	channels = db.select().from(notificationChannel).all()
): number {
	const targets = matchingChannels(channels, m);
	if (!targets.length) return 0;
	const nextAt = sendAt(m, getRules(db), now).toISOString();
	db.insert(notificationOutbox)
		.values(
			targets.map((c) => ({
				channelId: c.id,
				eventId,
				payload: JSON.stringify(m),
				nextAt,
				createdAt: now.toISOString()
			}))
		)
		.run();
	return targets.length;
}

const toMessage = (e: EventRow, state: Message['state'], at: Date): Message => ({
	kind: e.kind as EventKind,
	key: e.key,
	severity: e.severity,
	state,
	title: e.title,
	body: e.body,
	data: dataOf(e.data),
	at: at.toISOString()
});

const openEvent = (db: Db, kind: EventKind, key: string) =>
	db
		.select()
		.from(notificationEvent)
		.where(
			and(
				eq(notificationEvent.kind, kind),
				eq(notificationEvent.key, key),
				eq(notificationEvent.state, 'firing')
			)
		)
		.get();

/** Opens the event, or repeats it when `repeatMinutes` passed since the last announcement. */
export function fire(
	kind: EventKind,
	key: string,
	input: EventInput,
	deps: { db?: Db; now?: Clock } = {}
): { event: EventRow; announced: boolean } {
	const db = deps.db ?? getDb();
	const now = (deps.now ?? (() => new Date()))();
	const rules = getRules(db);
	// The event and what is sent of it are written together: written apart, an error between the
	// two left an alert in the list that no channel was ever told of. The line
	// in the log comes after, when both are there.
	const done = db.transaction(() => fireRows(db, kind, key, input, rules, now));
	if (done.opened) log.warn({ kind, key, severity: input.severity }, renderText(input.title, 'en'));
	return { event: done.event, announced: done.announced };
}

function fireRows(
	db: Db,
	kind: EventKind,
	key: string,
	input: EventInput,
	rules: NotifyRules,
	now: Date
): { event: EventRow; announced: boolean; opened: boolean } {
	const existing = openEvent(db, kind, key);
	if (existing) {
		const last = existing.lastNotifiedAt ? Date.parse(existing.lastNotifiedAt) : 0;
		const since = now.getTime() - last;
		// told "in the future": the clock was ahead then
		const repeat =
			rules.repeatMinutes > 0 &&
			!existing.silencedAt &&
			(since >= rules.repeatMinutes * 60_000 || since < -CLOCK_SLACK_MS);
		// worse than what was silenced: that is news
		const escalated = severityRank[input.severity] > severityRank[existing.severity];
		const event = db
			.update(notificationEvent)
			.set({
				count: existing.count + 1,
				// as severe as it has been: a disk around its critical share told anew at each crossing,
				// and whoever was told of the critical alert hears of its end
				severity: escalated ? input.severity : existing.severity,
				...textColumns(
					input.title,
					input.body ??
						(existing.text ? (JSON.parse(existing.text) as StoredText).body : existing.body),
					rules.language
				),
				data: JSON.stringify(input.data ?? JSON.parse(existing.data)),
				lastNotifiedAt: repeat || escalated ? now.toISOString() : existing.lastNotifiedAt,
				...(escalated ? { silencedAt: null } : {})
			})
			.where(eq(notificationEvent.id, existing.id))
			.returning()
			.get();
		if (repeat || escalated) enqueue(db, toMessage(event, 'firing', now), event.id, now);
		return { event, announced: repeat || escalated, opened: false };
	}
	const event = db
		.insert(notificationEvent)
		.values({
			kind,
			key,
			severity: input.severity,
			...textColumns(input.title, input.body ?? '', rules.language),
			data: JSON.stringify(input.data ?? {}),
			state: 'firing',
			firedAt: now.toISOString(),
			lastNotifiedAt: now.toISOString()
		})
		.returning()
		.get();
	enqueue(db, toMessage(event, 'firing', now), event.id, now);
	return { event, announced: true, opened: true };
}

/**
 * Alerts about a state that lasts until somebody or something ends it. Most are fired once, when
 * the state changes, so their reminders come from here.
 */
const LASTING: EventKind[] = [
	'agent.down',
	'dns.down',
	'disk.high',
	'disk.disconnected',
	'disk.uploads',
	'app.disk',
	'app.memory',
	'app.crashed',
	'container.crashed',
	'cpu.high',
	'memory.high',
	'service.failed',
	'site.down',
	'server.down',
	'uptime.late',
	'cert.late',
	'cert.failed',
	'cert.missing',
	'clock.unsynced',
	'patch.failed',
	'container.unhealthy',
	'notify.undelivered',
	'backup.missed',
	'backup.restart',
	'deploy.recovery',
	'db.integrity',
	'db.standby',
	'schedule.failed',
	'audit.export',
	'agent.workers',
	'app.folder',
	'site.rules',
	'caddy.behind',
	'caddy.filter',
	'depot.down',
	'depot.quiet',
	'depot.full',
	'mail.down',
	'mail.cert',
	'mail.full',
	'mail.burst',
	'mail.queue',
	'mail.dns',
	'mail.policy'
];

/** Announces again every lasting alert whose repeat time passed; returns how many. */
export function repeatOpen(deps: { db?: Db; now?: Clock } = {}): number {
	const db = deps.db ?? getDb();
	const now = (deps.now ?? (() => new Date()))();
	const { repeatMinutes } = getRules(db);
	if (repeatMinutes <= 0) return 0;
	const due = db
		.select()
		.from(notificationEvent)
		.where(
			and(
				eq(notificationEvent.state, 'firing'),
				inArray(notificationEvent.kind, LASTING),
				isNull(notificationEvent.silencedAt),
				or(
					lte(
						notificationEvent.lastNotifiedAt,
						new Date(now.getTime() - repeatMinutes * 60_000).toISOString()
					),
					gt(
						notificationEvent.lastNotifiedAt,
						new Date(now.getTime() + CLOCK_SLACK_MS).toISOString()
					)
				)
			)
		)
		.all();
	for (const e of due)
		db.transaction(() => {
			db.update(notificationEvent)
				.set({ lastNotifiedAt: now.toISOString() })
				.where(eq(notificationEvent.id, e.id))
				.run();
			enqueue(db, toMessage(e, 'firing', now), e.id, now);
		});
	return due.length;
}

/**
 * The keys of a kind that have an open event, in one question. A rule that looks at many things each
 * minute (every app, every container) hands it to `resolve` as `open`: each thing that is well asked
 * the database on its own whether it had an event to close.
 */
export const openKeys = (kind: EventKind, db: Db = getDb()): Set<string> =>
	new Set(
		db
			.select({ key: notificationEvent.key })
			.from(notificationEvent)
			.where(and(eq(notificationEvent.kind, kind), eq(notificationEvent.state, 'firing')))
			.all()
			.map((r) => r.key)
	);

/** Closes an open event and announces the recovery; a no-op when nothing is open. */
export function resolve(
	kind: EventKind,
	key: string,
	input: { title: EventText; body?: EventText; data?: Record<string, unknown> },
	deps: { db?: Db; now?: Clock; open?: ReadonlySet<string> } = {}
): EventRow | null {
	if (deps.open && !deps.open.has(key)) return null;
	const db = deps.db ?? getDb();
	const now = (deps.now ?? (() => new Date()))();
	const event = db.transaction(() => {
		const existing = openEvent(db, kind, key);
		if (!existing) return null;
		const row = db
			.update(notificationEvent)
			.set({
				state: 'resolved',
				resolvedAt: now.toISOString(),
				...textColumns(input.title, input.body ?? '', getRules(db).language),
				data: JSON.stringify(input.data ?? {})
			})
			.where(eq(notificationEvent.id, existing.id))
			.returning()
			.get();
		const closed = toMessage(row, 'resolved', now);
		enqueue(db, { ...closed, severity: 'info', closes: row.severity }, row.id, now);
		return row;
	});
	if (event) log.info({ kind, key }, renderText(input.title, 'en'));
	return event;
}

/** One-shot announcement without identity (deploy finished, backup finished, test). */
export function notify(
	kind: EventKind,
	input: EventInput & { key?: string },
	deps: { db?: Db; now?: Clock } = {}
): EventRow {
	const db = deps.db ?? getDb();
	const now = (deps.now ?? (() => new Date()))();
	return db.transaction(() => {
		const event = db
			.insert(notificationEvent)
			.values({
				kind,
				key: input.key ?? '',
				severity: input.severity,
				...textColumns(input.title, input.body ?? '', getRules(db).language),
				data: JSON.stringify(input.data ?? {}),
				state: 'oneshot',
				firedAt: now.toISOString(),
				resolvedAt: now.toISOString(),
				lastNotifiedAt: now.toISOString()
			})
			.returning()
			.get();
		enqueue(db, toMessage(event, 'oneshot', now), event.id, now);
		return event;
	});
}

/**
 * An alert for each channel that is on and whose choice of events does not read, closed once it was
 * chosen again or the channel is off or gone. Critical: the channel is silent until then.
 */
export function tellDamagedFilters(deps: { db?: Db; now?: Clock } = {}): void {
	const db = deps.db ?? getDb();
	const damaged = db
		.select()
		.from(notificationChannel)
		.where(eq(notificationChannel.enabled, true))
		.all()
		.filter((c) => kindsOf(c) === null);
	const keys = new Set(damaged.map((c) => FILTER_KEY + c.id));
	for (const c of damaged)
		fire(
			'notify.undelivered',
			FILTER_KEY + c.id,
			{
				severity: 'critical',
				title: say('channel_filter_damaged', { name: c.name }),
				body: say('channel_filter_damaged_body'),
				data: { channel: c.id, name: c.name }
			},
			deps
		);
	for (const key of openKeys('notify.undelivered', db))
		if (key.startsWith(FILTER_KEY) && !keys.has(key))
			resolve('notify.undelivered', key, { title: say('channel_filter_ok') }, deps);
}

export const isOpen = (kind: EventKind, key: string, db: Db = getDb()): boolean =>
	openEvent(db, kind, key) !== undefined;
export const openEvents = (db: Db = getDb(), severity?: Severity): EventRow[] =>
	db
		.select()
		.from(notificationEvent)
		.where(
			severity
				? and(eq(notificationEvent.state, 'firing'), eq(notificationEvent.severity, severity))
				: eq(notificationEvent.state, 'firing')
		)
		.orderBy(desc(notificationEvent.firedAt))
		.all();
const dataOf = (stored: string): Record<string, unknown> =>
	storedJson(z.record(z.string(), z.unknown()), stored, () => ({}));

/** Closes open events of a kind whose key is not in `liveKeys` (e.g. a disk that was unmounted). */
export function resolveMissing(
	kind: EventKind,
	liveKeys: string[],
	/** `data`: what was kept with the alert when it was told. */
	title: (key: string, data: Record<string, unknown>) => EventText,
	deps: { db?: Db; now?: Clock } = {}
): void {
	const db = deps.db ?? getDb();
	const open = db
		.select()
		.from(notificationEvent)
		.where(and(eq(notificationEvent.kind, kind), eq(notificationEvent.state, 'firing')))
		.all();
	for (const e of open)
		if (!liveKeys.includes(e.key))
			resolve(kind, e.key, { title: title(e.key, dataOf(e.data)) }, deps);
}
/** An open alert is told no more, or told again; one that ends and comes back is told as a new one. */
export const silence = (id: number, on: boolean, db: Db = getDb(), now = new Date()): void =>
	void db
		.update(notificationEvent)
		.set({ silencedAt: on ? now.toISOString() : null })
		.where(and(eq(notificationEvent.id, id), eq(notificationEvent.state, 'firing')))
		.run();

/** How many events a clear would remove: every settled one, whatever its age. */
export const clearableEvents = (db: Db = getDb()): number =>
	(
		db.$client
			.prepare(`select count(*) as n from notification_event where state != 'firing'`)
			.get() as { n: number }
	).n;

/**
 * Alerts still open: the number on the home page and on the installed app's icon. A silenced one is
 * known to the owner and is not counted.
 */
export const openAlertCount = (db: Db = getDb()): number =>
	db
		.select({ n: count() })
		.from(notificationEvent)
		.where(
			and(
				eq(notificationEvent.state, 'firing'),
				ne(notificationEvent.severity, 'info'),
				isNull(notificationEvent.silencedAt)
			)
		)
		.get()?.n ?? 0;

/**
 * Removes every settled event (resolved and one-shot) and all its delivery rows, the ones still
 * waiting for a retry too: a cleared event is not sent later. Rows whose event went earlier (the
 * key is set to null then) go with them. Open alerts and their deliveries stay.
 */
export function clearEvents(db: Db = getDb()): number {
	db.$client
		.prepare(
			`delete from notification_outbox where event_id in (select id from notification_event where state != 'firing')
			 or event_id is null`
		)
		.run();
	return db.$client.prepare(`delete from notification_event where state != 'firing'`).run().changes;
}
