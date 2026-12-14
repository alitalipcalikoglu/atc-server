import { describe, expect, it } from 'vitest';
import { manifest } from './pwa.js';
import { isPublicPath } from './security/routes.js';
import { cspFor } from './security/csp.js';

describe('pwa', () => {
	it('builds a standalone manifest with maskable icon and public asset paths', () => {
		const m = manifest('My Panel');
		expect(m).toMatchObject({
			name: 'My Panel',
			short_name: 'My Panel',
			display: 'standalone',
			scope: '/',
			start_url: '/'
		});
		expect((m.icons as { purpose?: string }[]).some((i) => i.purpose === 'maskable')).toBe(true);
		expect(manifest('A very long application name').short_name).toBe('ATC');
		for (const p of ['/manifest.webmanifest', '/service-worker.js', '/icons/icon-192.png'])
			expect(isPublicPath(p), p).toBe(true);
		expect(cspFor('/')).toContain("manifest-src 'self'");
		expect(cspFor('/')).toContain("worker-src 'self'");
	});
});
