// The versions this project pins (the Node the panel is built and run with, restic, rclone, Caddy and
// its WAF rules) against what their makers publish: a pin stays until somebody moves it, and nothing
// said when a newer one, often a security fix, was out. Run daily by .github/workflows/pins.yml,
// which fails when one is behind; moving a pin stays a change somebody makes and tests.
//   node scripts/pins-check.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Where each pin is written; a pin that is no longer found there is an error, not a pass. */
const PINS = {
	node: ['install.sh', /^NODE_VERSION="\$\{ATC_NODE_VERSION:-v(\d+\.\d+\.\d+)\}"$/m],
	restic: [
		'agent/src/ops/restic-install.ts',
		/^export const RESTIC_VERSION = '(\d+\.\d+\.\d+)';$/m
	],
	caddy: ['caddy/go.mod', /^\tgithub\.com\/caddyserver\/caddy\/v2 v(\d+\.\d+\.\d+)$/m],
	'caddy-rules': [
		'caddy/go.mod',
		/^\tgithub\.com\/corazawaf\/coraza-coreruleset\/crs\/v4 v(\d+\.\d+\.\d+)(?: \/\/ indirect)?$/m
	],
	rclone: ['agent/src/ops/rclone.ts', /^export const RCLONE_VERSION = '(\d+\.\d+\.\d+)';$/m]
};

/** @param {string} [dir] */
export function readPins(dir = root) {
	/** @type {Record<string, string>} */
	const pins = {};
	for (const [name, [file, pattern]] of Object.entries(PINS)) {
		const found = pattern.exec(readFileSync(join(dir, file), 'utf8'));
		if (!found) throw new Error(`the ${name} version is no longer written in ${file} as expected`);
		pins[name] = found[1];
	}
	return pins;
}

const parts = (/** @type {string} */ v) => v.split('.').map(Number);
/** @param {string} a @param {string} b */
export function older(a, b) {
	const [x, y] = [parts(a), parts(b)];
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
	return false;
}

/**
 * The newest Node of the pinned major line: a new major is a decision, a new patch is upkeep.
 * @param {{ version: string }[]} index https://nodejs.org/dist/index.json
 * @param {string} pinned
 */
export function newestOfLine(index, pinned) {
	const major = parts(pinned)[0];
	return index
		.map((r) => r.version.replace(/^v/, ''))
		.filter((v) => /^\d+\.\d+\.\d+$/.test(v) && parts(v)[0] === major)
		.reduce((best, v) => (older(best, v) ? v : best), pinned);
}

/**
 * One line for every pin that is behind.
 * @param {Record<string, string>} pins
 * @param {Record<string, string>} newest
 */
export const behind = (pins, newest) =>
	Object.keys(pins)
		.filter((name) => older(pins[name], newest[name]))
		.map((name) => `${name}: ${pins[name]} is pinned, ${newest[name]} is out`);

async function json(/** @type {string} */ url) {
	const headers = { 'user-agent': 'pins-check', accept: 'application/json' };
	if (process.env.GH_TOKEN && url.startsWith('https://api.github.com/'))
		headers.authorization = `Bearer ${process.env.GH_TOKEN}`;
	const r = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
	if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
	return r.json();
}
const latest = async (/** @type {string} */ repo) =>
	String((await json(`https://api.github.com/repos/${repo}/releases/latest`)).tag_name).replace(
		/^v/,
		''
	);

/** The newest version the Go proxy knows of a module. */
const newestModule = async (/** @type {string} */ path) =>
	String((await json(`https://proxy.golang.org/${path}/@latest`)).Version).replace(/^v/, '');

if (import.meta.url === `file://${process.argv[1]}`) {
	const pins = readPins();
	const newest = {
		node: newestOfLine(await json('https://nodejs.org/dist/index.json'), pins.node),
		restic: await latest('restic/restic'),
		caddy: await latest('caddyserver/caddy'),
		'caddy-rules': await newestModule('github.com/corazawaf/coraza-coreruleset/crs/v4'),
		rclone: await latest('rclone/rclone')
	};
	for (const name of Object.keys(pins))
		console.log(`${name}: ${pins[name]} (newest ${newest[name]})`);
	const lines = behind(pins, newest);
	for (const line of lines) console.error(`BEHIND ${line}`);
	process.exit(lines.length > 0 ? 1 : 0);
}
