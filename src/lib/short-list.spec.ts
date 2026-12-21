import { describe, expect, it } from 'vitest';
import { shortList } from './short-list.js';

describe('a short list of names', () => {
	// regression: the backup scope wrote every stack's name, hundreds of them, in one paragraph
	it('names the first ones and counts the rest', () => {
		expect(shortList(['a', 'b'])).toBe('a, b');
		const many = Array.from({ length: 150 }, (_, i) => `s${i}`);
		expect(shortList(many)).toBe('s0, s1, s2, s3, s4, s5, s6, s7, s8, s9 ve 140 tane daha');
	});
});
