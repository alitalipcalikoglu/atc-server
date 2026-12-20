import { describe, expect, it } from 'vitest';
import { isFileLink } from './download-links.js';

const at = (href: string, target = '') => isFileLink({ href, target }, 'https://panel.test');

describe('links to files', () => {
	it('knows files of the panel in both languages, and leaves pages and other sites alone', () => {
		expect(at('https://panel.test/api/audit/export?area=account')).toBe(true);
		expect(at('https://panel.test/en/api/files/download?path=%2Fa')).toBe(true);
		expect(at('https://panel.test/settings?tab=api')).toBe(false);
		expect(at('https://panel.test/files?path=/api/x')).toBe(false);
		expect(at('https://other.test/api/x')).toBe(false);
	});
	it('leaves a link that opens in a new tab as it is', () => {
		expect(at('https://panel.test/api/files/download?path=%2Fa&inline=1', '_blank')).toBe(false);
	});
});
