import { describe, expect, it } from 'vitest';
import { signedIn } from './signed-in.js';

describe('signedIn', () => {
	it('gives the user of the request and answers 401 when there is none', () => {
		const user = { id: 1, username: 'atc' };
		expect(signedIn({ locals: { user } as unknown as App.Locals })).toBe(user);
		expect(() => signedIn({ locals: { user: null } as unknown as App.Locals })).toThrow(
			expect.objectContaining({ status: 401 })
		);
	});
});
