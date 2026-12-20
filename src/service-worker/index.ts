// Panel service worker: web push display, the icon badge, the offline screen and a small versioned
// cache (icons and the offline screen precached, build files cached on first use). Pages, API
// responses and streams are never cached. A new version waits until the page's "Reload" banner
// sends `skip-waiting`.
import { self } from '$app/service-worker';
import { version } from '$app/env';
import { immutable } from '$app/manifest';

const CACHE = `atc-${version}`;
const OFFLINE = '/offline';
const PRECACHE = [
	'/icons/icon-192.png',
	'/icons/icon-512.png',
	'/icons/maskable-512.png',
	OFFLINE,
	'/offline/offline.css',
	'/offline/offline.js'
];
/** Answers Caddy gives while the panel behind it is down or restarting. */
const UNREACHABLE = new Set([502, 504]);
const immutablePaths = new Set(immutable.map((f) => f.path));

self.addEventListener('install', (event) => {
	event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
			// pages are fetched while the worker starts, not after it
			.then(() => self.registration.navigationPreload?.enable())
			.then(() => self.clients.claim())
	);
});

self.addEventListener('message', (event) => {
	if ((event.data as { type?: string } | null)?.type === 'skip-waiting') void self.skipWaiting();
});

/** The page itself always comes from the server; only when it cannot, the offline screen does. */
async function navigate(event: FetchEvent): Promise<Response> {
	try {
		const preloaded = (await event.preloadResponse) as Response | undefined;
		const res = preloaded ?? (await fetch(event.request));
		if (!UNREACHABLE.has(res.status)) return res;
	} catch {
		// no connection: the offline screen below
	}
	return (await caches.match(OFFLINE, { cacheName: CACHE })) ?? Response.error();
}

self.addEventListener('fetch', (event) => {
	const url = new URL(event.request.url);
	if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
	if (event.request.mode === 'navigate') {
		event.respondWith(navigate(event));
		return;
	}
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
	/** Open alerts, shown on the installed app's icon. */
	badge?: number;
};

/** The app name from the general settings, as the manifest gives it; the host when it cannot. */
async function appTitle(): Promise<string> {
	try {
		const res = await fetch('/manifest.webmanifest', { cache: 'no-store' });
		const { name } = (await res.json()) as { name?: string };
		if (name) return name;
	} catch {
		// offline or signed out: the host still says which server it is
	}
	return self.location.host;
}

self.addEventListener('push', (event) => {
	let p: PushPayload = { title: '', body: '' };
	try {
		p = { ...p, ...(event.data?.json() as PushPayload) };
	} catch {
		p.body = event.data?.text() ?? '';
	}
	const badge = (self.navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void> })
		.setAppBadge;
	if (typeof p.badge === 'number' && badge)
		void badge.call(self.navigator, p.badge).catch(() => undefined);
	event.waitUntil(
		(async () => (p.title ? p.title : await appTitle()))().then((title) =>
			self.registration.showNotification(title, {
				body: p.body,
				tag: p.tag,
				icon: '/icons/icon-192.png',
				badge: '/icons/icon-192.png',
				data: { url: p.url ?? '/' },
				requireInteraction: p.severity === 'critical'
			})
		)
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
