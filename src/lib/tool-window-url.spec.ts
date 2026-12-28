import { describe, expect, it } from 'vitest';
import { openHref, windowOf, withoutWindow } from './tool-window-url.js';

const at = (path: string) => new URL(path, 'https://panel.test');

describe('tool window addresses', () => {
	it('carries what the window may be told and nothing else', () => {
		const href = openHref('files', new URLSearchParams('path=/srv&sort=size&cwd=/etc&x=1'));
		expect(href).toBe('/?open=files&path=%2Fsrv&sort=size');
		expect(openHref('terminal', new URLSearchParams('launch=pwa&cwd=/srv'))).toBe(
			'/?open=terminal&cwd=%2Fsrv&launch=pwa'
		);
		const asked = windowOf(at(href));
		expect(asked?.tool).toBe('files');
		expect(asked?.params.toString()).toBe('path=%2Fsrv&sort=size');
	});

	it('leaves the rest of the address alone once the window is open', () => {
		expect(withoutWindow(at('/?open=files&path=%2Fsrv&launch=pwa')).search).toBe('?launch=pwa');
		expect(withoutWindow(at('/server?tab=tasks&path=1')).search).toBe('?tab=tasks&path=1');
		expect(windowOf(at('/?open=other'))).toBeNull();
		expect(windowOf(at('/?open=servers'))?.tool).toBe('servers');
	});
});
