import { expect, it } from 'vitest';
import { clearedText } from './log-clear.js';

// audit 2026-12-23: the logs of an app with an unsafe log folder are not cleared, and "cleared" was
// all the answer said
it('names the apps whose logs were left alone when logs are cleared', () => {
	const plain = clearedText({ freedBytes: 2048 });
	expect(plain).toContain('2');
	expect(clearedText({ freedBytes: 2048, skipped: [] })).toBe(plain);
	const left = clearedText({ freedBytes: 2048, skipped: ['shop', 'blog'] });
	expect(left).toContain('shop, blog');
	expect(left).not.toBe(plain);
});
