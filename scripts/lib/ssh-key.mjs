// An Ed25519 key pair in OpenSSH's own formats, made in memory with the platform crypto: the private
// key as `ssh-keygen -Y sign` reads it, the public key as an allowed-signers line for `-Y verify`.
// Used for the release signing key (scripts/release-key.mjs) and its tests.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

/** The identity and namespace of release signatures (`ssh-keygen -I … -n …`). */
export const RELEASE_SIGNER = 'atc-server-release';

const u32 = (n) => {
	const b = Buffer.alloc(4);
	b.writeUInt32BE(n);
	return b;
};
const str = (v) => {
	const b = Buffer.isBuffer(v) ? v : Buffer.from(v);
	return Buffer.concat([u32(b.length), b]);
};

/** A new key pair: `privateKey` (OpenSSH PEM text) and `publicKey` (`ssh-ed25519 AAAA…`). */
export function ed25519KeyPair(comment = RELEASE_SIGNER) {
	const { privateKey } = generateKeyPairSync('ed25519');
	const jwk = privateKey.export({ format: 'jwk' });
	const seed = Buffer.from(jwk.d, 'base64url');
	const pub = Buffer.from(jwk.x, 'base64url');
	const pubBlob = Buffer.concat([str('ssh-ed25519'), str(pub)]);
	const check = randomBytes(4);
	let secret = Buffer.concat([
		check,
		check,
		str('ssh-ed25519'),
		str(pub),
		str(Buffer.concat([seed, pub])),
		str(comment)
	]);
	// padded to the cipher block size (8 for "none") with 1, 2, 3…
	const pad = (8 - (secret.length % 8)) % 8;
	secret = Buffer.concat([secret, Buffer.from(Array.from({ length: pad }, (_, i) => i + 1))]);
	const body = Buffer.concat([
		Buffer.from('openssh-key-v1\0'),
		str('none'),
		str('none'),
		str(''),
		u32(1),
		str(pubBlob),
		str(secret)
	]).toString('base64');
	const lines = body.match(/.{1,70}/g) ?? [];
	return {
		privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines.join('\n')}\n-----END OPENSSH PRIVATE KEY-----\n`,
		publicKey: `ssh-ed25519 ${pubBlob.toString('base64')}`
	};
}

/** The public half (`ssh-ed25519 AAAA…`) that an OpenSSH private key file carries in the clear. */
export function publicOf(privateKey) {
	const body = Buffer.from(privateKey.replace(/-----[^\n]*-----|\s/g, ''), 'base64');
	let at = Buffer.byteLength('openssh-key-v1\0');
	const next = () => {
		const size = body.readUInt32BE(at);
		at += 4 + size;
		return body.subarray(at - size, at);
	};
	for (let i = 0; i < 3; i++) next();
	// how many keys: always one
	at += 4;
	return `ssh-ed25519 ${next().toString('base64')}`;
}

/** The allowed-signers line `ssh-keygen -Y verify` checks release signatures against. */
export const allowedSigner = (publicKey) =>
	`${RELEASE_SIGNER} namespaces="${RELEASE_SIGNER}" ${publicKey}`;

/**
 * A key that signs in memory as `ssh-keygen -Y sign` does (the SSHSIG format), for tests: the private
 * half never leaves this object, no file or argument holds it. `publicKey` is `ssh-ed25519 AAAA…`.
 */
export function ed25519Signer() {
	const { privateKey, publicKey } = generateKeyPairSync('ed25519');
	const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
	const pubBlob = Buffer.concat([str('ssh-ed25519'), str(pub)]);
	return {
		publicKey: `ssh-ed25519 ${pubBlob.toString('base64')}`,
		/** The armored signature of `data` (a Buffer or string) in `namespace`. */
		sign(data, namespace = RELEASE_SIGNER) {
			const hash = createHash('sha512').update(data).digest();
			const signed = Buffer.concat([
				Buffer.from('SSHSIG'),
				str(namespace),
				str(''),
				str('sha512'),
				str(hash)
			]);
			const raw = sign(null, signed, privateKey);
			const blob = Buffer.concat([
				Buffer.from('SSHSIG'),
				u32(1),
				str(pubBlob),
				str(namespace),
				str(''),
				str('sha512'),
				str(Buffer.concat([str('ssh-ed25519'), str(raw)]))
			]).toString('base64');
			const lines = blob.match(/.{1,70}/g) ?? [];
			return `-----BEGIN SSH SIGNATURE-----\n${lines.join('\n')}\n-----END SSH SIGNATURE-----\n`;
		}
	};
}
