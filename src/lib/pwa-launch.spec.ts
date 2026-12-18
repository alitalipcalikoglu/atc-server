import { describe, expect, it } from 'vitest';
import { isLaunch, launchUrl, withoutLaunch } from './pwa-launch.js';

describe('installed app launch mark', () => {
	it('marks the start address and takes the mark away again', () => {
		const start = new URL(launchUrl('/server'), 'https://panel.example');
		expect(start.pathname + start.search).toBe('/server?launch=pwa');
		expect(isLaunch(start)).toBe(true);
		const clean = withoutLaunch(new URL('https://panel.example/files?path=%2Fetc&launch=pwa#x'));
		expect(clean.href).toBe('https://panel.example/files?path=%2Fetc#x');
		expect(isLaunch(clean)).toBe(false);
		expect(isLaunch(new URL('https://panel.example/?launch=other'))).toBe(false);
	});
});
