import { openPages } from '#lib/access.js';
import pkg from '../../package.json' with { type: 'json' };
import { appName } from '#lib/brand.js';
import { isLaunch } from '#lib/pwa-launch.js';
import { loadDateTimePrefs } from '#lib/server/platform/datetime-prefs.js';
import { getSetting } from '#lib/server/settings.js';
import { openAlertCount } from '#lib/server/notify/events.js';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals, url }) => ({
	// the installed app's first page: the only one that draws the launch screen
	launch: isLaunch(url),
	appName: appName(getSetting('app_name')),
	dateTimePrefs: loadDateTimePrefs(),
	theme: locals.theme,
	username: locals.user?.username ?? null,
	openPages: locals.user?.role === 'viewer' ? openPages() : null,
	// the running release, beside the menu title; a page may have a `version` of something of its own
	panelVersion: locals.user ? pkg.version : null,
	// the number on the installed app's icon
	openAlerts: locals.user ? openAlertCount() : 0
});
