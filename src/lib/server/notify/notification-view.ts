// Read side of the Notifications page: one loader per tab that turns the notification services into
// the plain view models the components render, plus the attention count the panel home shows.
import { kindsOf, openAlertCount } from '#lib/server/notify/events.js';
import { eventText, readReason } from '#lib/server/notify/text.js';
import { and, desc, eq } from 'drizzle-orm';
import { getDb } from '#lib/server/db/index.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import { listChannels, publicConfig, type ChannelRow } from '#lib/server/notify/index.js';
import {
	clearableEvents,
	getRules,
	openEvents,
	type EventRow,
	type NotifyRules
} from '#lib/server/notify/events.js';
import { heartbeatState, type HeartbeatState } from '#lib/server/notify/heartbeat.js';
import { channelDelivery, eventDeliveries } from '#lib/server/notify/outbox.js';
import {
	listSubscriptions,
	PushKeysUnreadable,
	vapidKeys
} from '#lib/server/notify/channels/webpush.js';
import {
	channelFields,
	deliveryState,
	endpointHost,
	secretFields,
	type NotificationTab,
	type SeverityFilter
} from '#lib/notifications.js';
import type { ChannelKind, EventKind, EventState, Severity } from '#lib/shared/notify.js';

export const RECENT_LIMIT = 50;

export type ChannelView = {
	id: string;
	name: string;
	kind: ChannelKind;
	enabled: boolean;
	minSeverity: Severity;
	/** `null` = every kind. */
	kinds: EventKind[] | null;
	/** The stored choice of events does not read: nothing is sent until it is made again. */
	kindsDamaged: boolean;
	/** Non-secret config values by field name, as strings; booleans as "true"/"false". */
	values: Record<string, string>;
	secretsSet: Record<string, boolean>;
	pending: number;
	dead: number;
	lastError: string | null;
	lastOkAt: string | null;
};
export type EventView = {
	id: number;
	kind: EventKind;
	severity: Severity;
	state: EventState;
	title: string;
	body: string;
	count: number;
	firedAt: string;
	resolvedAt: string | null;
	/** Told no more until it ends. */
	silenced: boolean;
	/** Delivered / queued outbox rows; null when the event reached no channel. */
	delivery: { sent: number; queued: number } | null;
};
export type PushView = {
	/** null: the stored keys do not read, nothing can be sent until new ones are made. */
	publicKey: string | null;
	subscriptions: { id: string; host: string; userAgent: string; createdAt: string }[];
};
export type NotificationData = {
	channels: ChannelView[] | null;
	rules: NotifyRules | null;
	heartbeat: HeartbeatState | null;
	events: { open: EventView[]; recent: EventView[]; clearable: number } | null;
	push: PushView | null;
};

export function channelView(
	row: ChannelRow,
	delivery: { pending: number; dead: number } | undefined
): ChannelView {
	const cfg = publicConfig(row);
	const values: Record<string, string> = {};
	const secretsSet: Record<string, boolean> = {};
	for (const f of channelFields(row.kind)) {
		if (f.secret) secretsSet[f.name] = cfg[`${f.name}Set`] === true;
		else values[f.name] = cfg[f.name] === undefined ? '' : String(cfg[f.name]);
	}
	for (const f of secretFields(row.kind)) secretsSet[f] ??= false;
	const stored = kindsOf(row);
	return {
		id: row.id,
		name: row.name,
		kind: row.kind,
		enabled: row.enabled,
		minSeverity: row.minSeverity,
		kinds: stored?.includes('*') ? null : ((stored ?? []) as EventKind[]),
		kindsDamaged: stored === null,
		values,
		secretsSet,
		pending: delivery?.pending ?? 0,
		dead: delivery?.dead ?? 0,
		lastError: readReason(row.lastError),
		lastOkAt: row.lastOkAt
	};
}

export function eventViews(
	rows: EventRow[],
	deliveries = eventDeliveries(rows.map((r) => r.id)),
	full = true
): EventView[] {
	return rows.map((e) => {
		const d = deliveries.get(e.id);
		return {
			id: e.id,
			kind: e.kind as EventKind,
			severity: e.severity,
			state: e.state,
			...eventText(e, full),
			count: e.count,
			firedAt: e.firedAt,
			resolvedAt: e.resolvedAt,
			silenced: e.silencedAt !== null,
			delivery: d ? { sent: d.sent, queued: d.queued } : null
		};
	});
}

function recentRows(severity: SeverityFilter): EventRow[] {
	return getDb()
		.select()
		.from(notificationEvent)
		.where(severity === 'all' ? undefined : and(eq(notificationEvent.severity, severity)))
		.orderBy(desc(notificationEvent.firedAt), desc(notificationEvent.id))
		.limit(RECENT_LIMIT)
		.all();
}

export function loadNotifications(
	tab: NotificationTab,
	severity: SeverityFilter,
	/** For an administrator; the others read what happened without the words of what failed. */
	full = true
): NotificationData {
	const out: NotificationData = {
		channels: null,
		rules: null,
		heartbeat: null,
		events: null,
		push: null
	};
	if (tab === 'channels') {
		const delivery = channelDelivery();
		out.channels = listChannels().map((c) => channelView(c, delivery.get(c.id)));
	} else if (tab === 'rules') {
		out.rules = getRules();
		out.heartbeat = heartbeatState();
	} else if (tab === 'events') {
		const open = openEvents(undefined, severity === 'all' ? undefined : severity);
		const recent = recentRows(severity);
		const all = [...new Set([...open, ...recent].map((e) => e.id))];
		const deliveries = eventDeliveries(all);
		out.events = {
			open: eventViews(open, deliveries, full),
			recent: eventViews(recent, deliveries, full),
			clearable: clearableEvents()
		};
	} else {
		out.push = {
			publicKey: readableKey(),
			subscriptions: listSubscriptions()
				.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
				.map((s) => ({
					id: s.id,
					host: endpointHost(s.endpoint),
					userAgent: s.userAgent,
					createdAt: s.createdAt
				}))
		};
	}
	return out;
}

function readableKey(): string | null {
	try {
		return vapidKeys().publicKey;
	} catch (e) {
		if (e instanceof PushKeysUnreadable) return null;
		throw e;
	}
}

/** Channels that are on but do not deliver: an alert about anything else would not arrive. */
export function brokenChannels(): string[] {
	const delivery = channelDelivery();
	return listChannels()
		.filter((c) => {
			const { pending = 0, dead = 0 } = delivery.get(c.id) ?? {};
			return (
				c.enabled && (c.lastError !== null || deliveryState({ ...c, pending, dead }) === 'dead')
			);
		})
		.map((c) => c.name);
}

export { openAlertCount };
