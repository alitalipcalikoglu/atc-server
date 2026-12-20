// Web app manifest and the offline screen for the panel (one installable area). Served
// dynamically so the name follows the `app_name` setting and the texts the visitor's language;
// `cache-control: no-cache` keeps installs in step with them.
import { appName } from '#lib/brand.js';
import { launchUrl } from '#lib/pwa-launch.js';
import { getSetting } from '#lib/server/settings.js';
import { getLocale, locales } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';

/** Pages offered on a long press of the app icon. */
const SHORTCUTS = [
	{ url: '/server', name: m.nav_server },
	{ url: '/apps', name: m.nav_apps },
	{ url: '/notifications', name: m.nav_notifications },
	{ url: '/?open=terminal', name: m.nav_terminal }
] as const;

/**
 * The name under the icon of the installed panel: the app name, or of a long one as many whole words
 * as fit (a launcher cuts after about 12 letters).
 */
export function shortName(name: string): string {
	if (name.length <= 12) return name;
	let short = '';
	for (const word of name.split(/\s+/)) {
		const next = short ? `${short} ${word}` : word;
		if (next.length > 12) break;
		short = next;
	}
	return short || [...name].slice(0, 12).join('');
}

export function manifest(name = appName(getSetting('app_name'))): Record<string, unknown> {
	return {
		id: '/',
		name,
		short_name: shortName(name),
		description: m.pwa_manifest_desc(),
		// the launch mark: only the app's first page draws the launch screen
		start_url: launchUrl('/'),
		scope: '/',
		display: 'standalone',
		background_color: '#0f172a',
		theme_color: '#0f172a',
		lang: getLocale(),
		icons: [
			{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
			{ src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
			{ src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
		],
		shortcuts: SHORTCUTS.map((s) => ({
			name: s.name(),
			url: launchUrl(s.url),
			icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }]
		}))
	};
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The page the service worker shows when the server cannot be reached. It holds no data from the
 * server: only fixed texts in every language (the script picks one) and a retry that reloads the
 * page once `/api/health` answers. No inline script or style, so the CSP stays as it is.
 */
export function offlinePage(name = appName(getSetting('app_name'))): string {
	const sections = locales
		.map((locale) => {
			const t = (f: (i: object, o: { locale: typeof locale }) => string) =>
				escapeHtml(f({}, { locale }));
			return `<section lang="${locale}" data-locale="${locale}" hidden>
<h1>${t(m.pwa_offline_title)}</h1>
<p>${t(m.pwa_offline_desc)}</p>
<p class="muted" role="status">${t(m.pwa_offline_retrying)}</p>
<button type="button" data-retry>${t(m.pwa_offline_retry)}</button>
</section>`;
		})
		.join('\n');
	return `<!doctype html>
<html lang="${getLocale()}" class="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#0f172a" />
<title>${escapeHtml(name)}</title>
<link rel="icon" href="/icons/icon-192.png" />
<link rel="stylesheet" href="/offline/offline.css" />
<script src="/offline/offline.js" defer></script>
</head>
<body>
<main>
<img src="/icons/icon-192.png" alt="" width="64" height="64" />
${sections}
</main>
</body>
</html>
`;
}
