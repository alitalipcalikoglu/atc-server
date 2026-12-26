// An Ed25519 key pair in OpenSSH's own formats, made in memory (no ssh-keygen, nothing on disk):
// the public line for authorized_keys and the private key file a client reads. The private half is
// handed to the browser once and never stored or logged; users who want a passphrase add it on
// their own computer (`ssh-keygen -p -f <file>`), which keeps the passphrase off this server.
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';

const TYPE = 'ssh-ed25519';

const u32 = (n: number): Buffer => {
	const b = Buffer.alloc(4);
	b.writeUInt32BE(n >>> 0);
	return b;
};
/** An SSH wire "string": length-prefixed bytes. */
const str = (v: Buffer | string): Buffer => {
	const b = typeof v === 'string' ? Buffer.from(v, 'utf8') : v;
	return Buffer.concat([u32(b.length), b]);
};

export type GeneratedKey = {
	/** One line for authorized_keys: `ssh-ed25519 AAAA… comment`. */
	publicKey: string;
	/** The OpenSSH private key file, unencrypted, PEM-wrapped at 70 columns. */
	privateKey: string;
	/** `SHA256:…` as ssh-keygen -l prints it. */
	fingerprint: string;
};

export function generateEd25519(comment: string): GeneratedKey {
	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
	const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url');
	const blob = Buffer.concat([str(TYPE), str(pub)]);

	const check = randomBytes(4);
	let secret = Buffer.concat([
		check,
		check,
		str(TYPE),
		str(pub),
		str(Buffer.concat([seed, pub])),
		str(comment)
	]);
	// pad to the "none" cipher's block size with 1, 2, 3…
	const pad = (8 - (secret.length % 8)) % 8;
	secret = Buffer.concat([secret, Buffer.from(Array.from({ length: pad }, (_, i) => i + 1))]);

	const body = Buffer.concat([
		Buffer.from('openssh-key-v1\0', 'binary'),
		str('none'),
		str('none'),
		str(''),
		u32(1),
		str(blob),
		str(secret)
	]).toString('base64');
	const lines = body.match(/.{1,70}/g) ?? [];
	seed.fill(0);
	secret.fill(0);
	return {
		publicKey: `${TYPE} ${blob.toString('base64')}${comment ? ` ${comment}` : ''}`,
		privateKey: [
			'-----BEGIN OPENSSH PRIVATE KEY-----',
			...lines,
			'-----END OPENSSH PRIVATE KEY-----',
			''
		].join('\n'),
		fingerprint: `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
	};
}
