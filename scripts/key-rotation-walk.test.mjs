// A server that missed several signing-key rotations updates through the releases in between
// (install/update.sh walk_to_target): each step is signed by a key the server trusts at that moment
// and lists the key of the step after it. The keys are made and used in memory (platform crypto);
// only public data (signatures, allowed-signers lists, archives) is written to the temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowedSigner, ed25519Signer } from './lib/ssh-key.mjs';
import { formatSigners, SLOTS } from './lib/release-keys.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://example.invalid/assets/';

/**
 * A world of releases: `list` is [version, signer, [active, next] keys it trusts, extra] newest
 * last. Writes each release's archive, checksum and signature as assets, its folder (with its
 * release-signing.pub) as an installed release would have, and GitHub's release list.
 */
function world(dir, list) {
	mkdirSync(join(dir, 'assets'), { recursive: true });
	mkdirSync(join(dir, 'releases'), { recursive: true });
	const json = [];
	for (const [version, signer, trusts, extra = {}] of list) {
		const name = `atc-server-${version}.tar.gz`;
		const bytes = `release ${version}`;
		writeFileSync(join(dir, 'assets', name), bytes);
		writeFileSync(
			join(dir, 'assets', `${name}.sha256`),
			`${createHash('sha256').update(bytes).digest('hex')}  ${name}\n`
		);
		writeFileSync(join(dir, 'assets', `${name}.sig`), signer.sign(bytes));
		const rel = join(dir, 'releases', version);
		mkdirSync(join(rel, 'install'), { recursive: true });
		writeFileSync(join(rel, 'package.json'), JSON.stringify({ version }));
		writeFileSync(
			join(rel, 'install/release-signing.pub'),
			formatSigners([
				{ role: 'active', slot: SLOTS[0], line: allowedSigner(trusts[0].publicKey) },
				{ role: 'next', slot: SLOTS[1], line: allowedSigner(trusts[1].publicKey) }
			])
		);
		json.push({
			tag_name: `v${version}`,
			draft: false,
			prerelease: false,
			...extra,
			assets: [name, `${name}.sha256`, `${name}.sig`].map((n) => ({ name: n, url: BASE + n }))
		});
	}
	writeFileSync(join(dir, 'releases.json'), JSON.stringify(json.reverse()));
}

/**
 * Runs update.sh's walk from release <from> to <target> with the network and the installer replaced:
 * an asset URL reads the file, "installing" checks the archive's checksum and signature as the real
 * install_url does and points current at that release. Returns the steps and the outcome.
 */
function walk(dir, from, target) {
	const script = `
		ATC_UPDATE_LIB=1 . "$0"
		APP_DIR="$1"; ASSETS="$1/assets"; STEPS="$1/steps"; mkdir -p "$STEPS"
		REPO=o/r TARGET_VERSION="$3" PRERELEASE=0 TOKEN_FILE=""
		URL="${BASE}atc-server-$3.tar.gz"; SHA=x
		log() { :; }
		fail() { echo "FAIL $*"; exit 1; }
		version_of() { node -p "require('$1/package.json').version"; }
		fetch_to() { local f="$ASSETS/\${1#${BASE}}"; [ -f "$f" ] && cp "$f" "$2"; }
		install_url() {
			local name="\${1#${BASE}}" hex
			hex="$(sha256sum "$ASSETS/$name" | cut -c1-64)"
			[ "$SHA" = x ] || [ "$2" = "$hex" ] || fail "checksum of $name"
			verify_release "$ASSETS/$name" "$3" "$PREV/install/release-signing.pub" || fail "signature of $name"
			name="\${name#atc-server-}"; name="\${name%.tar.gz}"
			echo "STEP $name"
			point_current "$APP_DIR/releases/$name" "$APP_DIR"
		}
		point_current "$APP_DIR/releases/$2" "$APP_DIR"
		PREV="$(readlink -f "$APP_DIR/current")"
		cp "$1/releases.json" "$STEPS/releases.json"
		fetch_to "$URL" /dev/null
		fetch_to "$URL.sig" "$STEPS/target.sig"
		walk_to_target "$STEPS"
		echo "AT $(version_of "$(readlink -f "$APP_DIR/current")")"
	`;
	const r = spawnSync('bash', ['-c', script, join(root, 'install/update.sh'), dir, from, target], {
		encoding: 'utf8',
		env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` }
	});
	return r.stdout.trim().split('\n');
}

test('a server three rotations behind walks through the releases in between to the newest', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-walk-'));
	try {
		const [k0, k1, k2, k3, k4, stranger] = Array.from({ length: 6 }, () => ed25519Signer());
		world(dir, [
			['1.0.0', k0, [k0, k1]],
			['1.1.0', k0, [k0, k1]],
			// rotation 1: k1 signs, k2 is the next key
			['1.2.0', k1, [k1, k2]],
			['1.3.0', k1, [k1, k2]],
			// a prerelease and a draft are no steps
			['1.3.5-rc.1', k2, [k2, k3], { prerelease: true }],
			['1.3.6', k1, [k1, k2], { draft: true }],
			// rotation 2
			['1.4.0', k2, [k2, k3]],
			// signed by a key no release lists: never a step
			['1.4.5', stranger, [stranger, stranger]],
			// rotation 3
			['1.5.0', k3, [k3, k4]]
		]);
		assert.deepEqual(walk(dir, '1.0.0', '1.5.0'), [
			'STEP 1.3.0',
			'STEP 1.4.0',
			'STEP 1.5.0',
			'AT 1.5.0'
		]);
		// a server that trusts the target's key goes there at once
		assert.deepEqual(walk(dir, '1.4.0', '1.5.0'), ['STEP 1.5.0', 'AT 1.5.0']);
		// resumable: a walk cut off after its first step goes on from the release it reached
		assert.deepEqual(walk(dir, '1.3.0', '1.5.0'), ['STEP 1.4.0', 'STEP 1.5.0', 'AT 1.5.0']);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('without a release signed by a trusted key the walk installs nothing', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-walk-'));
	try {
		const [k0, k1, k2, k3] = Array.from({ length: 4 }, () => ed25519Signer());
		world(dir, [
			['1.0.0', k0, [k0, k1]],
			// both keys lost: the next release is signed by a key no earlier release listed
			['1.1.0', k2, [k2, k3]],
			['1.2.0', k2, [k2, k3]]
		]);
		const out = walk(dir, '1.0.0', '1.2.0');
		assert.equal(out.length, 1);
		assert.match(out[0], /^FAIL 1\.0\.0 ile 1\.2\.0 arasında .* imzalanmış sürüm yok/);
		// a forged step (the signature of another archive) is refused when it is installed
		world(dir, [
			['1.0.0', k0, [k0, k1]],
			['1.1.0', k1, [k1, k2]],
			['1.2.0', k2, [k2, k3]]
		]);
		writeFileSync(join(dir, 'assets/atc-server-1.1.0.tar.gz.sig'), k1.sign('other bytes'));
		assert.deepEqual(walk(dir, '1.0.0', '1.2.0'), ['FAIL signature of atc-server-1.1.0.tar.gz']);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('the list of releases is read whole, not only its first hundred', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-walk-'));
	try {
		const all = Array.from({ length: 230 }, (_, i) => ({ tag_name: `v1.0.${230 - i}` }));
		for (const n of [1, 2, 3])
			writeFileSync(join(dir, `p${n}`), JSON.stringify(all.slice((n - 1) * 100, n * 100)));
		const r = spawnSync(
			'bash',
			[
				'-c',
				`ATC_UPDATE_LIB=1 . "$0"
				REPO=o/r TOKEN_FILE=""
				curl() { local to; while [ $# -gt 1 ]; do [ "$1" = -o ] && to="$2"; shift; done
					cp "$DIR/p\${1##*page=}" "$to"; }
				all_releases "$DIR"`,
				join(root, 'install/update.sh')
			],
			{ encoding: 'utf8', env: { ...process.env, DIR: dir } }
		);
		assert.equal(r.status, 0, r.stderr);
		assert.deepEqual(JSON.parse(readFileSync(join(dir, 'releases.json'), 'utf8')), all);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('release_steps lists only complete, published releases between the two versions', () => {
	const steps = spawnSync(
		'bash',
		['-c', 'ATC_UPDATE_LIB=1 . "$0"; release_steps 1.0.0 2.0.0 0', join(root, 'install/update.sh')],
		{
			encoding: 'utf8',
			input: JSON.stringify([
				{ tag_name: 'v2.0.0', assets: [] },
				{
					tag_name: 'v1.5.0',
					assets: ['', '.sha256', '.sig'].map((s) => ({
						name: `atc-server-1.5.0.tar.gz${s}`,
						url: `https://api.github.com/a/${s || 'tar'}`
					}))
				},
				// no signature
				{
					tag_name: 'v1.6.0',
					assets: ['', '.sha256'].map((s) => ({
						name: `atc-server-1.6.0.tar.gz${s}`,
						url: 'https://api.github.com/a'
					}))
				},
				// not https
				{
					tag_name: 'v1.7.0',
					assets: ['', '.sha256', '.sig'].map((s) => ({
						name: `atc-server-1.7.0.tar.gz${s}`,
						url: 'http://api.github.com/a'
					}))
				},
				{ tag_name: 'v0.9.0', assets: [] },
				'junk'
			])
		}
	);
	assert.equal(steps.status, 0, steps.stderr);
	assert.equal(
		steps.stdout,
		'1.5.0 https://api.github.com/a/tar https://api.github.com/a/.sha256 https://api.github.com/a/.sig\n'
	);
});
