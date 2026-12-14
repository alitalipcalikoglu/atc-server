import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from './crypto.js';

const KEY = Buffer.alloc(32, 1).toString('base64');
const OTHER = Buffer.alloc(32, 2).toString('base64');

describe('secret encryption', () => {
	it('round-trips and uses a fresh iv each time', () => {
		const a = encryptSecret('JBSWY3DPEHPK3PXP', KEY);
		const b = encryptSecret('JBSWY3DPEHPK3PXP', KEY);
		expect(a).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);
		expect(a).not.toBe(b);
		expect(decryptSecret(a, KEY)).toBe('JBSWY3DPEHPK3PXP');
	});

	it('round-trips the empty string and unicode', () => {
		expect(decryptSecret(encryptSecret('', KEY), KEY)).toBe('');
		expect(decryptSecret(encryptSecret('şifre ✓', KEY), KEY)).toBe('şifre ✓');
	});

	it('detects tampering in every part', () => {
		const [v, iv, tag, ct] = encryptSecret('secret-value', KEY).split(':');
		const flip = (b64: string) => {
			const buf = Buffer.from(b64, 'base64');
			buf[0] = buf[0] ^ 1;
			return buf.toString('base64');
		};
		expect(() => decryptSecret([v, flip(iv), tag, ct].join(':'), KEY)).toThrow();
		expect(() => decryptSecret([v, iv, flip(tag), ct].join(':'), KEY)).toThrow();
		expect(() => decryptSecret([v, iv, tag, flip(ct)].join(':'), KEY)).toThrow();
	});

	it('rejects the wrong key and malformed input', () => {
		const enc = encryptSecret('x', KEY);
		expect(() => decryptSecret(enc, OTHER)).toThrow();
		expect(() => decryptSecret('v2:a:b:c', KEY)).toThrow();
		expect(() => decryptSecret('garbage', KEY)).toThrow();
	});
});
