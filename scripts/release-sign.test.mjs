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
import {
	embeddedSigners,
	formatSigners,
	parseSigners,
	rotated,
	SLOTS,
	withNext
} from './lib/release-keys.mjs';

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

// a first installation checks with the copy in install.sh, an update with the file the release
// carries: both must list the keys GitHub signs with
test('install.sh carries the same keys as install/release-signing.pub', () => {
	const file = readFileSync(join(root, 'install/release-signing.pub'), 'utf8');
	const entries = parseSigners(file);
	assert.equal(entries[0].role, 'active');
	for (const e of entries)
		assert.match(
			e.line,
			new RegExp(`^${RELEASE_SIGNER} namespaces="${RELEASE_SIGNER}" ssh-ed25519 \\S+$`)
		);
	assert.equal(embeddedSigners(readFileSync(join(root, 'install.sh'), 'utf8')), file.trimEnd());
});

// the key was lost or had to change: servers trusted that one key only and refused every release
// signed with a new one
test('a rotation keeps every server able to update, one release at a time', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-rotate-'));
	try {
		const make = () => {
			const k = ed25519KeyPair();
			return { line: allowedSigner(k.publicKey), key: k.privateKey };
		};
		const [a, b, c] = [make(), make(), make()];
		const sign = (k, name) => {
			const file = join(dir, name);
			writeFileSync(file, name);
			writeFileSync(join(dir, 'key'), k.key, { mode: 0o600 });
			execFileSync('ssh-keygen', [
				'-Y',
				'sign',
				'-q',
				'-f',
				join(dir, 'key'),
				'-n',
				RELEASE_SIGNER,
				file
			]);
			return file;
		};
		const trusts = (entries, file) => {
			writeFileSync(join(dir, 'allowed'), formatSigners(entries));
			return verify(file, `${file}.sig`, join(dir, 'allowed'));
		};
		// release 1 lists A (active) and B (next), signed with A
		const one = withNext([{ role: 'active', slot: SLOTS[0], line: a.line }], b.line);
		assert.deepEqual(parseSigners(formatSigners(one)), one);
		// rotation: B signs from now on, C is the new next, A is gone
		const two = rotated(one, c.line);
		assert.deepEqual(
			two.map((e) => [e.role, e.slot, e.line]),
			[
				['active', SLOTS[1], b.line],
				['next', SLOTS[0], c.line]
			]
		);
		const release2 = sign(b, 'two.tar.gz');
		// a server on release 1 takes release 2; on release 2 it no longer takes A's signature
		assert.equal(trusts(one, release2), true);
		assert.equal(trusts(two, sign(a, 'forged.tar.gz')), false);
		// the next rotation goes on the same way
		const release3 = sign(c, 'three.tar.gz');
		assert.equal(trusts(two, release3), true);
		assert.equal(trusts(one, release3), false);
		assert.throws(() => rotated([one[0]], c.line), /next key/);
		assert.throws(() => withNext(one, c.line), /next key already/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
