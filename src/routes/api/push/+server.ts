// Browser push subscriptions of the signed-in admin (session required by the hooks).
import type { Replies } from '#lib/api-replies.js';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { signedIn } from '#lib/server/auth/signed-in.js';
import { auditBy, auditedApi } from '#lib/server/platform/action-kit.js';
import * as m from '#lib/paraglide/messages.js';
import {
	listSubscriptions,
	PushKeysUnreadable,
	removeSubscription,
	saveSubscription,
	vapidKeys
} from '#lib/server/notify/channels/webpush.js';
import { UnsafeTargetError } from '#lib/server/platform/safe-fetch.js';

const subscription = z
	.object({
		endpoint: z.url().max(2000),
		// PushSubscription.toJSON() carries it (the service worker posts the whole object)
		expirationTime: z.number().nullable().optional(),
		keys: z
			.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(10).max(100) })
			.strict()
	})
	.strict();

export const GET: RequestHandler = () => {
	const endpoints = listSubscriptions().map((s) => s.endpoint);
	try {
		return json({ publicKey: vapidKeys().publicKey, endpoints } satisfies Replies['push']);
	} catch (e) {
		if (e instanceof PushKeysUnreadable) error(503, { message: m.notif_push_keys_lost() });
		throw e;
	}
};

export const POST: RequestHandler = async (event) => {
	const body = subscription.safeParse(await event.request.json().catch(() => null));
	if (!body.success) error(400, { message: 'invalid subscription' });
	try {
		const r = await auditedApi(
			event,
			'push.subscribe',
			new URL(body.data.endpoint).hostname,
			async () => ({
				answer: await saveSubscription(body.data, {
					userId: signedIn(event).id,
					userAgent: event.request.headers.get('user-agent')?.slice(0, 200) ?? ''
				})
			})
		);
		return json({ ok: true, id: r.id });
	} catch (e) {
		if (e instanceof UnsafeTargetError) error(400, { message: e.message });
		throw e;
	}
};

export const DELETE: RequestHandler = async (event) => {
	const body = z
		.object({ endpoint: z.url().max(2000) })
		.strict()
		.safeParse(await event.request.json().catch(() => null));
	if (!body.success) error(400, { message: 'invalid body' });
	removeSubscription(body.data.endpoint);
	auditBy(event, 'push.unsubscribe');
	return json({ ok: true });
};
