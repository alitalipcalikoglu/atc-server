// Web app manifest for the panel (one installable area). Served dynamically so the name follows
// the `app_name` setting; `cache-control: no-cache` keeps installs in step with it.
import { appName } from '#lib/brand.js';
import { getSetting } from '#lib/server/settings.js';

export function manifest(name = appName(getSetting('app_name'))): Record<string, unknown> {
	return {
		id: '/',
		name,
		short_name: name.length > 12 ? 'ATC' : name,
		description: 'Server control panel',
		start_url: '/',
		scope: '/',
		display: 'standalone',
		background_color: '#0f172a',
		theme_color: '#0f172a',
		lang: 'tr',
		icons: [
			{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
			{ src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
			{ src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
		]
	};
}
