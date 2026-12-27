// Deals pieces of work of different length to a number of machines, so that all end at about the same
// time: the longest first, each to the machine that has the least so far. The same input gives the
// same parts everywhere, so each machine works out its own without asking the others.

/**
 * What something nobody measured yet is taken to cost: the middle of what was measured.
 * @param {readonly number[]} known
 */
export function middle(known) {
	const sorted = [...known].sort((a, b) => a - b);
	return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 10;
}

/**
 * @template {{ name: string, seconds: number }} T
 * @param {readonly T[]} units
 * @param {number} total
 * @returns {{ seconds: number, units: T[] }[]}
 */
export function deal(units, total) {
	/** @type {{ seconds: number, units: T[] }[]} */
	const parts = Array.from({ length: total }, () => ({ seconds: 0, units: [] }));
	for (const unit of [...units].sort(
		(a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name)
	)) {
		const part = parts.reduce((least, p) => (p.seconds < least.seconds ? p : least));
		part.seconds += unit.seconds;
		part.units.push(unit);
	}
	return parts;
}

/**
 * The part named by `spec` ("2/6") as `[index, total]`; throws on anything else.
 * @param {string} spec
 * @param {string} what what the message calls it
 * @returns {[number, number]}
 */
export function partOf(spec, what) {
	const m = /^([1-9]\d?)\/([1-9]\d?)$/.exec(spec);
	if (!m || Number(m[1]) > Number(m[2])) throw new Error(`${what}: "${spec}" is not "n/total"`);
	return [Number(m[1]) - 1, Number(m[2])];
}
