// Form-action bodies of /notifications: parse, check the preconditions, run through the notification
// services, audit. Every mutation needs sudo mode; secrets and config values never reach the audit log.
import { eventText, renderText } from '#lib/server/notify/text.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { getDb } from '#lib/server/db/index.js';
import { pushSubscription } from '#lib/server/db/schema.js';
import { eq } from 'drizzle-orm';
import { setSetting, settingSchemas } from '#lib/server/settings.js';
import {
	createChannel,
	deleteChannel,
	getChannel,
	testChannel,
	updateChannel
} from '#lib/server/notify/index.js';
import { channelConfigs, decryptConfig } from '#lib/server/notify/channels/index.js';
import { removeSubscription } from '#lib/server/notify/channels/webpush.js';
import { removeHeartbeat, saveHeartbeat } from '#lib/server/notify/heartbeat.js';
import { clearEvents, getRules, notify, resolve } from '#lib/server/notify/events.js';
import {
	channelDelivery,
	clearChannelQueue,
	eventDeliveries,
	retryChannel
} from '#lib/server/notify/outbox.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import { CHANNEL_KINDS, EVENT_KINDS, SEVERITIES, type ChannelKind } from '#lib/shared/notify.js';
import {
	ALL_FIELD_NAMES,
	channelFields,
	DEFAULT_NTFY_URL,
	DEFAULT_SMTP_PORT,
	parseKinds,
	RULE_FLAGS,
	RULE_LIMITS,
	RULE_NUMBERS,
	secretFields
} from '#lib/notifications.js';
import { channelKindLabels } from '#lib/notification-labels.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'notify';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const channelId = z.string().regex(/^[0-9a-f-]{36}$/);

const fieldShape = Object.fromEntries(
	ALL_FIELD_NAMES.map((n) => [n, z.string().max(600).optional()])
);
const channelForm = z
	.object({
		id: channelId.optional(),
		kind: z.enum(CHANNEL_KINDS),
		name: z.string().trim().min(1).max(60),
		minSeverity: z.enum(SEVERITIES),
		enabled: bool,
		events: z.string().max(600),
		...fieldShape
	})
	.strict();
type ChannelForm = z.infer<typeof channelForm>;

const isHttps = (v: string): boolean => {
	try {
		return new URL(v).protocol === 'https:';
	} catch {
		return false;
	}
};
const recipients = (v: string): string[] =>
	v
		.split(/[,;\s]+/)
		.map((s) => s.trim())
		.filter((s) => s !== '');

/** The raw config object of a kind from the flat form fields. */
function candidate(
	kind: ChannelKind,
	f: Record<string, string | undefined>
): Record<string, unknown> {
	const t = (n: string) => (f[n] ?? '').trim();
	switch (kind) {
		case 'smtp':
			return {
				host: t('host'),
				port: t('port') === '' ? DEFAULT_SMTP_PORT : Number(t('port')),
				secure: f.secure === 'true',
				user: t('user'),
				password: f.password ?? '',
				from: t('from'),
				to: recipients(f.to ?? '').join(', '),
				allowPlaintext: f.allowPlaintext === 'true'
			};
		case 'telegram':
			return { botToken: t('botToken'), chatId: t('chatId') };
		case 'webhook':
			return { url: t('url'), secret: f.secret ?? '' };
		case 'ntfy':
			return {
				baseUrl: t('baseUrl') === '' ? DEFAULT_NTFY_URL : t('baseUrl'),
				topic: t('topic'),
				token: f.token ?? ''
			};
		case 'webpush':
			return {};
	}
}

/** Fields that fall back to a default when left blank. */
const DEFAULTED = ['port', 'baseUrl'];

const FIELD_MESSAGES: Record<string, () => string> = {
	port: m.notif_error_port,
	from: m.notif_error_email,
	to: m.notif_error_recipients,
	botToken: m.notif_error_bot_token,
	chatId: m.notif_error_chat_id,
	topic: m.notif_error_topic,
	url: m.notif_error_url,
	baseUrl: m.notif_error_url
};

/** Field errors of a config candidate; blank required fields say "required", the rest their own text. */
function configErrors(
	kind: ChannelKind,
	cfg: Record<string, unknown>,
	raw: Record<string, string | undefined>
): Record<string, string> {
	const fe: Record<string, string> = {};
	for (const f of channelFields(kind)) {
		if (f.required && !f.secret && (raw[f.name] ?? '').trim() === '' && !DEFAULTED.includes(f.name))
			fe[f.name] = m.notif_error_required();
	}
	const parsed = channelConfigs[kind].safeParse(cfg);
	if (!parsed.success)
		for (const issue of parsed.error.issues) {
			const key = String(issue.path[0] ?? '_form');
			fe[key] ??= (
				cfg[key] === '' ? m.notif_error_required : (FIELD_MESSAGES[key] ?? m.notif_error_field)
			)();
		}
	if (kind === 'webhook' && !fe.url && !isHttps(String(cfg.url))) fe.url = m.notif_error_https();
	if (kind === 'ntfy' && !fe.baseUrl && !isHttps(String(cfg.baseUrl)))
		fe.baseUrl = m.notif_error_https();
	if (kind === 'smtp' && !fe.to && recipients(String(cfg.to)).length > 10)
		fe.to = m.notif_error_recipients();
	// a login never goes over plain text
	if (
		kind === 'smtp' &&
		!fe.user &&
		cfg.allowPlaintext === true &&
		typeof cfg.user === 'string' &&
		cfg.user !== ''
	)
		fe.user = m.notif_error_plaintext_login();
	return fe;
}

export async function channelSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, channelForm);
	if (!parsed.data) {
		const fe: Record<string, string> = {};
		for (const key of Object.keys(parsed.fieldErrors))
			fe[key] = key === 'name' ? m.notif_error_name() : m.notif_error_field();
		return invalid('channelSave', m.notif_error_invalid(), fe);
	}
	const d: ChannelForm = parsed.data;
	const events = parseKinds(d.events, EVENT_KINDS);
	if (!events)
		return invalid('channelSave', m.notif_error_invalid(), { events: m.notif_error_events() });
	const raw = Object.fromEntries(
		ALL_FIELD_NAMES.map((n) => [n, (d as Record<string, unknown>)[n] as string | undefined])
	);
	const row = d.id ? getChannel(d.id) : undefined;
	if (d.id && !row) return invalid('channelSave', m.notif_error_channel_gone());
	if (row && row.kind !== d.kind) return invalid('channelSave', m.notif_error_invalid());
	const cfg = candidate(d.kind, raw);
	// a blank secret keeps the stored one, so the stored value is what gets validated
	const checked = { ...cfg };
	if (row) {
		const current = decryptConfig(row.kind, row.configEnc) as Record<string, unknown>;
		for (const s of secretFields(row.kind)) if (checked[s] === '') checked[s] = current[s];
	}
	const fe = configErrors(d.kind, checked, raw);
	if (Object.keys(fe).length > 0) return invalid('channelSave', m.notif_error_invalid(), fe);
	const common = { name: d.name, events, minSeverity: d.minSeverity, enabled: d.enabled };
	return guarded(
		event,
		AREA,
		row ? 'channel.update' : 'channel.create',
		d.name,
		() => {
			if (row) {
				updateChannel(row.id, { ...common, config: cfg });
				return { id: row.id, name: d.name, created: false };
			}
			const made = createChannel({ kind: d.kind, config: cfg, ...common });
			return { id: made.id, name: d.name, created: true };
		},
		{ kind: d.kind }
	);
}

const idForm = z.object({ id: channelId }).strict();

export async function channelFlagAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: channelId, value: bool }).strict());
	if (!parsed.data) return invalid('channelFlag', m.notif_error_invalid());
	const { id, value } = parsed.data;
	const row = getChannel(id);
	if (!row) return invalid('channelFlag', m.notif_error_channel_gone());
	return guarded(
		event,
		AREA,
		'channel.flag',
		row.name,
		() => {
			updateChannel(id, { enabled: value });
			return { name: row.name, value };
		},
		{ value }
	);
}

export async function channelTestAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, idForm);
	if (!parsed.data) return invalid('channelTest', m.notif_error_invalid());
	const row = getChannel(parsed.data.id);
	if (!row) return invalid('channelTest', m.notif_error_channel_gone());
	const label = channelKindLabels[row.kind]();
	const outcome = await guarded(
		event,
		AREA,
		'channel.test',
		row.name,
		async () => {
			const r = await testChannel(row.id);
			if (!r.ok) throw new Error(renderText(r.error));
			return { name: row.name, kind: label };
		},
		{ kind: row.kind }
	);
	return outcome.ok
		? outcome
		: { ...outcome, error: m.notif_test_failed({ kind: label, error: outcome.error }) };
}

export async function channelDeleteAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, idForm);
	if (!parsed.data) return invalid('channelDelete', m.notif_error_invalid());
	const row = getChannel(parsed.data.id);
	if (!row) return invalid('channelDelete', m.notif_error_channel_gone());
	const pending = channelDelivery().get(row.id)?.pending ?? 0;
	return guarded(
		event,
		AREA,
		'channel.delete',
		row.name,
		() => {
			deleteChannel(row.id);
			return { name: row.name };
		},
		{ kind: row.kind, pending }
	);
}

export async function channelRetryAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, idForm);
	if (!parsed.data) return invalid('channelRetry', m.notif_error_invalid());
	const row = getChannel(parsed.data.id);
	if (!row) return invalid('channelRetry', m.notif_error_channel_gone());
	if (retryChannelPreview(row.id) === 0) return invalid('channelRetry', m.notif_error_retry_none());
	return guarded(event, AREA, 'channel.retry', row.name, () => ({
		name: row.name,
		count: retryChannel(row.id)
	}));
}
export async function channelClearAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, idForm);
	if (!parsed.data) return invalid('channelClear', m.notif_error_invalid());
	const row = getChannel(parsed.data.id);
	if (!row) return invalid('channelClear', m.notif_error_channel_gone());
	if (retryChannelPreview(row.id) === 0) return invalid('channelClear', m.notif_error_clear_none());
	return guarded(event, AREA, 'channel.clear', row.name, () => ({
		name: row.name,
		count: clearChannelQueue(row.id)
	}));
}

/** Rows a retry would touch, so "nothing to retry" is reported instead of a silent success. */
const retryChannelPreview = (id: string): number => {
	const d = channelDelivery().get(id);
	return (d?.pending ?? 0) + (d?.dead ?? 0);
};

const ruleNumber = (key: keyof typeof RULE_LIMITS) =>
	z.coerce.number().int().min(RULE_LIMITS[key].min).max(RULE_LIMITS[key].max);

/** An hour of the day, or empty: no quiet hours. */
const quietHour = z
	.union([z.literal(''), z.coerce.number().int().min(0).max(23)])
	.optional()
	.transform((v) => (v === '' || v === undefined ? null : v));

const rulesForm = z
	.object(
		Object.fromEntries(RULE_NUMBERS.map((k) => [k, ruleNumber(k)])) as Record<
			keyof typeof RULE_LIMITS,
			ReturnType<typeof ruleNumber>
		>
	)
	.extend({ language: z.enum(['tr', 'en']), quietFrom: quietHour, quietTo: quietHour })
	.strict();

export async function rulesSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, rulesForm);
	if (!parsed.data) {
		const fe: Record<string, string> = {};
		for (const key of Object.keys(parsed.fieldErrors)) {
			const limit = RULE_LIMITS[key as keyof typeof RULE_LIMITS];
			fe[key] = limit
				? m.notif_error_rule_range({ min: limit.min, max: limit.max })
				: m.notif_error_field();
		}
		return invalid('rulesSave', m.notif_error_invalid(), fe);
	}
	if (parsed.data.appDiskCriticalPercent < parsed.data.appDiskPercent)
		return invalid('rulesSave', m.notif_error_invalid(), {
			appDiskCriticalPercent: m.notif_error_app_disk_order()
		});
	const { quietFrom, quietTo } = parsed.data;
	if (quietFrom !== null && (quietTo === null || quietTo === quietFrom))
		return invalid('rulesSave', m.notif_error_invalid(), { quietTo: m.notif_error_quiet() });
	const next = settingSchemas.notify_rules.parse({
		...getRules(),
		...parsed.data,
		quietTo: quietFrom === null ? null : quietTo
	});
	return guarded(event, AREA, 'rules.save', 'rules', () => {
		setSetting('notify_rules', next);
		return {};
	});
}

export async function ruleFlagAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ flag: z.enum(RULE_FLAGS), value: bool }).strict()
	);
	if (!parsed.data) return invalid('ruleFlag', m.notif_error_invalid());
	const { flag, value } = parsed.data;
	return guarded(
		event,
		AREA,
		'rules.flag',
		flag,
		() => {
			setSetting('notify_rules', { ...getRules(), [flag]: value });
			return { flag, value };
		},
		{ value }
	);
}

export async function heartbeatSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ url: z.url({ protocol: /^https$/ }).max(500) }).strict()
	);
	if (!parsed.data)
		return invalid('heartbeatSave', m.notif_error_invalid(), { url: m.heartbeat_error_url() });
	const error = await saveHeartbeat(parsed.data.url);
	if (error)
		return invalid('heartbeatSave', m.notif_error_invalid(), {
			url: m.heartbeat_error_call({ error })
		});
	// the address is a secret of the watching service: the log names only its host
	return guarded(event, AREA, 'heartbeat.save', new URL(parsed.data.url).host, () => ({}));
}

export async function heartbeatRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	return guarded(event, AREA, 'heartbeat.remove', 'heartbeat', () => {
		removeHeartbeat();
		return {};
	});
}

export async function eventResolveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: z.coerce.number().int().positive() }).strict()
	);
	if (!parsed.data) return invalid('eventResolve', m.notif_error_invalid());
	const row = getDb()
		.select()
		.from(notificationEvent)
		.where(eq(notificationEvent.id, parsed.data.id))
		.get();
	if (!row || row.state !== 'firing') return invalid('eventResolve', m.notif_error_event_gone());
	return guarded(event, AREA, 'event.resolve', `${row.kind}:${row.key}`, () => {
		resolve(row.kind as (typeof EVENT_KINDS)[number], row.key, {
			title: m.notif_resolved_title({ title: eventText(row).title }),
			data: { manual: true }
		});
		return { title: eventText(row).title };
	});
}

/** Removes every settled event and its delivery history; open alerts stay. */
export async function eventsClearAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	return guarded(event, AREA, 'events.clear', 'events', () => ({ deleted: clearEvents() }));
}

const testEventForm = z
	.object({ severity: z.enum(SEVERITIES), text: z.string().trim().max(200).default('') })
	.strict();

export async function eventTestAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, testEventForm);
	if (!parsed.data) return invalid('eventTest', m.notif_error_invalid(), parsed.fieldErrors);
	const { severity, text } = parsed.data;
	return guarded(
		event,
		AREA,
		'event.test',
		severity,
		() => {
			const row = notify('test', {
				severity,
				title: m.notif_test_event_title(),
				body: text === '' ? m.notif_test_event_body() : text
			});
			return { queued: eventDeliveries([row.id]).get(row.id)?.queued ?? 0 };
		},
		{ severity }
	);
}

export async function pushRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: channelId }).strict());
	if (!parsed.data) return invalid('pushRemove', m.notif_error_invalid());
	const sub = getDb()
		.select()
		.from(pushSubscription)
		.where(eq(pushSubscription.id, parsed.data.id))
		.get();
	if (!sub) return invalid('pushRemove', m.notif_error_sub_gone());
	return guarded(event, AREA, 'push.remove', new URL(sub.endpoint).hostname, () => {
		removeSubscription(sub.endpoint);
		return {};
	});
}
