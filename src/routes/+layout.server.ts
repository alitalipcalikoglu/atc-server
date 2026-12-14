import { appName } from '#lib/brand.js';
import { getSetting } from '#lib/server/settings.js';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals }) => ({
	appName: appName(getSetting('app_name')),
	theme: locals.theme,
	username: locals.user?.username ?? null
});
