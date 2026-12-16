import { describe, expect, it } from 'vitest';
import { nameList, supportTone } from './patches.js';

describe('nameList', () => {
	it('names the first packages and counts the rest', () => {
		expect(nameList([])).toBe('');
		expect(nameList(['curl', 'sudo'])).toBe('curl, sudo');
		expect(nameList(['a', 'b', 'c', 'd'], 2)).toBe('a, b +2');
	});
});

describe('supportTone', () => {
	const now = Date.parse('2026-12-16T12:00:00Z');
	it('warns half a year ahead and turns red after the last day', () => {
		expect(supportTone('2029-05-31', now)).toBe('ok');
		expect(supportTone('2027-06-01', now)).toBe('warn');
		expect(supportTone('2026-12-16', now)).toBe('warn');
		expect(supportTone('2026-12-15', now)).toBe('err');
	});
});
