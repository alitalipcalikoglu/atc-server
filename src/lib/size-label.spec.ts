// audit 2026-12-23: a size measured in part and one not measured at all were shown as plain figures
import { describe, expect, it } from 'vitest';
import { sizeLabel } from './size-label.js';

describe('a size on a page', () => {
	it('says what is known of it', () => {
		expect(sizeLabel(2048)).toBe('2.0 KB');
		expect(sizeLabel(2048, true)).toBe('en az 2.0 KB');
		expect(sizeLabel(null)).toBe('ölçülemedi');
		expect(sizeLabel(undefined, true)).toBe('ölçülemedi');
		expect(sizeLabel(0)).toBe('0 B');
	});
});
