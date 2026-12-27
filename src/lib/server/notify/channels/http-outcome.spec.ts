import { describe, expect, it } from 'vitest';
import { UnsafeTargetError } from '#lib/server/platform/safe-fetch.js';
import { httpOutcome, sendFailure } from './http-outcome.js';

describe('what an answer to a delivery means', () => {
	it.each([
		[200, true, undefined],
		[204, true, undefined],
		[302, false, false],
		[404, false, true],
		[408, false, false],
		[429, false, false],
		[503, false, false]
	])('%i', (status, ok, permanent) => {
		const r = httpOutcome({ status, text: 'why' });
		expect(r.ok).toBe(ok);
		if (!r.ok) expect(r).toEqual({ ok: false, error: `HTTP ${status} why`, permanent });
	});
	it('tries again when nothing answered, but not at an address that is refused', () => {
		expect(sendFailure(new Error('reset'))).toEqual({
			ok: false,
			error: 'reset',
			permanent: false
		});
		expect(sendFailure(new UnsafeTargetError('private'))).toMatchObject({ permanent: true });
	});
});
