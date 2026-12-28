// The release signing keys (scripts/lib/release-keys.mjs). The active key's private half is a secret of
// the repository's `release` environment, which only version tags may use. The next key's is not on
// GitHub: whoever takes the account over would have both, and a rotation would lock nobody out. It
// is a file of the owner's (`--key-file`, outside the repository, readable by them alone), kept
// somewhere safe, and goes to GitHub through gh's standard input at the rotation that makes it the
// active one. The public halves are written to install/release-signing.pub, which every release carries, into
// install.sh, which a first installation checks with, and into the README and the installation document of both languages, which
// an administrator checks install.sh itself with.
//   node scripts/release-key.mjs --init --key-file <new>          the first active and next keys
//   node scripts/release-key.mjs --add-next --key-file <new>      a next key beside the active one
//   node scripts/release-key.mjs --replace-next --key-file <new>  another next key for the present one
//   node scripts/release-key.mjs --rotate --next-key <file> --key-file <new>
//                                                next becomes active, a new next key
// Then the change is released like any other: installations take the new list with that release
// (signed still by a key they trust). Steps: docs/surum-imzasi.md.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowedSigner, ed25519KeyPair, publicOf } from './lib/ssh-key.mjs';
import {
	embedDocSigners,
	embedSigners,
	formatSigners,
	parseSigners,
	replacedNext,
	rotated,
	rotationProblem,
	SLOTS,
	withNext
} from './lib/release-keys.mjs';

const PUB = 'install/release-signing.pub';
const DOCS = ['README.md', 'docs/KURULUM.md', 'README.en.md', 'docs/en/installation.md'];
const args = process.argv.slice(2);
const at = args.indexOf('--repo');
const repo = at >= 0 ? args[at + 1] : 'alitalipcalikoglu/atc-server';
const envAt = args.indexOf('--env');
/** The GitHub environment that holds the keys (RELEASE_ENVIRONMENT in release.yml). */
const env = envAt >= 0 ? args[envAt + 1] : 'release';
const valueOf = (name) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
};
const stop = (why, code = 1) => {
	console.error(why);
	process.exit(code);
};
const mode = ['--init', '--add-next', '--replace-next', '--rotate'].find((m) => args.includes(m));
const keyFile = valueOf('--key-file');
if (!mode || !keyFile)
	stop(
		'usage: release-key.mjs --init | --add-next | --replace-next | --rotate --next-key <file>  --key-file <new file> [--repo owner/name] [--env release]',
		2
	);
const checkout = resolve(dirname(fileURLToPath(import.meta.url)), '..') + sep;
if (resolve(keyFile).startsWith(checkout)) stop('--key-file: outside the repository, please');
if (existsSync(keyFile)) stop(`${keyFile} exists; a key is never written over`);

/** Puts a private half on GitHub as the secret `slot`. */
function toGitHub(slot, privateKey) {
	const gh = spawnSync('gh', ['secret', 'set', slot, '--env', env, '--repo', repo], {
		input: privateKey,
		stdio: ['pipe', 'ignore', 'inherit']
	});
	if (gh.status !== 0) stop(`gh secret set ${slot} --env ${env} failed; the key list is unchanged`);
	// the key this slot held before, if it was a repository secret: every workflow could read that
	spawnSync('gh', ['secret', 'delete', slot, '--repo', repo], { stdio: 'ignore' });
}

/** A new next key: its private half goes to `--key-file`. Returns the allowed-signers line. */
function newNext() {
	const { privateKey, publicKey } = ed25519KeyPair();
	writeFileSync(keyFile, privateKey, { mode: 0o600, flag: 'wx' });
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
/** A secret of GitHub that is not needed any more once the new list is released. */
let spare = null;
if (mode === '--init') {
	if (existsSync(PUB)) stop(`${PUB} exists; use --add-next or --rotate`);
	const { privateKey, publicKey } = ed25519KeyPair();
	toGitHub(SLOTS[0], privateKey);
	entries = [{ role: 'active', slot: SLOTS[0], line: allowedSigner(publicKey) }];
	entries = withNext(entries, newNext());
} else {
	const now = parseSigners(readFileSync(PUB, 'utf8'));
	const next = now.find((e) => e.role === 'next');
	if (mode === '--add-next') {
		if (next) stop('there is a next key already; --rotate to use it, --replace-next for another');
		entries = withNext(now, newNext());
	} else if (mode === '--replace-next') {
		if (!next) stop('there is no next key; --add-next');
		entries = replacedNext(now, newNext());
		spare = next.slot;
	} else {
		// before any secret changes: the key list of the newest published release
		const problem = rotationProblem(now, publishedSigners());
		if (problem) stop(`${problem}; nothing changed`);
		const file = valueOf('--next-key');
		if (!file) stop('--next-key: the file with the private half of the next key', 2);
		const privateKey = readFileSync(file, 'utf8');
		if (allowedSigner(publicOf(privateKey)) !== next.line)
			stop(`${file} is not the next key of ${PUB}; nothing changed`);
		toGitHub(next.slot, privateKey);
		spare = now.find((e) => e.role === 'active').slot;
		entries = rotated(now, newNext());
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
console.log(`the private half of the next key: ${keyFile} (keep it safe, and not on GitHub)`);
if (spare)
	console.log(
		`once a release with this list is out: gh secret delete ${spare} --env ${env} --repo ${repo}`
	);
