import { describe, expect, it } from 'vitest';
import {
	burnVerify,
	checkPasswordPolicy,
	hashPassword,
	needsRehash,
	verifyHash
} from './password.js';

describe('password policy', () => {
	it('enforces length bounds', () => {
		expect(checkPasswordPolicy('short-one', 'admin')).toBe('too_short');
		expect(checkPasswordPolicy('x'.repeat(129), 'admin')).toBe('too_long');
		expect(checkPasswordPolicy('x1'.repeat(6), 'admin')).toBeNull();
	});

	it('rejects the username inside the password, case-insensitively', () => {
		expect(checkPasswordPolicy('MyAdmin-Pass-9876', 'admin')).toBe('contains_username');
	});

	it('rejects common passwords and repeated characters', () => {
		expect(checkPasswordPolicy('password1234', 'bob')).toBe('common');
		expect(checkPasswordPolicy('123456789012', 'bob')).toBe('common');
		expect(checkPasswordPolicy('aaaaaaaaaaaaaa', 'bob')).toBe('common');
		expect(checkPasswordPolicy('correct-horse-battery', 'bob')).toBeNull();
	});
});

describe('password hashing', () => {
	it('hashes with argon2id at the configured cost and verifies', async () => {
		const hash = await hashPassword('correct-horse-battery');
		expect(hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
		expect(await verifyHash(hash, 'correct-horse-battery')).toBe(true);
		expect(await verifyHash(hash, 'wrong')).toBe(false);
		expect(needsRehash(hash)).toBe(false);
	});

	it('flags weaker hashes for rehash and tolerates garbage hashes', async () => {
		expect(needsRehash('$argon2id$v=19$m=4096,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA')).toBe(
			true
		);
		expect(await verifyHash('not-a-hash', 'x')).toBe(false);
		await expect(burnVerify('anything')).resolves.toBeUndefined();
	});
});
