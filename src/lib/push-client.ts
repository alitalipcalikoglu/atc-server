// The browser side of push subscriptions, shared by the notifications page and the app shell.
// A browser keeps its subscription when the panel gets new VAPID keys (reinstalled, restored, keys
// reset): sends signed with the new key to a subscription made with the old one are refused by the
// push service (HTTP 400/403), so a subscription made with another key is replaced.
import type { Replies } from '#lib/api-replies.js';
import { getJson } from '#lib/get-json.js';
import { sameKey, urlBase64ToBytes } from '#lib/notifications.js';
import { track } from '#lib/loading.svelte.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

export const pushSupported = (): boolean =>
	'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export async function savePush(sub: PushSubscription): Promise<boolean> {
	const json = sub.toJSON();
	const res = await track(
		fetch('/api/push', {
			method: 'POST',
			headers: JSON_HEADERS,
			body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys })
		})
	);
	return res.ok;
}

export async function dropPush(endpoint: string): Promise<void> {
	await track(
		fetch('/api/push', {
			method: 'DELETE',
			headers: JSON_HEADERS,
			body: JSON.stringify({ endpoint })
		})
	);
}

/** This browser's subscription for the panel's key: one made with another key is replaced. */
export async function pushSubscription(
	publicKey: string,
	create: boolean
): Promise<PushSubscription | null> {
	const reg = await navigator.serviceWorker.ready;
	const key = urlBase64ToBytes(publicKey);
	let sub = await reg.pushManager.getSubscription();
	if (sub && !sameKey(sub.options.applicationServerKey, key)) {
		const old = sub.endpoint;
		await sub.unsubscribe();
		await dropPush(old);
		sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
		await savePush(sub);
		return sub;
	}
	if (!sub && create)
		sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
	return sub;
}

/** At start: a subscription the panel still has, made with an old key, is made again. Never throws. */
export async function repairPush(): Promise<void> {
	try {
		if (!pushSupported() || Notification.permission !== 'granted') return;
		const reg = await navigator.serviceWorker.ready;
		const sub = await reg.pushManager.getSubscription();
		if (!sub) return;
		const server = await getJson<Replies['push']>('/api/push', { quiet: true });
		if (!server.endpoints.includes(sub.endpoint)) return; // turned off here or removed: leave it
		if (!sameKey(sub.options.applicationServerKey, urlBase64ToBytes(server.publicKey)))
			await pushSubscription(server.publicKey, true);
	} catch {
		/* the notifications page shows the state */
	}
}

/**
 * The text for a failed push change: the panel's own reason as it is, `fallback` for what the
 * browser threw (a DOMException or TypeError carries the browser's words, in its language).
 */
export function pushErrorText(e: unknown, fallback: string): string {
	if (e instanceof DOMException || e instanceof TypeError) return fallback;
	return e instanceof Error && e.message ? e.message : fallback;
}
