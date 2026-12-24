import { describe, expect, it } from 'vitest';
import { checkErrorText } from './update-labels.js';

// audit 2026-12-23: the hourly limit read as "refused (403)", with no word on when it ends
describe('the error of an update check', () => {
	it('says when the hourly limit is lifted', () => {
		const text = checkErrorText('GitHub rate limit reached until 2026-12-24T12:30:00.000Z');
		expect(text).toMatch(/istek sınırı doldu|request limit is used up/);
		expect(text).toMatch(/2026|24/);
		expect(checkErrorText('GitHub refused the request (403)')).toContain('403');
	});
});
