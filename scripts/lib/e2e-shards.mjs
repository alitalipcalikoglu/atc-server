// Which browser tests a part of the CI run takes. Playwright's own `--shard` cuts the list by the
// number of tests, and tests differ a lot in what they take (the sweep of every page is a sixth of
// the whole run): one part took ten minutes while another took four. Here the files are dealt by
// the seconds they took in an earlier run (e2e/durations.json, written by scripts/e2e-durations.mjs),
// each project of a file by itself.
export const PROJECTS = /** @type {const} */ (['desktop', 'phone']);

/**
 * What a file nobody measured yet is taken to cost: the middle of the measured ones of its project.
 * @param {Record<string, number>} durations
 * @param {string} project
 */
function middle(durations, project) {
	const known = Object.entries(durations)
		.filter(([k]) => k.startsWith(`${project} `))
		.map(([, v]) => v)
		.sort((a, b) => a - b);
	return known.length ? known[Math.floor(known.length / 2)] : 10;
}

/**
 * Deals every file of every project to one of `total` parts, the longest first and each to the part
 * that has the least so far. The same input gives the same parts on every machine.
 * @param {Record<string, number>} durations seconds by `<project> <file>`
 * @param {readonly string[]} files names of the test files
 * @param {number} total
 * @returns {{ seconds: number, desktop: string[], phone: string[] }[]}
 */
export function dealShards(durations, files, total) {
	/** @type {{ seconds: number, desktop: string[], phone: string[] }[]} */
	const parts = Array.from({ length: total }, () => ({ seconds: 0, desktop: [], phone: [] }));
	const units = PROJECTS.flatMap((project) =>
		files.map((file) => ({
			project,
			file,
			seconds: durations[`${project} ${file}`] ?? middle(durations, project)
		}))
	).sort(
		(a, b) =>
			b.seconds - a.seconds || a.file.localeCompare(b.file) || a.project.localeCompare(b.project)
	);
	for (const unit of units) {
		const part = parts.reduce((least, p) => (p.seconds < least.seconds ? p : least));
		part.seconds += unit.seconds;
		part[unit.project].push(unit.file);
	}
	for (const part of parts) for (const project of PROJECTS) part[project].sort();
	return parts;
}

/**
 * The part named by `spec` ("2/6"), or null when none is asked for.
 * @param {string | undefined} spec
 * @param {Record<string, number>} durations
 * @param {readonly string[]} files
 */
export function shardOf(spec, durations, files) {
	if (!spec) return null;
	const m = /^([1-9]\d?)\/([1-9]\d?)$/.exec(spec);
	if (!m || Number(m[1]) > Number(m[2])) throw new Error(`E2E_SHARD: "${spec}" is not "n/total"`);
	return dealShards(durations, files, Number(m[2]))[Number(m[1]) - 1];
}
