// Release signatures as install.sh and install/update.sh check them, with a throw-away key made the
// way scripts/release-key.mjs makes the real one (OpenSSH's formats, built in memory).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowedSigner, ed25519KeyPair, RELEASE_SIGNER } from './lib/ssh-key.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const verify = (file, sig, allowed) =>
	spawnSync('bash', [
		'-c',
		'ATC_UPDATE_LIB=1 . "$0"; verify_release "$1" "$2" "$3"',
		join(root, 'install/update.sh'),
		file,
		sig,
		allowed
	]).status === 0;

test('a release signed with the key checks out; a changed one or another key does not', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-sign-'));
	try {
		const key = ed25519KeyPair();
		const other = ed25519KeyPair();
		writeFileSync(join(dir, 'key'), key.privateKey, { mode: 0o600 });
		writeFileSync(join(dir, 'allowed'), `${allowedSigner(key.publicKey)}\n`);
		writeFileSync(join(dir, 'other'), `${allowedSigner(other.publicKey)}\n`);
		const archive = join(dir, 'atc-server-1.0.0.tar.gz');
		writeFileSync(archive, 'release bytes');
		// as the release workflow signs
		execFileSync('ssh-keygen', [
			'-Y',
			'sign',
			'-q',
			'-f',
			join(dir, 'key'),
			'-n',
			RELEASE_SIGNER,
			archive
		]);
		assert.equal(verify(archive, `${archive}.sig`, join(dir, 'allowed')), true);
		assert.equal(verify(archive, `${archive}.sig`, join(dir, 'other')), false);
		writeFileSync(archive, 'release bytes, changed');
		assert.equal(verify(archive, `${archive}.sig`, join(dir, 'allowed')), false);
		// no signature, no key: refused
		assert.equal(verify(archive, join(dir, 'missing.sig'), join(dir, 'allowed')), false);
		assert.equal(verify(archive, `${archive}.sig`, join(dir, 'missing')), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// a first installation checks with the line in install.sh, an update with the file the release
// carries: both must be the key GitHub signs with
test('install.sh carries the same public key as install/release-signing.pub', () => {
	const file = readFileSync(join(root, 'install/release-signing.pub'), 'utf8').trim();
	const line = /^RELEASE_SIGNER_LINE='(.*)'$/m.exec(
		readFileSync(join(root, 'install.sh'), 'utf8')
	)?.[1];
	assert.match(
		file,
		new RegExp(`^${RELEASE_SIGNER} namespaces="${RELEASE_SIGNER}" ssh-ed25519 \\S+$`)
	);
	assert.equal(line, file);
});
