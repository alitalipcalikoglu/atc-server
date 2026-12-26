// Server side of the date/time preference: read the saved setting and make it the active one.
import { setDateTimePrefs } from '#lib/datetime-prefs.svelte.js';
import { DEFAULT_DATETIME_PREFS, validZone, type DateTimePrefs } from '#lib/datetime.js';
import { getSetting } from '#lib/server/settings.js';

export function loadDateTimePrefs(): DateTimePrefs {
	const saved = getSetting('datetime_display');
	if (!saved) return DEFAULT_DATETIME_PREFS;
	return { ...saved, zone: validZone(saved.zone) ? saved.zone : 'UTC' };
}

/** Called at boot and after a save, so server-rendered text uses the saved preference. */
export function applyDateTimePrefs(): DateTimePrefs {
	const prefs = loadDateTimePrefs();
	setDateTimePrefs(prefs);
	return prefs;
}
