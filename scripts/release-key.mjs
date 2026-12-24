// The release signing keys (scripts/lib/release-keys.mjs). A private half goes straight from memory
// to a secret of the repository's `release` environment, which only version tags may use (through
// gh's standard input, never a file, an argument or the output); a repository secret of the same
// name, left from before, is deleted; the public halves are written to install/release-signing.pub, which every
// release carries, into install.sh, which a first installation checks with, and into README.md and
// docs/KURULUM.md, which an administrator checks install.sh itself with.
//   GH_TOKEN=… node scripts/release-key.mjs --init       the first active and next keys
//   GH_TOKEN=… node scripts/release-key.mjs --add-next   a next key beside the active one
//   GH_TOKEN=… node scripts/release-key.mjs --rotate     next becomes active, a new next key
// After --add-next or --rotate the change is released like any other: installations take the new
// list with that release (signed still by a key they trust). Steps: docs/surum-imzasi.md.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { allowedSigner, ed25519KeyPair } from './lib/ssh-key.mjs';
import {
	embedDocSigners,
	embedSigners,
	formatSigners,
	parseSigners,
	rotated,
	rotationProblem,
	SLOTS,
	withNext
} from './lib/release-keys.mjs';

const PUB = 'install/release-signing.pub';
const DOCS = ['README.md', 'docs/KURULUM.md'];
const args = process.argv.slice(2);
const at = args.indexOf('--repo');
const repo = at >= 0 ? args[at + 1] : 'alitalipcalikoglu/atc-server';
const envAt = args.indexOf('--env');
/** The GitHub environment that holds the keys (RELEASE_ENVIRONMENT in release.yml). */
const env = envAt >= 0 ? args[envAt + 1] : 'release';
const mode = ['--init', '--add-next', '--rotate'].find((m) => args.includes(m));
if (!mode) {
	console.error(
		'usage: release-key.mjs --init | --add-next | --rotate [--repo owner/name] [--env release]'
	);
	process.exit(2);
}

/** A new key; its private half set as the secret `slot`. Returns the allowed-signers line. */
function newKey(slot) {
	const { privateKey, publicKey } = ed25519KeyPair();
	const gh = spawnSync('gh', ['secret', 'set', slot, '--env', env, '--repo', repo], {
		input: privateKey,
		stdio: ['pipe', 'ignore', 'inherit']
	});
	if (gh.status !== 0) {
		console.error(`gh secret set ${slot} --env ${env} failed; nothing written`);
		process.exit(1);
	}
	// the key this slot held before, if it was a repository secret: every workflow could read that
	spawnSync('gh', ['secret', 'delete', slot, '--repo', repo], { stdio: 'ignore' });
	return allowedSigner(publicKey);
}

/** install/release-signing.pub as the newest published release carries it; null when unreadable. */
function publishedSigners() {
	const tag = spawnSync(
		'gh',
		['release', 'view', '--repo', repo, '--json', 'tagName', '-q', '.tagName'],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
	);
	const name = tag.status === 0 ? tag.stdout.trim() : '';
	if (!name) return null;
	const file = spawnSync(
		'gh',
		[
			'api',
			'-H',
			'Accept: application/vnd.github.raw',
			`repos/${repo}/contents/${PUB}?ref=${encodeURIComponent(name)}`
		],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }
	);
	return file.status === 0 && file.stdout.trim() ? file.stdout : null;
}

let entries;
if (mode === '--init') {
	if (existsSync(PUB)) {
		console.error(`${PUB} exists; use --add-next or --rotate`);
		process.exit(1);
	}
	entries = [{ role: 'active', slot: SLOTS[0], line: newKey(SLOTS[0]) }];
	entries = withNext(entries, newKey(SLOTS[1]));
} else {
	const now = parseSigners(readFileSync(PUB, 'utf8'));
	if (mode === '--add-next') {
		const slot = SLOTS.find((s) => !now.some((e) => e.slot === s));
		if (!slot || now.some((e) => e.role === 'next')) {
			console.error('there is a next key already; --rotate to use it');
			process.exit(1);
		}
		entries = withNext(now, newKey(slot));
	} else {
		const active = now.find((e) => e.role === 'active');
		// before any secret is overwritten: the key list of the newest published release
		const problem = rotationProblem(now, publishedSigners());
		if (!active || problem) {
			console.error(`${problem ?? 'no active key'}; nothing changed`);
			process.exit(1);
		}
		// the retired key's secret is overwritten by the new next key
		entries = rotated(now, newKey(active.slot));
	}
}
const text = formatSigners(entries);
writeFileSync(PUB, text);
writeFileSync('install.sh', embedSigners(readFileSync('install.sh', 'utf8'), text));
// the copies an administrator checks install.sh with before running it
for (const doc of DOCS) writeFileSync(doc, embedDocSigners(readFileSync(doc, 'utf8'), text));
console.log(
	`${mode.slice(2)} done on ${repo}: active ${entries[0].slot}${entries[1] ? `, next ${entries[1].slot}` : ''}; ${PUB}, install.sh, ${DOCS.join(', ')} updated`
);
