import { describe, expect, it } from 'vitest';
import {
	consumeRecoveryCode,
	generateRecoveryCodes,
	hashRecoveryCodes,
	looksLikeRecoveryCode
} from './recovery.js';

describe('recovery codes', () => {
	it('generates ten unique xxxx-xxxx codes without ambiguous characters', () => {
		const codes = generateRecoveryCodes();
		expect(codes).toHaveLength(10);
		expect(new Set(codes).size).toBe(10);
		for (const c of codes) expect(c).toMatch(/^[a-hj-km-np-z2-9]{4}-[a-hj-km-np-z2-9]{4}$/);
	});

	it('consumes a code exactly once', async () => {
		const codes = ['abcd-efgh', 'jkmn-pqrs'];
		const hashes = await hashRecoveryCodes(codes);
		const after = await consumeRecoveryCode(hashes, ' ABCD-EFGH ');
		expect(after).toHaveLength(1);
		expect(await consumeRecoveryCode(after!, 'abcd-efgh')).toBeNull();
		expect(await consumeRecoveryCode(after!, 'jkmnpqrs')).toHaveLength(0);
		expect(await consumeRecoveryCode(hashes, 'zzzz-zzzz')).toBeNull();
	});

	it('tells recovery codes from totp codes', () => {
		expect(looksLikeRecoveryCode('abcd-efgh')).toBe(true);
		expect(looksLikeRecoveryCode('123456')).toBe(false);
	});
});
