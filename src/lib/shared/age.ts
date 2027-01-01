/**
 * Whether something noted at `at` is younger than `ms`. The clock of a server may be set back (it
 * started with a wrong one and a time server put it right): what was noted "in the future" counts as
 * old then. Before: it counted as fresh until the clock had caught up, hours later.
 */
export const youngerThan = (at: number, ms: number, now = Date.now()): boolean =>
	now >= at && now - at < ms;
