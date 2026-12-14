import { describe, expect, it } from 'vitest';
import { openSetupState, sealSetupState } from '../auth/setup.js';
import { signPayload, verifyPayload } from './signed-cookie.js';

const KEY = Buffer.alloc(32, 9).toString('base64');
const OTHER = Buffer.alloc(32, 8).toString('base64');

describe('signed cookie', () => {
	it('verifies a fresh payload', () => {
		const v = signPayload('login', { uid: 1 }, 60_000, KEY, 1000);
		expect(verifyPayload<{ uid: number }>('login', v, KEY, 2000)?.uid).toBe(1);
	});

	it('rejects tampering, wrong key, wrong purpose and expiry', () => {
		const v = signPayload('login', { uid: 1 }, 60_000, KEY, 1000);
		const [payload, sig] = v.split('.');
		const forged = Buffer.from(JSON.stringify({ uid: 2, exp: 99_999_999 })).toString('base64url');
		expect(verifyPayload('login', `${forged}.${sig}`, KEY, 2000)).toBeNull();
		expect(verifyPayload('login', `${payload}.${sig}x`, KEY, 2000)).toBeNull();
		expect(verifyPayload('login', v, OTHER, 2000)).toBeNull();
		expect(verifyPayload('setup', v, KEY, 2000)).toBeNull();
		expect(verifyPayload('login', v, KEY, 61_001)).toBeNull();
		expect(verifyPayload('login', undefined, KEY)).toBeNull();
		expect(verifyPayload('login', 'a.b.c', KEY)).toBeNull();
	});
});

describe('setup state cookie', () => {
	it('round-trips and does not expose the secret in clear text', () => {
		const sealed = sealSetupState(
			{ step: 3, username: 'admin', totpSecret: 'JBSWY3DPEHPK3PXP' },
			KEY,
			1000
		);
		expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
		const payload = Buffer.from(sealed.split('.')[0], 'base64url').toString();
		expect(payload).not.toContain('JBSWY3DPEHPK3PXP');
		expect(openSetupState(sealed, KEY, 2000)?.username).toBe('admin');
	});

	it('rejects tampered, foreign and expired state (30 minutes)', () => {
		const sealed = sealSetupState({ step: 2 }, KEY, 1000);
		const [p, s] = sealed.split('.');
		expect(openSetupState(`${p}A.${s}`, KEY, 2000)).toBeNull();
		expect(openSetupState(sealed, OTHER, 2000)).toBeNull();
		expect(openSetupState(sealed, KEY, 1000 + 30 * 60_000 + 1)).toBeNull();
		expect(openSetupState(sealed, KEY, 1000 + 29 * 60_000)?.step).toBe(2);
	});
});
