import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateEd25519 } from './ssh-keygen.js';

const hasSshKeygen = (() => {
	try {
		execFileSync('ssh-keygen', ['-?'], { stdio: 'ignore' });
		return true;
	} catch (err) {
		// ssh-keygen prints usage and exits 1 on -?; only a missing binary throws ENOENT
		return (err as NodeJS.ErrnoException).code !== 'ENOENT';
	}
})();

describe('generateEd25519', () => {
	it('makes a public line and a private key file in OpenSSH form', () => {
		const k = generateEd25519('deploy@host');
		expect(k.publicKey).toMatch(
			/^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]+=* deploy@host$/
		);
		expect(k.privateKey).toMatch(
			/^-----BEGIN OPENSSH PRIVATE KEY-----\n([A-Za-z0-9+/=]{1,70}\n)+-----END OPENSSH PRIVATE KEY-----\n$/
		);
		expect(k.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
		expect(generateEd25519('x').publicKey).not.toBe(generateEd25519('x').publicKey);
	});

	it.skipIf(!hasSshKeygen)('is read by ssh-keygen: same public key and fingerprint', () => {
		const k = generateEd25519('deploy@host');
		const dir = mkdtempSync(join(tmpdir(), 'atc-key-'));
		try {
			const file = join(dir, 'id');
			writeFileSync(file, k.privateKey);
			chmodSync(file, 0o600);
			expect(execFileSync('ssh-keygen', ['-y', '-f', file]).toString().trim()).toBe(k.publicKey);
			expect(execFileSync('ssh-keygen', ['-l', '-f', file]).toString()).toContain(k.fingerprint);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
