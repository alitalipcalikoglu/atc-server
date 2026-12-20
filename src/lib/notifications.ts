// Pure helpers for the Notifications page: tabs, per-kind channel field lists, rule limits, the
// webhook contract shown to the admin, delivery classification and the small browser-push helpers.
import type { Tone } from '#lib/components/app/tone.js';
import type { ChannelKind, EventKind, Severity } from '#lib/shared/notify.js';
import { SEVERITIES, severityRank } from '#lib/shared/notify.js';

export const NOTIFICATION_TABS = ['channels', 'rules', 'events', 'browser'] as const;
export type NotificationTab = (typeof NOTIFICATION_TABS)[number];

export const SEVERITY_FILTERS = ['all', ...SEVERITIES] as const;
export type SeverityFilter = (typeof SEVERITY_FILTERS)[number];

/** Highest first: critical, warning, info. */
export const SEVERITIES_DESC: readonly Severity[] = [...SEVERITIES].sort(
	(a, b) => severityRank[b] - severityRank[a]
);

export const severityTone = (s: Severity): Tone =>
	s === 'critical' ? 'err' : s === 'warning' ? 'warn' : 'info';

export type FieldType = 'text' | 'number' | 'boolean';
export type ChannelField = { name: string; type: FieldType; secret?: boolean; required?: boolean };

/** The form fields of each channel kind, in display order. `secret` fields are write-only. */
export const CHANNEL_FIELDS: Record<ChannelKind, readonly ChannelField[]> = {
	smtp: [
		{ name: 'host', type: 'text', required: true },
		{ name: 'port', type: 'number', required: true },
		{ name: 'secure', type: 'boolean' },
		{ name: 'user', type: 'text' },
		{ name: 'password', type: 'text', secret: true },
		{ name: 'from', type: 'text', required: true },
		{ name: 'to', type: 'text', required: true },
		{ name: 'allowPlaintext', type: 'boolean' }
	],
	telegram: [
		{ name: 'botToken', type: 'text', secret: true, required: true },
		{ name: 'chatId', type: 'text', required: true }
	],
	webhook: [
		{ name: 'url', type: 'text', required: true },
		{ name: 'secret', type: 'text', secret: true }
	],
	ntfy: [
		{ name: 'baseUrl', type: 'text', required: true },
		{ name: 'topic', type: 'text', secret: true, required: true },
		{ name: 'token', type: 'text', secret: true }
	],
	webpush: []
};
export const channelFields = (kind: ChannelKind): readonly ChannelField[] => CHANNEL_FIELDS[kind];
export const secretFields = (kind: ChannelKind): string[] =>
	CHANNEL_FIELDS[kind].filter((f) => f.secret).map((f) => f.name);
export const ALL_FIELD_NAMES = [
	...new Set(Object.values(CHANNEL_FIELDS).flatMap((fs) => fs.map((f) => f.name)))
];

export const DEFAULT_SMTP_PORT = 587;
export const DEFAULT_NTFY_URL = 'https://ntfy.sh';

/** Limits of the alert rules, shared by the form and the action (a spec ties them to the setting schema). */
export const RULE_LIMITS = {
	diskPercent: { min: 50, max: 99 },
	cpuPercent: { min: 50, max: 100 },
	memoryPercent: { min: 50, max: 100 },
	sustainMinutes: { min: 1, max: 60 },
	repeatMinutes: { min: 0, max: 1440 },
	certDays: { min: 1, max: 30 },
	appDiskPercent: { min: 50, max: 99 },
	appDiskCriticalPercent: { min: 50, max: 100 },
	appMemoryPercent: { min: 50, max: 99 },
	failedLogins: { min: 3, max: 100 }
} as const;
export type RuleNumber = keyof typeof RULE_LIMITS;
export const RULE_NUMBERS = Object.keys(RULE_LIMITS) as RuleNumber[];
export const RULE_FLAGS = [
	'notifyCrashes',
	'notifyDeploys',
	'notifyBackups',
	'notifySecurityUpdates'
] as const;
export type RuleFlag = (typeof RULE_FLAGS)[number];
/** Points below the threshold at which an alert resolves again. */
export const HYSTERESIS_POINTS = 5;

/** Points below its warning share at which an app's memory counts as fine again: it moves more than a disk. */
export const APP_MEMORY_CLEAR_POINTS = 10;

/** What the admin needs to build a receiver; shown as a code block next to the webhook fields. */
export const WEBHOOK_HEADERS_EXAMPLE = [
	'X-ATC-Signature-256: sha256=HMAC_SHA256(secret, "<ts>.<body>")',
	'X-ATC-Timestamp: <ts>',
	'X-ATC-Event: alert.firing | alert.resolved',
	'X-ATC-Delivery: <uuid, the same on every retry>'
].join('\n');
/** The example body carries the app name set in the general settings, as real deliveries do. */
export const webhookBodyExample = (app: string): string =>
	JSON.stringify(
		{
			event: 'alert.firing',
			kind: 'disk.high',
			key: '/',
			severity: 'warning',
			state: 'firing',
			title: 'Disk / is 91% full',
			body: '4.2 GiB free',
			data: {},
			at: '2026-12-14T10:00:00.000Z',
			host: 'srv1',
			app,
			url: 'https://panel.example.com'
		},
		null,
		2
	);

export const webhookExample = (app: string): string =>
	`${WEBHOOK_HEADERS_EXAMPLE}\n\n${webhookBodyExample(app)}`;

export type ActiveNotice =
	| null
	| { kind: 'add' }
	| { kind: 'edit'; id: string }
	| { kind: 'delete'; id: string; name: string; pending: number }
	| { kind: 'clear'; id: string; name: string; pending: number; dead: number }
	| { kind: 'testEvent' };

export type DeliveryState = 'dead' | 'pending' | 'error' | 'ok' | 'idle';
/** How a channel is doing: dead rows beat waiting rows beat a remembered error. */
export function deliveryState(c: {
	pending: number;
	dead: number;
	lastError: string | null;
	lastOkAt: string | null;
}): DeliveryState {
	if (c.dead > 0) return 'dead';
	if (c.pending > 0) return 'pending';
	if (c.lastError) return 'error';
	return c.lastOkAt ? 'ok' : 'idle';
}
export const deliveryTone = (s: DeliveryState): Tone =>
	s === 'dead' ? 'err' : s === 'pending' || s === 'error' ? 'warn' : s === 'ok' ? 'ok' : 'muted';

/** Host of a push endpoint ("fcm.googleapis.com"); an unparsable value is shown as it is, shortened. */
export function endpointHost(endpoint: string): string {
	try {
		return new URL(endpoint).hostname;
	} catch {
		return endpoint.length > 40 ? `${endpoint.slice(0, 37)}...` : endpoint;
	}
}

/** "Chrome · Linux" from a user agent; an unknown agent is cut to 40 characters. */
export function shortUserAgent(ua: string): string {
	const browser = /Edg\//.test(ua)
		? 'Edge'
		: /OPR\/|Opera/.test(ua)
			? 'Opera'
			: /Firefox\//.test(ua)
				? 'Firefox'
				: /Chrome\/|Chromium\//.test(ua)
					? 'Chrome'
					: /Safari\//.test(ua)
						? 'Safari'
						: null;
	const os = /Android/.test(ua)
		? 'Android'
		: /iPhone|iPad|iOS/.test(ua)
			? 'iOS'
			: /Windows/.test(ua)
				? 'Windows'
				: /Mac OS X|Macintosh/.test(ua)
					? 'macOS'
					: /Linux/.test(ua)
						? 'Linux'
						: null;
	if (browser && os) return `${browser} · ${os}`;
	if (browser ?? os) return (browser ?? os)!;
	return ua.length > 40 ? `${ua.slice(0, 37)}...` : ua;
}

/** True when a subscription was made with this application server key. */
export function sameKey(made: ArrayBuffer | null, key: Uint8Array): boolean {
	if (!made || made.byteLength !== key.length) return false;
	const a = new Uint8Array(made);
	return a.every((b, i) => b === key[i]);
}

/** The base64url VAPID public key as the bytes `pushManager.subscribe` wants. */
export function urlBase64ToBytes(value: string): Uint8Array<ArrayBuffer> {
	const padded = value + '='.repeat((4 - (value.length % 4)) % 4);
	const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
	const out = new Uint8Array(new ArrayBuffer(raw.length));
	for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
	return out;
}

export const isEventKind = (v: string, kinds: readonly EventKind[]): v is EventKind =>
	(kinds as readonly string[]).includes(v);

/** The `events` form value: `*` for all kinds, else the comma list; empty when nothing is selected. */
export const kindsValue = (all: boolean, selected: readonly string[]): string =>
	all ? '*' : selected.join(',');
export function parseKinds(value: string, kinds: readonly EventKind[]): EventKind[] | ['*'] | null {
	const v = value.trim();
	if (v === '*') return ['*'];
	const list = [
		...new Set(
			v
				.split(',')
				.map((s) => s.trim())
				.filter((s) => s !== '')
		)
	];
	if (list.length === 0 || !list.every((k) => isEventKind(k, kinds))) return null;
	return list;
}
