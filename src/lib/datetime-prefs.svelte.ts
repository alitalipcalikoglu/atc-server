// The active date/time preference. The server sets it at boot and after a save; the client sets it
// from the root layout data, so server-rendered and client-rendered text agree.
import { DEFAULT_DATETIME_PREFS, type DateTimePrefs } from './datetime.js';

let current = $state<DateTimePrefs>(DEFAULT_DATETIME_PREFS);

export function dateTimePrefs(): DateTimePrefs {
	return current;
}

export function setDateTimePrefs(prefs: DateTimePrefs): void {
	if (
		prefs.zone !== current.zone ||
		prefs.dateStyle !== current.dateStyle ||
		prefs.clock !== current.clock
	)
		current = prefs;
}
