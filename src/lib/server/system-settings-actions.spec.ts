import { describe, expect, it } from 'vitest';
import { dnsList } from './system-settings-actions.js';

describe('DNS servers typed by the user', () => {
	it('takes commas, spaces and lines, without doubles', () => {
		expect(dnsList(' 1.1.1.1, 8.8.8.8\n1.1.1.1 2606:4700::1111 ')).toEqual([
			'1.1.1.1',
			'8.8.8.8',
			'2606:4700::1111'
		]);
		expect(dnsList('  ')).toEqual([]);
	});
	it('refuses names, the local stub and too many', () => {
		for (const t of ['dns.google', '1.1.1', '127.0.0.53', '0.0.0.0', 'fe80::1%2'])
			expect(dnsList(t)).toBeNull();
		expect(dnsList('1.1.1.1 1.1.1.2 1.1.1.3 1.1.1.4 1.1.1.5')).toBeNull();
	});
});
