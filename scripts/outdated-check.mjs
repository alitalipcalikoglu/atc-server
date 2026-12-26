// The direct dependencies whose newest release the range in package.json does not reach: `npm audit`
// names only those with an advisory, and nothing said that a new major line was out (audit
// 2026-12-26). Run weekly by .github/workflows/outdated.yml, which fails when there is one; moving
// to it stays a change somebody makes and tests. A line somebody decided to stay on is in STAY.
//   node scripts/outdated-check.mjs
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Staying below a release for a reason: the first version that is not reported, and why. */
export const STAY = {
	'@types/node': ['27', 'follows the Node line the panel runs on (install.sh, NODE_VERSION)'],
	typescript: ['7', 'typescript-eslint takes none above 6.0 (its peerDependencies)']
};

/**
 * @param {Record<string, { current?: string, wanted: string, latest: string }>} outdated `npm outdated --json`
 * @param {Record<string, string[]>} [stay]
 */
export const outOfReach = (outdated, stay = STAY) =>
	Object.entries(outdated)
		.filter(([, v]) => v.wanted !== v.latest)
		.filter(([name, v]) => !(stay[name] && v.latest.startsWith(`${stay[name][0]}.`)))
		.map(([name, v]) => `${name}: ${v.wanted} is the newest we take, ${v.latest} is out`);

/** Pinned and overridden packages; docs/DEVELOPMENT.md says why for each. */
export function held(pkg) {
	const exact = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })
		.filter(([, range]) => /^[~\d]/.test(range))
		.map(([name]) => name);
	const inside = Object.entries(pkg.overrides ?? {}).flatMap(([name, v]) =>
		typeof v === 'string' ? [name] : Object.keys(v).map((dep) => `${name} > ${dep}`)
	);
	return [...exact, ...inside];
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
	console.log(`held back on purpose: ${held(pkg).join(', ')}`);
	// exits 1 when anything is outdated, which is no error
	const r = spawnSync('npm', ['outdated', '--json'], { encoding: 'utf8' });
	const answer = JSON.parse(r.stdout || '{}');
	if (answer.error || r.error) throw new Error(`npm outdated: ${answer.error?.summary ?? r.error}`);
	const lines = outOfReach(answer);
	for (const line of lines) console.error(`BEHIND ${line}`);
	process.exit(lines.length > 0 ? 1 : 0);
}
