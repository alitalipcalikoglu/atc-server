import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const there = vi.hoisted(() => ({ gpgv: true }));
vi.mock('./os/files.ts', async (original) => ({
	...(await original<typeof import('./os/files.ts')>()),
	hasProgram: (name: string) => Promise.resolve(name !== 'gpgv' || there.gpgv)
}));

import { checkSignature, shippedKeyring, signatureVerdict, signedBy } from './node-signature.ts';

const data = (name: string) => readFileSync(new URL(`./testdata/${name}`, import.meta.url));
const NEW = 'node-v26.15.0-SHASUMS256.txt';
const OLD = 'node-v10.24.1-SHASUMS256.txt';
const SIGNER = '5BE8A3F6C8A5C01D106C0AD820B1A390B168D356';
const status = (...lines: string[]) => lines.map((l) => `[GNUPG:] ${l}`).join('\n');
const VALID = `VALIDSIG ${SIGNER} 2026-12-09 1796804639 0 4 0 22 8 00 ${SIGNER}`;

// audit 2026-12-23: the list of sums of a Node release came from where the archive comes from and
// nothing else said that it was Node's
describe('what gpgv found', () => {
	it('takes one good signature of a key in the list', () => {
		expect(
			signatureVerdict(
				status(
					'NEWSIG',
					`KEY_CONSIDERED ${SIGNER} 0`,
					'GOODSIG 20B1A390B168D356 A B <a@b.c>',
					VALID
				)
			)
		).toEqual({ ok: true, key: SIGNER, signer: 'A B <a@b.c>' });
	});

	it('takes one of a key that has run out since, and names the key in the list for a subkey', () => {
		expect(
			signatureVerdict(
				status(
					'EXPKEYSIG 933B01F40B5CA946 M B <m@b.c>',
					'VALIDSIG 0EFFE1BCEFD9C84E3D098152933B01F40B5CA946 2021-04-06 1617739011 0 4 0 1 8 00 C4F0DFFF4E8C1A8236409D08E73BC641CC11F4C8'
				)
			)
		).toMatchObject({ ok: true, key: 'C4F0DFFF4E8C1A8236409D08E73BC641CC11F4C8' });
	});

	it('names the key nobody here knows', () => {
		expect(
			signatureVerdict(
				status(
					'NEWSIG',
					`ERRSIG 20B1A390B168D356 22 8 00 1796804639 9 ${SIGNER}`,
					'NO_PUBKEY 20B1A390B168D356'
				)
			)
		).toEqual({ ok: false, why: 'unknown_key', key: SIGNER });
	});

	it('takes nothing else', () => {
		const bad = (text: string) =>
			expect(signatureVerdict(text)).toMatchObject({ ok: false, why: 'bad' });
		bad(status('NEWSIG', 'BADSIG 20B1A390B168D356 A B <a@b.c>'));
		// gpgv ends with 0 for these two: its exit code decides nothing here
		bad(status('REVKEYSIG 20B1A390B168D356 A B <a@b.c>', VALID));
		bad(status('EXPSIG 20B1A390B168D356 A B <a@b.c>', VALID));
		// a key of an algorithm this gpgv cannot check
		bad(status(`ERRSIG 20B1A390B168D356 99 8 00 1796804639 4 ${SIGNER}`));
		// two signatures, of which one is right
		bad(status('GOODSIG 20B1A390B168D356 A', VALID, 'BADSIG 1111111111111111 C'));
		bad(status('GOODSIG 20B1A390B168D356 A', VALID, 'GOODSIG 20B1A390B168D356 A', VALID));
		bad(status('GOODSIG 20B1A390B168D356 A B <a@b.c>'));
		bad('');
		// a line that only looks like gpgv's
		bad(`GOODSIG 20B1A390B168D356 A\n${VALID}`);
	});
});

describe('the keys that come with the product', () => {
	const keyring = shippedKeyring();
	const list = readFileSync(
		new URL('../../install/node-release-keys.txt', import.meta.url),
		'utf8'
	);
	const listed = [...list.matchAll(/^([0-9A-F]{40}) {2}\S/gm)].map((m) => m[1]!).sort();

	it('are found beside the sources and beside the bundle', () => {
		expect(keyring).toMatch(/\/install\/node-release-keys\.gpg$/);
		expect(shippedKeyring(join(import.meta.dirname, '..', '..', 'build-agent'))).toBe(keyring);
		expect(shippedKeyring('/')).toBeNull();
	});

	it('are the ones the list beside them names', () => {
		expect(listed.length).toBeGreaterThanOrEqual(30);
		expect(listed).toContain(SIGNER);
		const sum = createHash('sha256').update(readFileSync(keyring!)).digest('hex');
		expect(list).toContain(`# sha256 ${sum}\n`);
	});

	it.skipIf(!existsSync('/usr/bin/gpg'))('hold exactly those keys', () => {
		const home = mkdtempSync(join(tmpdir(), 'atc-gpg-'));
		try {
			const out = execFileSync(
				'gpg',
				['--homedir', home, '--batch', '--with-colons', '--show-keys', keyring!],
				{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
			).split('\n');
			const primary = out
				.filter((l, i) => l.startsWith('fpr:') && out[i - 1]?.startsWith('pub:'))
				.map((l) => l.split(':')[9]!);
			expect(primary.sort()).toEqual(listed);
			// none of them is revoked: a revoked key is taken out of the list, not shipped
			expect(out.filter((l) => l.startsWith('pub:r:'))).toEqual([]);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});

describe.skipIf(!existsSync('/usr/bin/gpgv'))('a real list of sums', () => {
	const tmp = mkdtempSync(join(tmpdir(), 'atc-sig-'));
	const before = process.env.TMPDIR;
	process.env.TMPDIR = tmp;
	const refusal = (work: Promise<unknown>) =>
		work.then(
			() => null,
			(e: { detail?: unknown }) => e.detail
		);
	beforeEach(() => {
		there.gpgv = true;
	});
	afterAll(() => {
		if (before === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = before;
		rmSync(tmp, { recursive: true, force: true });
	});

	it("is taken with the signature of Node's release team, of today and of years ago", async () => {
		expect(await signedBy('v26.15.0', data(NEW), data(`${NEW}.sig`))).toMatchObject({
			key: SIGNER
		});
		// signed with a subkey that has run out since
		expect(await signedBy('v10.24.1', data(OLD), data(`${OLD}.sig`))).toMatchObject({
			key: 'C4F0DFFF4E8C1A8236409D08E73BC641CC11F4C8'
		});
		// nothing of the check stays behind
		expect(readdirSync(tmp)).toEqual([]);
	});

	it('is not taken with one letter changed, nor with the signature of another list', async () => {
		const changed = Buffer.from(data(NEW));
		changed[0] = changed[0] === 0x61 ? 0x62 : 0x61;
		expect(await refusal(signedBy('v26.15.0', changed, data(`${NEW}.sig`)))).toEqual({
			reason: 'signature',
			why: 'bad',
			version: 'v26.15.0',
			key: expect.any(String) as string
		});
		expect(await refusal(signedBy('v26.15.0', data(NEW), data(`${OLD}.sig`)))).toMatchObject({
			why: 'bad'
		});
		expect(
			await refusal(signedBy('v26.15.0', data(NEW), Buffer.from('no signature')))
		).toMatchObject({ why: 'bad' });
		expect(readdirSync(tmp)).toEqual([]);
	});

	it('is not taken when the key is not one of the list, and the key is named', async () => {
		const empty = join(tmp, 'empty.gpg');
		writeFileSync(empty, '');
		expect(await refusal(signedBy('v26.15.0', data(NEW), data(`${NEW}.sig`), empty))).toEqual({
			reason: 'signature',
			why: 'unknown_key',
			version: 'v26.15.0',
			key: SIGNER
		});
		expect(await checkSignature(data(NEW), data(`${NEW}.sig`), empty)).toMatchObject({
			ok: false
		});
		rmSync(empty);
	});

	it('is not taken without a signature, nor without the program that checks one', async () => {
		expect(await refusal(signedBy('v26.15.0', data(NEW), null))).toMatchObject({ why: 'missing' });
		there.gpgv = false;
		expect(await refusal(signedBy('v26.15.0', data(NEW), data(`${NEW}.sig`)))).toMatchObject({
			why: 'no_verifier'
		});
		await expect(signedBy('v26.15.0', data(NEW), data(`${NEW}.sig`), null)).rejects.toThrow(
			/missing from this installation/
		);
	});
});
