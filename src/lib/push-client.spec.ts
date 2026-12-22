import { describe, expect, it } from 'vitest';
import { pushErrorText } from './push-client.js';

// review (whole-project analysis): what the browser threw was shown in the browser's own words
describe('pushErrorText', () => {
	it('shows the panel own reason and replaces what the browser threw', () => {
		expect(pushErrorText(new Error('Sunucu kaydedemedi'), 'x')).toBe('Sunucu kaydedemedi');
		expect(pushErrorText(new DOMException('Registration failed'), 'x')).toBe('x');
		expect(pushErrorText(new TypeError('Failed to fetch'), 'x')).toBe('x');
		expect(pushErrorText(null, 'x')).toBe('x');
	});
});
