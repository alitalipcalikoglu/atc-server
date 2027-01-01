import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	audits: [] as { action: string; detail?: unknown }[]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string, _target?: string, detail?: unknown) =>
		state.audits.push({ action, detail })
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('#lib/server/config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64')
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));

import {
	channelDeleteAction,
	channelFlagAction,
	channelRetryAction,
	channelSaveAction,
	channelTestAction,
	eventResolveAction,
	eventTestAction,
	pushKeysAction,
	pushRemoveAction,
	ruleFlagAction,
	rulesSaveAction
} from './notification-actions.js';
import { getChannel, listChannels, publicConfig } from './index.js';
import { fakeSent } from '#lib/server/notify/channels/index.js';
import { fire, getRules, openEvents } from './events.js';
import { saveSubscription } from '#lib/server/notify/channels/webpush.js';
import { loadNotifications, openAlertCount } from './notification-view.js';
import { setSetting, settingSchemas } from '#lib/server/settings.js';
import { EVENT_KINDS } from '#lib/shared/notify.js';
import { RULE_LIMITS } from '#lib/notifications.js';
import { notificationOutbox } from '#lib/server/db/schema.js';
import { eq } from 'drizzle-orm';
import { recentEvents, testDb } from '#lib/server/db/db-testing.js';

function event(fields: Record<string, string> = {}) {
	return {
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/notifications'),
		request: new Request('http://x/notifications', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		getClientAddress: () => '127.0.0.1'
	} as unknown as RequestEvent;
}
const webhook = (over: Record<string, string> = {}) => ({
	kind: 'webhook',
	name: 'Hook',
	minSeverity: 'info',
	enabled: 'true',
	events: '*',
	url: 'https://hooks.example.com/atc',
	secret: 'topsecret-value',
	...over
});
type Fail = { ok: false; error: string; fieldErrors: Record<string, string> };
const ok = async (fields: Record<string, string>) => {
	const r = await channelSaveAction(event(fields));
	expect(r).toMatchObject({ ok: true });
	return listChannels(state.db!).at(-1)!;
};

describe('notification actions', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		const db = testDb();
		state.db = db;
		state.audits.length = 0;
		fakeSent.length = 0;
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
	});

	it('refuses a plain http webhook url and accepts https', async () => {
		const bad = (await channelSaveAction(
			event(webhook({ url: 'http://hooks.example.com/x' }))
		)) as Fail;
		expect(bad.ok).toBe(false);
		expect(bad.fieldErrors.url).toBeTruthy();
		expect(listChannels(state.db!)).toHaveLength(0);
		const ch = await ok(webhook());
		expect(ch).toMatchObject({ kind: 'webhook', name: 'Hook', enabled: true });
		expect(state.audits.map((a) => a.action)).toContain('notify.channel.create');
		expect(JSON.stringify(state.audits)).not.toContain('topsecret');
	});

	// regression: the list of events outgrew the length the form took: a channel for all but one of them
	// could not be saved, and nothing said why
	it('takes every choice of events there is', async () => {
		const events = EVENT_KINDS.slice(1).join(',');
		expect(await ok(webhook({ events }))).toMatchObject({ kind: 'webhook' });
	});

	it('never lets a mail channel that logs in send unencrypted; stores the opt-out without a login', async () => {
		const mail = (over: Record<string, string>) => ({
			kind: 'smtp',
			name: 'Mail',
			minSeverity: 'info',
			enabled: 'true',
			events: '*',
			host: 'smtp.example.com',
			port: '25',
			from: 'atc@example.com',
			to: 'ops@example.com',
			...over
		});
		const bad = (await channelSaveAction(
			event(mail({ user: 'atc', password: 'pw-secret', allowPlaintext: 'true' }))
		)) as Fail;
		expect(bad.ok).toBe(false);
		expect(bad.fieldErrors.user).toBeTruthy();
		expect(listChannels(state.db!)).toHaveLength(0);
		const relay = await ok(mail({ allowPlaintext: 'true' }));
		expect(publicConfig(relay).allowPlaintext).toBe(true);
		// off unless asked for
		const strict = await ok(mail({ name: 'Strict' }));
		expect(publicConfig(strict).allowPlaintext).toBe(false);
	});

	it('validates every kind and reports required, format and event errors', async () => {
		const smtp = (await channelSaveAction(
			event({
				kind: 'smtp',
				name: 'Mail',
				minSeverity: 'info',
				enabled: 'true',
				events: '*',
				host: '',
				port: '70000',
				from: 'nope',
				to: ''
			})
		)) as Fail;
		expect(Object.keys(smtp.fieldErrors)).toEqual(
			expect.arrayContaining(['host', 'port', 'from', 'to'])
		);
		const tg = (await channelSaveAction(
			event({
				kind: 'telegram',
				name: 'T',
				minSeverity: 'info',
				enabled: 'true',
				events: '*',
				botToken: 'x',
				chatId: 'abc'
			})
		)) as Fail;
		expect(Object.keys(tg.fieldErrors)).toEqual(expect.arrayContaining(['botToken', 'chatId']));
		const noEvents = (await channelSaveAction(event(webhook({ events: '' })))) as Fail;
		expect(noEvents.fieldErrors.events).toBeTruthy();
		const noName = (await channelSaveAction(event(webhook({ name: ' ' })))) as Fail;
		expect(noName.fieldErrors.name).toBeTruthy();
		const unknown = await channelSaveAction(event({ ...webhook(), extra: '1' }));
		expect(unknown).toMatchObject({ ok: false });
		const ntfy = await ok({
			kind: 'ntfy',
			name: 'Phone',
			minSeverity: 'warning',
			enabled: 'false',
			events: 'disk.high,cpu.high',
			baseUrl: '',
			topic: 'my-topic',
			token: ''
		});
		expect(JSON.parse(ntfy.events)).toEqual(['disk.high', 'cpu.high']);
		expect(ntfy).toMatchObject({ enabled: false, minSeverity: 'warning' });
		expect(publicConfig(ntfy)).toMatchObject({
			baseUrl: 'https://ntfy.sh',
			topicSet: true,
			topic: null
		});
	});

	it('keeps a stored secret when the edit leaves it blank and replaces it otherwise', async () => {
		const ch = await ok({
			kind: 'telegram',
			name: 'Ops',
			minSeverity: 'info',
			enabled: 'true',
			events: '*',
			botToken: '123456789:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789abc',
			chatId: '-100123'
		});
		const edit = (over: Record<string, string>) =>
			channelSaveAction(
				event({
					id: ch.id,
					kind: 'telegram',
					name: 'Ops 2',
					minSeverity: 'critical',
					enabled: 'true',
					events: '*',
					botToken: '',
					chatId: '-100123',
					...over
				})
			);
		expect(await edit({})).toMatchObject({ ok: true, created: false });
		expect(getChannel(ch.id, state.db!)).toMatchObject({ name: 'Ops 2', minSeverity: 'critical' });
		expect(publicConfig(getChannel(ch.id, state.db!)!)).toMatchObject({ botTokenSet: true });
		const replaced = await edit({ botToken: '987654321:ZZZdefGHIjklMNOpqrSTUvwxYZ0123456789abc' });
		expect(replaced).toMatchObject({ ok: true });
		expect(getChannel(ch.id, state.db!)!.configEnc).not.toBe(ch.configEnc);
		expect(await edit({ kind: 'webhook' })).toMatchObject({ ok: false });
		expect(await edit({ id: '00000000-0000-0000-0000-000000000000' })).toMatchObject({ ok: false });
	});

	it('toggles, tests, retries and deletes a channel with audit rows', async () => {
		const ch = await ok(webhook());
		expect(await channelFlagAction(event({ id: ch.id, value: 'false' }))).toMatchObject({
			ok: true
		});
		expect(getChannel(ch.id, state.db!)!.enabled).toBe(false);
		expect(await channelTestAction(event({ id: ch.id }))).toMatchObject({ ok: true });
		expect(fakeSent).toHaveLength(1);
		expect(await channelRetryAction(event({ id: ch.id }))).toMatchObject({ ok: false });

		state
			.db!.insert(notificationOutbox)
			.values({
				channelId: ch.id,
				payload: '{}',
				status: 'dead',
				attempts: 5,
				nextAt: new Date().toISOString(),
				createdAt: new Date().toISOString()
			})
			.run();
		expect(loadNotifications('channels', 'all').channels![0]).toMatchObject({
			dead: 1,
			pending: 0
		});
		expect(await channelRetryAction(event({ id: ch.id }))).toMatchObject({ ok: true, count: 1 });
		const row = state
			.db!.select()
			.from(notificationOutbox)
			.where(eq(notificationOutbox.channelId, ch.id))
			.get();
		expect(row).toMatchObject({ status: 'pending', attempts: 0 });

		expect(await channelDeleteAction(event({ id: ch.id }))).toMatchObject({
			ok: true,
			name: 'Hook'
		});
		expect(listChannels(state.db!)).toHaveLength(0);
		expect(state.db!.select().from(notificationOutbox).all()).toHaveLength(0);
		expect(await channelDeleteAction(event({ id: ch.id }))).toMatchObject({ ok: false });
		expect(state.audits.map((a) => a.action)).toEqual(
			expect.arrayContaining([
				'notify.channel.flag',
				'notify.channel.test',
				'notify.channel.retry',
				'notify.channel.delete'
			])
		);
	});

	it('keeps the rule limits in step with the settings schema', () => {
		const shape = settingSchemas.notify_rules;
		for (const [key, { min, max }] of Object.entries(RULE_LIMITS)) {
			expect(shape.safeParse({ [key]: min }).success, `${key} min`).toBe(true);
			expect(shape.safeParse({ [key]: max }).success, `${key} max`).toBe(true);
			expect(shape.safeParse({ [key]: min - 1 }).success, `${key} below`).toBe(false);
			expect(shape.safeParse({ [key]: max + 1 }).success, `${key} above`).toBe(false);
		}
		expect(z.object({}).safeParse({}).success).toBe(true);
	});

	it('validates and saves the rules and applies the boolean flags', async () => {
		const fields = {
			diskPercent: '85',
			cpuPercent: '90',
			memoryPercent: '90',
			sustainMinutes: '10',
			repeatMinutes: '0',
			certDays: '14',
			appDiskPercent: '70',
			appDiskCriticalPercent: '90',
			appMemoryPercent: '80',
			failedLogins: '20',
			language: 'en'
		};
		const bad = (await rulesSaveAction(
			event({ ...fields, diskPercent: '20', repeatMinutes: 'x' })
		)) as Fail;
		expect(Object.keys(bad.fieldErrors)).toEqual(
			expect.arrayContaining(['diskPercent', 'repeatMinutes'])
		);
		expect(await rulesSaveAction(event({ ...fields, extra: '1' }))).toMatchObject({ ok: false });
		// the critical share below the warning would skip the warning
		const order = (await rulesSaveAction(
			event({ ...fields, appDiskCriticalPercent: '60' })
		)) as Fail;
		expect(Object.keys(order.fieldErrors)).toEqual(['appDiskCriticalPercent']);
		expect(await rulesSaveAction(event(fields))).toMatchObject({ ok: true });
		expect(getRules(state.db!)).toMatchObject({
			diskPercent: 85,
			certDays: 14,
			appDiskPercent: 70,
			appDiskCriticalPercent: 90,
			appMemoryPercent: 80,
			repeatMinutes: 0,
			language: 'en'
		});
		expect(await ruleFlagAction(event({ flag: 'notifyBackups', value: 'false' }))).toMatchObject({
			ok: true
		});
		expect(getRules(state.db!)).toMatchObject({ notifyBackups: false, diskPercent: 85 });
		expect(await ruleFlagAction(event({ flag: 'diskPercent', value: 'false' }))).toMatchObject({
			ok: false
		});
	});

	it('fires a test event to matching channels, resolves open events and counts alerts', async () => {
		await ok(webhook());
		await ok(webhook({ name: 'Critical only', minSeverity: 'critical' }));
		expect(await eventTestAction(event({ severity: 'info', text: 'hello' }))).toMatchObject({
			ok: true,
			queued: 1
		});
		expect(await eventTestAction(event({ severity: 'critical' }))).toMatchObject({ queued: 2 });
		expect(await eventTestAction(event({ severity: 'loud' }))).toMatchObject({ ok: false });
		expect(recentEvents(10, state.db!).filter((e) => e.kind === 'test')).toHaveLength(2);

		fire('disk.high', '/', { severity: 'warning', title: 'Disk / is 91% full' }, { db: state.db! });
		fire('cpu.high', 'cpu', { severity: 'info', title: 'CPU' }, { db: state.db! });
		expect(openAlertCount()).toBe(1);
		const view = loadNotifications('events', 'warning').events!;
		expect(view.open).toHaveLength(1);
		expect(view.recent.every((e) => e.severity === 'warning')).toBe(true);
		const open = openEvents(state.db!).find((e) => e.kind === 'disk.high')!;
		expect(await eventResolveAction(event({ id: String(open.id) }))).toMatchObject({ ok: true });
		expect(openAlertCount()).toBe(0);
		expect(await eventResolveAction(event({ id: String(open.id) }))).toMatchObject({ ok: false });
	});

	it('lists and removes browser subscriptions by id', async () => {
		await saveSubscription(
			{
				endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
				keys: { p256dh: 'p'.repeat(30), auth: 'a'.repeat(12) }
			},
			{ userId: 1, userAgent: 'Mozilla/5.0 Firefox/120.0' },
			state.db!
		).catch(() => undefined);
		const push = loadNotifications('browser', 'all').push!;
		expect(push.publicKey!.length).toBeGreaterThan(20);
		const sub = push.subscriptions[0];
		if (!sub) return; // DNS is unavailable in this sandbox: the listing itself is covered by E2E
		expect(sub.host).toBe('fcm.googleapis.com');
		expect(await pushRemoveAction(event({ id: sub.id }))).toMatchObject({ ok: true });
		expect(loadNotifications('browser', 'all').push!.subscriptions).toHaveLength(0);
		expect(await pushRemoveAction(event({ id: sub.id }))).toMatchObject({ ok: false });
	});

	// regression: keys that did not read were replaced unseen, and no browser heard anything again
	it('says that the keys do not read, and makes new ones only when asked to', async () => {
		const key = () => loadNotifications('browser', 'all').push!.publicKey;
		const first = key();
		await pushKeysAction(event());
		expect(key()).toBe(first);
		setSetting('vapid_keys_enc', 'damaged', state.db!);
		expect(key()).toBeNull();
		expect(await pushKeysAction(event())).toMatchObject({ ok: true });
		expect(key()).not.toBe(first);
		expect(state.audits.at(-1)).toMatchObject({ action: 'notify.push.keys' });
	});
});
