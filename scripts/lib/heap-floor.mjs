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
