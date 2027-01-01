// Web push to the admin's browsers. VAPID keys are generated once and kept encrypted in the
// `vapid_keys_enc` setting; subscriptions live in `push_subscription` and are dropped on 404/410.
import { errMessage } from '#lib/shared/error-message.js';
import { createECDH, createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Db } from '#lib/server/db/index.js';
import { pushSubscription } from '#lib/server/db/schema.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { checkTarget, safeFetch } from '#lib/server/platform/safe-fetch.js';
import { plainText } from '#lib/server/notify/render.js';
import { log } from '#lib/server/log.js';
import { renderText, say, type EventText } from '#lib/server/notify/text.js';
import type { ChannelAdapter } from './types.js';
import { openAlertCount } from '#lib/server/notify/events.js';

export const PUSH_HOSTS = [
	'fcm.googleapis.com',
	'.push.services.mozilla.com',
	'.push.apple.com',
	'.notify.windows.com'
];
const keyPair = z
	.object({ publicKey: z.string().min(80).max(100), privateKey: z.string().min(40).max(50) })
	.strict();
export type VapidKeys = z.infer<typeof keyPair>;
/** The stored key pair does not read: the app key is another, or the record is damaged. */
export class PushKeysUnreadable extends Error {}

/**
 * The libraries of the three things few servers ever do (a push, a mail, a wildcard certificate)
 * were loaded when the panel started and stayed in its memory for good. They are loaded when first
 * used; a lint rule keeps their imports out of the top of a module.
 */
const webPush = () => import('web-push');

/** A VAPID key pair: a P-256 point and its key, in the base64url the browsers take. */
export function newVapidKeys(): VapidKeys {
	const pair = createECDH('prime256v1');
	pair.generateKeys();
	return {
		publicKey: pair.getPublicKey().toString('base64url'),
		// always 32 bytes: a key with leading zeros comes shorter from the library
		privateKey: Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()])
			.subarray(-32)
			.toString('base64url')
	};
}

/**
 * The key pair, made at the first use. One that does not read is never replaced here: the browsers
 * are subscribed to it, and with a new one none of them got anything any more, without a word.
 */
export function vapidKeys(db: Db = getDb()): VapidKeys {
	const enc = getSetting('vapid_keys_enc', db);
	if (!enc) return replaceVapidKeys(db);
	try {
		return keyPair.parse(JSON.parse(decryptSecret(enc)));
	} catch (e) {
		log.error({ err: e }, 'the keys of the browser notifications do not read');
		throw new PushKeysUnreadable();
	}
}

/** A new pair. Each browser subscribes again when the panel is next open in it (push-client.ts). */
export function replaceVapidKeys(db: Db = getDb()): VapidKeys {
	const keys = newVapidKeys();
	setSetting('vapid_keys_enc', encryptSecret(JSON.stringify(keys)), db);
	return keys;
}

export type SubscriptionInput = { endpoint: string; keys: { p256dh: string; auth: string } };
export async function saveSubscription(
	sub: SubscriptionInput,
	{ userId, userAgent }: { userId: number; userAgent: string },
	db: Db = getDb(),
	now = new Date()
): Promise<{ id: string }> {
	await checkTarget(sub.endpoint, { hostSuffixes: PUSH_HOSTS });
	const existing = db
		.select()
		.from(pushSubscription)
		.where(eq(pushSubscription.endpoint, sub.endpoint))
		.get();
	if (existing) {
		db.update(pushSubscription)
			.set({
				p256dh: sub.keys.p256dh,
				auth: sub.keys.auth,
				userAgent,
				userId,
				lastOkAt: now.toISOString()
			})
			.where(eq(pushSubscription.id, existing.id))
			.run();
		return { id: existing.id };
	}
	const id = crypto.randomUUID();
	db.insert(pushSubscription)
		.values({
			id,
			userId,
			endpoint: sub.endpoint,
			p256dh: sub.keys.p256dh,
			auth: sub.keys.auth,
			userAgent,
			createdAt: now.toISOString()
		})
		.run();
	return { id };
}
export const removeSubscription = (endpoint: string, db: Db = getDb()) =>
	db.delete(pushSubscription).where(eq(pushSubscription.endpoint, endpoint)).run();
export const listSubscriptions = (db: Db = getDb()) => db.select().from(pushSubscription).all();

export function pushPayload(
	m: Parameters<ChannelAdapter<'webpush'>['send']>[1],
	ctx: Parameters<ChannelAdapter<'webpush'>['send']>[2],
	badge = 0
): string {
	const body = m.digest
		? m.digest.map((d) => d.title).join('\n')
		: m.body || plainText(m, ctx).split('\n')[0];
	return JSON.stringify({
		title: `${m.state === 'resolved' ? '✅ ' : m.severity === 'critical' ? '🔴 ' : m.severity === 'warning' ? '⚠️ ' : ''}${m.title}`,
		body: body.slice(0, 500),
		tag: `${m.kind}:${m.key}`,
		url: ctx.panelUrl ? `${ctx.panelUrl}/notifications` : '/notifications',
		severity: m.severity,
		at: m.at,
		// open alerts, shown on the installed app's icon
		badge
	});
}

/** The VAPID `sub` claim: a bare https origin (Apple refuses paths and odd forms), else mailto. */
export function vapidSubject(panelUrl: string | null | undefined): string {
	try {
		const u = new URL(panelUrl ?? '');
		if (u.protocol === 'https:') return u.origin;
	} catch {
		/* not set */
	}
	return 'mailto:admin@localhost';
}

/**
 * The `Topic` header that lets a newer message of the same event replace an older one. Apple decodes
 * it as base64url and refuses a value that does not decode (BadWebPushTopic), so it is the base64url
 * of 18 bytes of a hash: 24 characters, no padding, valid everywhere (RFC 8030: at most 32).
 */
export function pushTopic(kind: string, key: string): string {
	return createHash('sha256')
		.update(`${kind}:${key}`)
		.digest()
		.subarray(0, 18)
		.toString('base64url');
}

/** What the push service said, short and on one line: `HTTP 400 (BadJwtToken)`. */
export function pushRefusal(status: number, body: string | undefined): string {
	let reason = (body ?? '').trim();
	try {
		const j = JSON.parse(reason) as { reason?: unknown; message?: unknown; error?: unknown };
		const r = j.reason ?? j.message ?? j.error;
		if (typeof r === 'string') reason = r;
	} catch {
		/* plain text */
	}
	reason = reason.replace(/\s+/g, ' ').slice(0, 160);
	return reason ? `HTTP ${status} (${reason})` : `HTTP ${status}`;
}

export const webpushChannel: ChannelAdapter<'webpush'> = {
	fromForm: () => ({}),
	async send(_config, m, ctx) {
		const db = getDb();
		const subs = listSubscriptions(db);
		if (!subs.length) return { ok: false, error: say('no_browser'), permanent: true };
		let keys: VapidKeys;
		try {
			keys = vapidKeys(db);
		} catch (e) {
			if (e instanceof PushKeysUnreadable) return { ok: false, error: say('push_keys') };
			throw e;
		}
		const subject = vapidSubject(ctx.panelUrl);
		const payload = pushPayload(m, ctx, openAlertCount(db));
		let delivered = 0;
		const errors: EventText[] = [];
		const { generateRequestDetails } = await webPush();
		for (const s of subs) {
			try {
				const request = generateRequestDetails(
					{ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
					payload,
					{
						vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
						TTL: m.severity === 'critical' ? 86_400 : 3600,
						urgency: m.severity === 'critical' ? 'high' : 'normal',
						topic: pushTopic(m.kind, m.key)
					}
				);
				const res = await safeFetch(
					request.endpoint,
					{
						method: 'POST',
						headers: Object.fromEntries(
							Object.entries(request.headers).map(([k, v]) => [k, String(v)])
						),
						body: new Uint8Array(request.body ?? []),
						signal: ctx.signal
					},
					{ hostSuffixes: PUSH_HOSTS }
				);
				// the browser gave the subscription up; nothing else removes one
				if (res.status === 404 || res.status === 410) {
					db.delete(pushSubscription).where(eq(pushSubscription.id, s.id)).run();
					errors.push(say('subscription_gone', { status: res.status }));
					continue;
				}
				if (res.status < 200 || res.status > 299) {
					errors.push(pushRefusal(res.status, res.text));
					continue;
				}
				db.update(pushSubscription)
					.set({ lastOkAt: new Date().toISOString() })
					.where(eq(pushSubscription.id, s.id))
					.run();
				delivered++;
			} catch (e) {
				errors.push(errMessage(e));
			}
		}
		if (delivered)
			return {
				ok: true,
				detail: `${delivered}/${subs.length} browsers${errors.length ? `; ${errors.map((e) => renderText(e, 'en')).join('; ')}` : ''}`
			};
		return {
			ok: false,
			error: errors.reduce((first, second) => say('both', { first, second })),
			permanent: listSubscriptions(db).length === 0
		};
	}
};
