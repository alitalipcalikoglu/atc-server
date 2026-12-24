// Notification channels: CRUD with encrypted configs, "send a test" and the boot wiring
// (rules + outbox worker + housekeeping).
import { eq } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { notificationChannel, notificationOutbox } from '#lib/server/db/schema.js';
import { schedule } from '#lib/server/scheduler.js';
import { log } from '#lib/server/log.js';
import {
	channelConfigs,
	decryptConfig,
	encryptConfig,
	SECRET_FIELDS,
	sendTo,
	sender,
	type ChannelConfigs
} from './channels/index.js';
import { type ChannelRow } from './events.js';
import { processOutbox, type SendResult } from './outbox.js';
import { startRules } from './rules.js';
import { getRules, resolve } from './events.js';
import { renderText, say, storeReason, type EventLanguage } from './text.js';
import {
	EVENT_KINDS,
	type ChannelKind,
	type EventKind,
	type Message,
	type Severity
} from '#lib/shared/notify.js';

export { EVENT_KINDS, type ChannelRow };
export type ChannelInput = {
	kind: ChannelKind;
	name: string;
	config: Record<string, unknown>;
	events: EventKind[] | ['*'];
	minSeverity: Severity;
	enabled?: boolean;
};

export const listChannels = (db: Db = getDb()): ChannelRow[] =>
	db.select().from(notificationChannel).orderBy(notificationChannel.createdAt).all();
export const getChannel = (id: string, db: Db = getDb()): ChannelRow | undefined =>
	db.select().from(notificationChannel).where(eq(notificationChannel.id, id)).get();

/** Config for the UI: secrets replaced by `null` plus a `<field>Set` boolean. */
export function publicConfig(row: ChannelRow): Record<string, unknown> {
	const cfg = decryptConfig(row.kind, row.configEnc) as Record<string, unknown>;
	const out: Record<string, unknown> = { ...cfg };
	for (const f of SECRET_FIELDS[row.kind]) {
		out[`${f}Set`] = typeof cfg[f] === 'string' && cfg[f] !== '';
		out[f] = null;
	}
	return out;
}

export function createChannel(input: ChannelInput, db: Db = getDb(), now = new Date()): ChannelRow {
	const config = channelConfigs[input.kind].parse(input.config);
	return db
		.insert(notificationChannel)
		.values({
			id: crypto.randomUUID(),
			kind: input.kind,
			name: input.name,
			enabled: input.enabled ?? true,
			configEnc: encryptConfig(config),
			events: JSON.stringify(input.events),
			minSeverity: input.minSeverity,
			createdAt: now.toISOString(),
			updatedAt: now.toISOString()
		})
		.returning()
		.get();
}

/** Updates a channel; an empty string for a secret field keeps the stored value. */
export function updateChannel(
	id: string,
	patch: Partial<Omit<ChannelInput, 'kind'>>,
	db: Db = getDb(),
	now = new Date()
): ChannelRow {
	const row = getChannel(id, db);
	if (!row) throw new Error('channel not found');
	const set: Partial<typeof notificationChannel.$inferInsert> = { updatedAt: now.toISOString() };
	if (patch.config) {
		const current = decryptConfig(row.kind, row.configEnc) as Record<string, unknown>;
		const merged: Record<string, unknown> = { ...current, ...patch.config };
		for (const f of SECRET_FIELDS[row.kind])
			if (patch.config[f] === '' || patch.config[f] === null || patch.config[f] === undefined)
				merged[f] = current[f];
		set.configEnc = encryptConfig(channelConfigs[row.kind].parse(merged));
	}
	if (patch.name !== undefined) set.name = patch.name;
	if (patch.events !== undefined) set.events = JSON.stringify(patch.events);
	if (patch.minSeverity !== undefined) set.minSeverity = patch.minSeverity;
	if (patch.enabled !== undefined) set.enabled = patch.enabled;
	const saved = db
		.update(notificationChannel)
		.set(set)
		.where(eq(notificationChannel.id, id))
		.returning()
		.get();
	// switched off: that it could not deliver is nobody's trouble any more
	if (patch.enabled === false) undeliveredOver(saved.id, saved.name, db, now);
	return saved;
}

/** Closes the alert about a channel that could not deliver, when the channel is off or gone. */
function undeliveredOver(id: string, name: string, db: Db, now: Date): void {
	resolve(
		'notify.undelivered',
		id,
		{ title: say('channel_gone', { name }) },
		{ db, now: () => now }
	);
}

export function deleteChannel(id: string, db: Db = getDb(), now = new Date()): void {
	const row = getChannel(id, db);
	db.delete(notificationOutbox).where(eq(notificationOutbox.channelId, id)).run();
	db.delete(notificationChannel).where(eq(notificationChannel.id, id)).run();
	if (row) undeliveredOver(id, row.name, db, now);
}

export const testMessage = (locale: EventLanguage, now = new Date()): Message => ({
	kind: 'test',
	key: '',
	severity: 'info',
	state: 'oneshot',
	title: renderText(say('test'), locale),
	body: renderText(say('test_body'), locale),
	data: {},
	at: now.toISOString()
});

/** Sends a test straight through the channel, bypassing the outbox; records the outcome on the row. */
export async function testChannel(id: string, db: Db = getDb()): Promise<SendResult> {
	const row = getChannel(id, db);
	if (!row) throw new Error('channel not found');
	const result = await sendTo(row.kind, row.configEnc, testMessage(getRules(db).language));
	db.update(notificationChannel)
		.set(
			result.ok
				? { lastOkAt: new Date().toISOString(), lastError: null }
				: { lastError: storeReason(result.error) }
		)
		.where(eq(notificationChannel.id, id))
		.run();
	return result;
}

/** Validates a config for a kind before it is stored (used by the form actions). */
export const parseChannelConfig = <K extends ChannelKind>(
	kind: K,
	raw: unknown
): ChannelConfigs[K] => channelConfigs[kind].parse(raw) as ChannelConfigs[K];

let started = false;
export function startNotifications(): void {
	if (started) return;
	started = true;
	startRules();
	schedule(
		'notify.outbox',
		'* * * * *',
		() => {
			// not awaited: the scheduler skips a task that still runs, so one hanging channel would hold
			// the next minutes' messages of every other channel (the outbox skips a busy channel itself)
			void processOutbox(sender)
				.then((r) => {
					if (r.sent || r.failed || r.dead) log.info(r, 'notification outbox');
				})
				.catch((err: unknown) => log.error({ err }, 'notification outbox failed'));
			return Promise.resolve();
		},
		{ light: true }
	);
}
