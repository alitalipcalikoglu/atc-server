// The list of sums of a Node release (SHASUMS256.txt) is taken only with the signature of somebody of
// Node's release team. Audit 2026-12-23: the list came from where the archive comes from, so it said
// only that both came from there. The keys ship with the product (install/node-release-keys.gpg, the
// ones nodejs/release-keys and Node's README name; scripts/node-release-keys.sh writes it) and gpgv
// checks, a package install.sh adds.
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from './exec.ts';
import { hasProgram } from './os/files.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

/** Why a list of sums is not taken; the panel says each in its own words. */
export type SignatureRefusal = 'unknown_key' | 'bad' | 'missing' | 'no_verifier';
export type SignatureVerdict =
	| { ok: true; key: string; signer: string }
	| { ok: false; why: 'unknown_key' | 'bad'; key: string | null };

const KEYRING = join('install', 'node-release-keys.gpg');

/** The keys that came with this release: beside the bundle, or beside the sources. */
export function shippedKeyring(from = import.meta.dirname): string | null {
	let dir = from;
	for (let i = 0; i < 5; i++) {
		if (existsSync(join(dir, KEYRING))) return join(dir, KEYRING);
		dir = dirname(dir);
	}
	return null;
}

/** What one signature came to. */
const RESULTS = ['GOODSIG', 'EXPKEYSIG', 'EXPSIG', 'REVKEYSIG', 'BADSIG', 'ERRSIG'];
/** `ERRSIG`'s reason when the key is not in the keyring. */
const NO_PUBLIC_KEY = '9';

/**
 * Reads what gpgv wrote for `--status-fd`. Its exit code says too little: a signature made with a
 * revoked key ends with 0. Taken: exactly one signature, good, with a key of the keyring; one whose
 * key has expired since counts (the keys here are the ones of the day of this release, and old
 * versions of Node are signed with keys that have run out). Not taken: a wrong signature, a revoked
 * key, a signature with a time limit that has passed, more than one signature.
 */
export function signatureVerdict(status: string): SignatureVerdict {
	const lines = status
		.split('\n')
		.filter((l) => l.startsWith('[GNUPG:] '))
		.map((l) => l.slice(9).trim().split(' '));
	const results = lines.filter((l) => RESULTS.includes(l[0] ?? ''));
	const valid = lines.filter((l) => l[0] === 'VALIDSIG');
	const [result] = results;
	if (results.length !== 1 || !result) return { ok: false, why: 'bad', key: null };
	const key = result[1] ?? null;
	if (result[0] === 'ERRSIG')
		return {
			ok: false,
			why: result[6] === NO_PUBLIC_KEY ? 'unknown_key' : 'bad',
			// the whole fingerprint where gpgv gives it
			key: result[7] ?? key
		};
	if ((result[0] !== 'GOODSIG' && result[0] !== 'EXPKEYSIG') || valid.length !== 1)
		return { ok: false, why: 'bad', key };
	const fields = valid[0]!;
	// the key that stands in the list: the last field names it when a subkey signed
	return { ok: true, key: fields[10] ?? fields[1] ?? '', signer: result.slice(2).join(' ') };
}

/** Checks `sums` against its detached signature with the keys of `keyring`. */
export async function checkSignature(
	sums: Buffer,
	signature: Buffer,
	keyring: string
): Promise<SignatureVerdict> {
	const dir = await mkdtemp(join(tmpdir(), 'atc-node-sums-'));
	try {
		await writeFile(join(dir, 'sums'), sums, { mode: 0o600 });
		await writeFile(join(dir, 'sums.sig'), signature, { mode: 0o600 });
		// its own empty home: nothing of root's keys is read, nothing is written beside them
		const r = await exec(
			'gpgv',
			[
				'--homedir',
				dir,
				'--status-fd',
				'1',
				'--keyring',
				keyring,
				join(dir, 'sums.sig'),
				join(dir, 'sums')
			],
			{ okCodes: [0, 1, 2], timeoutMs: 30_000 }
		);
		return signatureVerdict(r.stdout);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

const refused = (version: string, why: SignatureRefusal, message: string, key?: string | null) =>
	new AgentError('exec_failed', message, {
		reason: 'signature',
		why,
		version,
		...(key ? { key } : {})
	});

/**
 * The list of sums of `version`, once Node's release team is known to have signed it; who signed.
 * Refuses with what the panel can tell the administrator (`detail.why`).
 */
export async function signedBy(
	version: string,
	sums: Buffer,
	signature: Buffer | null,
	keyring = shippedKeyring()
): Promise<{ key: string; signer: string }> {
	if (!signature)
		throw refused(version, 'missing', `the list of sums of Node ${version} is not signed`);
	if (!keyring)
		throw new AgentError(
			'internal',
			'the keys of Node releases are missing from this installation'
		);
	if (!(await hasProgram('gpgv')))
		throw refused(
			version,
			'no_verifier',
			'gpgv is not installed: the signature of the list of sums cannot be checked'
		);
	const verdict = await checkSignature(sums, signature, keyring);
	if (verdict.ok) return { key: verdict.key, signer: verdict.signer };
	throw verdict.why === 'unknown_key'
		? refused(
				version,
				'unknown_key',
				`the list of sums of Node ${version} is signed with a key this version of the panel does not know (${verdict.key ?? '?'}); the keys of Node's release team come with the panel`,
				verdict.key
			)
		: refused(
				version,
				'bad',
				`the signature on the list of sums of Node ${version} is not a valid one of Node's release team`,
				verdict.key
			);
}
