// Which browser tests a part of the CI run takes. Playwright's own `--shard` cuts the list by the
// number of tests, and tests differ a lot in what they take (the sweep of every page is a sixth of
// the whole run): one part took ten minutes while another took four. Here the files are dealt by
// the seconds they took in an earlier run (e2e/durations.json, written by scripts/e2e-durations.mjs),
// each project of a file by itself. The phone tests in WebKit have seconds of their own
// (e2e/durations-webkit.json).
import { deal, middle, partOf } from './deal.mjs';

export const PROJECTS = /** @type {const} */ (['desktop', 'phone']);

/**
 * Deals every file of the projects to one of `total` parts.
 * @param {Record<string, number>} durations seconds by `<project> <file>`
 * @param {readonly string[]} files names of the test files
 * @param {number} total
 * @param {readonly ('desktop' | 'phone')[]} projects those the run takes (WebKit: the phone alone)
 * @returns {{ seconds: number, desktop: string[], phone: string[] }[]}
 */
export function dealShards(durations, files, total, projects = PROJECTS) {
	const units = projects.flatMap((project) => {
		const known = Object.entries(durations)
			.filter(([k]) => k.startsWith(`${project} `))
			.map(([, v]) => v);
		return files.map((file) => {
			const name = `${project} ${file}`;
			return { name, project, file, seconds: durations[name] ?? middle(known) };
		});
	});
	return deal(units, total).map((part) => {
		const of = (/** @type {string} */ project) =>
			part.units
				.filter((u) => u.project === project)
				.map((u) => u.file)
				.sort();
		return { seconds: part.seconds, desktop: of('desktop'), phone: of('phone') };
	});
}

/**
 * The part named by `spec` ("2/6"), or null when none is asked for.
 * @param {string | undefined} spec
 * @param {Record<string, number>} durations
 * @param {readonly string[]} files
 * @param {readonly ('desktop' | 'phone')[]} projects
 */
export function shardOf(spec, durations, files, projects = PROJECTS) {
	if (!spec) return null;
	const [index, total] = partOf(spec, 'E2E_SHARD');
	return dealShards(durations, files, total, projects)[index];
}
