import { describe, expect, it } from 'vitest';
import { manifest, offlinePage } from './pwa.js';
import { pullAction, pullDistance } from '#lib/pull.js';
import { isPublicPath } from '#lib/server/security/routes.js';
import { cspFor } from '#lib/server/security/csp.js';

describe('pwa', () => {
	it('builds a standalone manifest with maskable icon and public asset paths', () => {
		const m = manifest('My Panel');
		expect(m).toMatchObject({
			name: 'My Panel',
			short_name: 'My Panel',
			display: 'standalone',
			scope: '/',
			start_url: '/?launch=pwa'
		});
		expect((m.icons as { purpose?: string }[]).some((i) => i.purpose === 'maskable')).toBe(true);
		expect(manifest('A very long application name').short_name).toBe('A very long');
		expect(manifest('Sunucuyönetimpaneli').short_name).toBe('Sunucuyöneti');
		for (const p of ['/manifest.webmanifest', '/service-worker.js', '/icons/icon-192.png'])
			expect(isPublicPath(p), p).toBe(true);
		expect(cspFor()).toContain("manifest-src 'self'");
		expect(cspFor()).toContain("worker-src 'self'");
	});

	it('offers shortcuts to the main pages on the app icon', () => {
		const shortcuts = manifest('Panel').shortcuts as { name: string; url: string }[];
		expect(shortcuts.map((s) => s.url)).toEqual([
			'/server?launch=pwa',
			'/apps?launch=pwa',
			'/notifications?launch=pwa',
			'/?open=terminal&launch=pwa'
		]);
		expect(shortcuts.every((s) => s.name.length > 0)).toBe(true);
	});

	it('builds an offline screen without data, inline script or style, in every language', () => {
		const html = offlinePage('<My> Panel');
		expect(html).toContain('<title>&lt;My&gt; Panel</title>');
		expect(html).toContain('data-locale="tr"');
		expect(html).toContain('data-locale="en"');
		expect(html).toContain('Sunucuya ulaşılamıyor');
		expect(html).toContain('The server cannot be reached');
		expect(html).not.toMatch(/<script>|<style|style=/);
		expect(html).toContain('<script src="/offline/offline.js" defer>');
		for (const p of ['/offline', '/offline/offline.js', '/offline/offline.css'])
			expect(isPublicPath(p), p).toBe(true);
	});

	it('refreshes the data after a short pull and the page after a long one', () => {
		expect(pullAction(pullDistance(100))).toBeNull(); // 50 counted
		expect(pullAction(pullDistance(130))).toBe('refresh'); // 65
		expect(pullAction(pullDistance(260))).toBe('reload'); // 130
		expect(pullDistance(-40)).toBe(0);
		expect(pullDistance(1000)).toBe(160);
	});
});
