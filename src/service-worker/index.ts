// Panel service worker: web push display and a small versioned cache (icons precached, build
// files cached on first use). Pages, API responses and streams are never cached.
import { self } from '$app/service-worker';
import { version } from '$app/env';
import { immutable } from '$app/manifest';

const CACHE = `atc-${version}`;
const PRECACHE = ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/maskable-512.png'];
const immutablePaths = new Set(immutable.map((f) => f.path));

self.addEventListener('install', (event) => {
	event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
			.then(() => self.clients.claim())
	);
});

self.addEventListener('message', (event) => {
	if ((event.data as { type?: string } | null)?.type === 'skip-waiting') void self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
	const url = new URL(event.request.url);
	if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
	if (!immutablePaths.has(url.pathname) && !PRECACHE.includes(url.pathname)) return;
	event.respondWith(
		caches.open(CACHE).then(async (cache) => {
			const hit = await cache.match(event.request);
			if (hit) return hit;
			const res = await fetch(event.request);
			if (res.ok) void cache.put(event.request, res.clone());
			return res;
		})
	);
});

type PushPayload = {
	title: string;
	body: string;
	tag?: string;
	url?: string;
	severity?: string;
	at?: string;
};

self.addEventListener('push', (event) => {
	let p: PushPayload = { title: 'ATC Server', body: '' };
	try {
		p = { ...p, ...(event.data?.json() as PushPayload) };
	} catch {
		p.body = event.data?.text() ?? '';
	}
	event.waitUntil(
		self.registration.showNotification(p.title, {
			body: p.body,
			tag: p.tag,
			icon: '/icons/icon-192.png',
			badge: '/icons/icon-192.png',
			data: { url: p.url ?? '/' },
			requireInteraction: p.severity === 'critical'
		})
	);
});

self.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const target = new URL(
		(event.notification.data as { url?: string } | undefined)?.url ?? '/',
		self.location.origin
	).href;
	event.waitUntil(
		self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (list) => {
			const open = list.find((c) => c.url.startsWith(self.location.origin));
			if (open) {
				await open.focus();
				if ('navigate' in open) await open.navigate(target);
				return;
			}
			await self.clients.openWindow(target);
		})
	);
});

self.addEventListener('pushsubscriptionchange', (event) => {
	// Re-subscribe with the same options and tell the server about the new endpoint.
	const e = event as ExtendableEvent & {
		oldSubscription?: PushSubscription | null;
		newSubscription?: PushSubscription | null;
	};
	e.waitUntil(
		(async () => {
			const options = e.oldSubscription?.options;
			const sub =
				e.newSubscription ??
				(options ? await self.registration.pushManager.subscribe(options) : null);
			if (!sub) return;
			await fetch('/api/push', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(sub.toJSON())
			});
		})()
	);
});
