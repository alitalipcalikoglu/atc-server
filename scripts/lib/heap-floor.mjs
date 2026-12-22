/**
 * How much the floor of a heap rose, in the unit of `values` (one sample every ten seconds). Between
 * two collections a heap swings by what the work throws away (18 to 78 MB while files pass through);
 * its lowest points are what is really held, and a leak lifts them. The first minute is start-up.
 */
export function floorGrowth(values) {
	const held = values.filter(Number.isFinite).slice(6);
	if (held.length < 9) return NaN;
	const cut = Math.floor((held.length * 2) / 3);
	return Math.min(...held.slice(cut)) - Math.min(...held.slice(0, cut));
}

/**
 * How much the floor rose between the first and the last third of measurements taken at rest, one
 * after each round of the same work. The first round is left out: it fills what is kept for good.
 */
export function restGrowth(values) {
	const held = values.slice(1);
	const part = Math.floor(held.length / 3);
	if (part < 1) return NaN;
	return Math.min(...held.slice(-part)) - Math.min(...held.slice(0, part));
}
