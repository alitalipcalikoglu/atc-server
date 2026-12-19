// WireGuard keys made in memory with the platform crypto (X25519): no `wg genkey`, nothing on argv
// or in a temporary file.
import { generateKeyPairSync, randomBytes } from 'node:crypto';

const toStd = (b64url: string | undefined): string => {
	if (!b64url) throw new Error('key export failed');
	return Buffer.from(b64url, 'base64url').toString('base64');
};

export function wgKeyPair(): { privateKey: string; publicKey: string } {
	const { privateKey, publicKey } = generateKeyPairSync('x25519');
	return {
		privateKey: toStd(privateKey.export({ format: 'jwk' }).d),
		publicKey: toStd(publicKey.export({ format: 'jwk' }).x)
	};
}

export const wgPresharedKey = (): string => randomBytes(32).toString('base64');
