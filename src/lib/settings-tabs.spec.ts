import { describe, expect, it } from 'vitest';
import { settingsTab } from './settings-tabs.js';

describe('settingsTab', () => {
	it('is the tab the address names, else the first one', () => {
		expect(settingsTab('audit')).toBe('audit');
		expect(settingsTab('gone')).toBe('general');
		expect(settingsTab('toString')).toBe('general');
		expect(settingsTab(null)).toBe('general');
	});
});
