import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from './config.js';

const VERSION = 'v1';

function keyBuffer(key: string): Buffer {
	return Buffer.from(key, 'base64');
}

/** AES-256-GCM. Output: `v1:<iv b64>:<tag b64>:<ciphertext b64>`. */
export function encryptSecret(plain: string, key: string = config.APP_KEY): string {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', keyBuffer(key), iv);
	const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();
	return [VERSION, iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
}

/** Throws when the value is malformed or was tampered with. */
export function decryptSecret(value: string, key: string = config.APP_KEY): string {
	const [version, iv, tag, ct] = value.split(':');
	if (version !== VERSION || !iv || !tag || ct === undefined) throw new Error('Invalid secret');
	const decipher = createDecipheriv('aes-256-gcm', keyBuffer(key), Buffer.from(iv, 'base64'));
	decipher.setAuthTag(Buffer.from(tag, 'base64'));
	return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString(
		'utf8'
	);
}
