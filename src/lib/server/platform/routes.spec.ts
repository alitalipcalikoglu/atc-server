import { describe, expect, it } from 'vitest';
import {
	isForeignWrite,
	isGuestOnlyPath,
	isPublicPath,
	safeNext
} from '#lib/server/platform/routes.js';

describe('route protection matrix', () => {
	it.each([
		'/login',
		'/login/',
		'/login/totp',
		'/setup',
		'/theme',
		'/api/health',
		'/_app/immutable/chunks/x.js',
		'/favicon.svg',
		'/en/login',
		'/en/login/totp',
		'/en/setup',
		'/en/api/health',
		'/hooks/deploy/abcdefghijklmnopqrstuvwx'
	])('%s is public', (path) => {
		expect(isPublicPath(path)).toBe(true);
	});

	it.each([
		'/',
		'/settings',
		'/en',
		'/en/settings',
		'/terminal',
		'/en/terminal',
		'/logout',
		'/login/other',
		'/loginx',
		'/setup/extra',
		'/api/other',
		'/_apps/x',
		'/api/health/x',
		'/hooksx/deploy/x',
		'/api/hooks/deploy/x'
	])('%s is protected', (path) => {
		expect(isPublicPath(path)).toBe(false);
	});

	it('guest-only pages are login, login/totp and setup in every locale', () => {
		for (const p of ['/login', '/en/login', '/login/totp', '/setup', '/en/setup/']) {
			expect(isGuestOnlyPath(p)).toBe(true);
		}
		for (const p of ['/', '/settings', '/terminal', '/api/health']) {
			expect(isGuestOnlyPath(p)).toBe(false);
		}
	});
});

describe('safeNext', () => {
	// regression: the theme switch took `/<tab>/evil.com`, which a browser reads as another site
	it('refuses a tab or a line end after the slash', () => {
		for (const bad of ['/\t/evil.com', '/\n/evil.com', '/\r/evil.com'])
			expect(safeNext(bad)).toBe('/');
	});
	it('keeps same-origin relative paths only', () => {
		expect(safeNext('/settings?tab=account')).toBe('/settings?tab=account');
		expect(safeNext('/en/settings')).toBe('/en/settings');
		for (const bad of [
			'//evil.com',
			'https://evil.com',
			'/\\evil.com',
			'javascript:void(0)',
			'',
			null,
			undefined,
			'/a\nb'
		]) {
			expect(safeNext(bad)).toBe('/');
		}
		expect(safeNext('//x', '/fallback')).toBe('/fallback');
	});
});

describe('isForeignWrite', () => {
	const ORIGIN = 'http://panel.example.com';
	const post = (headers: Record<string, string>, method = 'POST') =>
		new Request('http://panel.example.com/login', { method, headers });
	const form = { 'content-type': 'application/x-www-form-urlencoded' };

	it('takes signed webhook calls, which carry no session cookie, in any content type', () => {
		const hook = (type: string) =>
			new Request('http://panel.example.com/hooks/deploy/abcdefghijklmnop', {
				method: 'POST',
				headers: { 'content-type': type }
			});
		expect(isForeignWrite(hook('application/x-www-form-urlencoded'), ORIGIN)).toBe(false);
		expect(isForeignWrite(hook('application/json'), ORIGIN)).toBe(false);
		// a form post anywhere else from another site is still refused
		expect(isForeignWrite(post(form), ORIGIN)).toBe(true);
	});

	it('takes writes from the panel itself', () => {
		expect(
			isForeignWrite(post({ ...form, origin: ORIGIN, host: 'panel.example.com' }), ORIGIN)
		).toBe(false);
	});

	it('takes the panel opened as https while ORIGIN says http (a proxy in front, or by hand)', () => {
		expect(
			isForeignWrite(
				post({ ...form, origin: 'https://panel.example.com', host: 'panel.example.com' }),
				ORIGIN
			)
		).toBe(false);
	});

	it('refuses another site, another port and odd schemes', () => {
		for (const origin of [
			'https://evil.example',
			'http://panel.example.com.evil.example',
			'http://panel.example.com:8080',
			'null',
			'file://panel.example.com'
		])
			expect(
				isForeignWrite(post({ ...form, origin, host: 'panel.example.com' }), ORIGIN),
				origin
			).toBe(true);
		// no host to compare with: only the exact origin passes
		expect(isForeignWrite(post({ ...form, origin: 'https://panel.example.com' }), ORIGIN)).toBe(
			true
		);
	});

	it('refuses a form post without an origin, as SvelteKit did; reads never count', () => {
		expect(isForeignWrite(post(form), ORIGIN)).toBe(true);
		expect(isForeignWrite(post({ 'content-type': 'application/json' }), ORIGIN)).toBe(false);
		expect(isForeignWrite(post({ origin: 'https://evil.example' }, 'GET'), ORIGIN)).toBe(false);
	});
});
