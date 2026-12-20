import { describe, expect, it } from 'vitest';
import { readReason, renderText, say, storeReason } from './text.js';

// regression: the reasons shown in the uptime list and on a channel were English in a Turkish panel
describe('reasons kept in a column', () => {
	it('gives a message back in the language asked for, and text as it was', () => {
		const stored = storeReason(say('no_answer_within', { seconds: 90 }));
		expect(readReason(stored)).toBe('90 saniye içinde yanıt gelmedi');
		expect(renderText(say('no_answer_within', { seconds: 90 }), 'en')).toBe(
			'no answer within 90 seconds'
		);
		expect(readReason(storeReason('HTTP 500'))).toBe('HTTP 500');
		expect(readReason(null)).toBeNull();
	});

	it('cuts long program text, never a message', () => {
		expect(storeReason('x'.repeat(900))).toHaveLength(500);
		const long = say('keyword_redirect', {
			status: 301,
			location: `https://a.test/${'x'.repeat(900)}`
		});
		expect(readReason(storeReason(long))).toContain('HTTP 301');
	});

	it('shows a reason it cannot read as it is', () => {
		expect(readReason('{"id":"of_a_newer_version","params":{}}')).toContain('of_a_newer_version');
		expect(readReason('{"id":broken')).toBe('{"id":broken');
	});
});
