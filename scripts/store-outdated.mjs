// Images of the store that name one exact version: `docker compose pull` never brings a newer one,
// so the applications installed from them stay where they are until the template moves. Run weekly
// by .github/workflows/outdated.yml, which fails when a newer version of the same kind is out.
//   node scripts/store-outdated.mjs
import { readdirSync, readFileSync } from 'node:fs';

const BUILTIN = new URL('../src/lib/server/store/builtin/', import.meta.url);
const EXACT = /^(v?)(\d+)\.(\d+)\.(\d+)(-[a-z]+)?$/;

/** The images of a compose file that are pinned to one exact version. @param {string} yaml */
export const exactPins = (yaml) =>
	[...yaml.matchAll(/^\s*image:\s*["']?([^\s"':@]+):([^\s"'@]+)/gm)]
		.filter(([, , tag]) => EXACT.test(tag))
		.map(([, name, tag]) => ({ name, tag }));

/**
 * The newest tag written the way `tag` is (same prefix and ending); null: `tag` is the newest.
 * @param {string} tag @param {string[]} tags
 */
export function newerTag(tag, tags) {
	const parts = (/** @type {string} */ t) => EXACT.exec(t);
	const own = parts(tag);
	if (!own) return null;
	const higher = (/** @type {string} */ a, /** @type {string} */ b) => {
		const [x, y] = [parts(a), parts(b)];
		for (const i of [2, 3, 4])
			if (Number(x?.[i]) !== Number(y?.[i])) return Number(x?.[i]) > Number(y?.[i]);
		return false;
	};
	const best = tags
		.filter((t) => parts(t)?.[1] === own[1] && parts(t)?.[5] === own[5])
		.reduce((top, t) => (higher(t, top) ? t : top), tag);
	return best === tag ? null : best;
}

/** @param {string} name */
async function tagsOf(name) {
	const repo = name.includes('/') ? name : `library/${name}`;
	/** @type {string[]} */
	const tags = [];
	let url = `https://hub.docker.com/v2/repositories/${repo}/tags?page_size=100`;
	for (let page = 0; url && page < 5; page++) {
		const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
		if (!r.ok) throw new Error(`${name}: Docker Hub answered ${r.status}`);
		const body = await r.json();
		tags.push(...body.results.map((/** @type {{ name: string }} */ t) => t.name));
		url = body.next;
	}
	return tags;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	let behind = 0;
	for (const app of readdirSync(BUILTIN)) {
		const yaml = readFileSync(new URL(`${app}/compose.yaml`, BUILTIN), 'utf8');
		for (const { name, tag } of exactPins(yaml)) {
			const newer = newerTag(tag, await tagsOf(name));
			console.log(`${app}: ${name}:${tag}${newer ? `, ${newer} is out` : ''}`);
			if (newer) behind++;
		}
	}
	if (behind) process.exitCode = 1;
}
