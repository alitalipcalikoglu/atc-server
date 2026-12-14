import { describe, expect, it } from 'vitest';
import { isGuestOnlyPath, isPublicPath, safeNext } from './routes.js';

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
		'/en/api/health'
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
		'/api/health/x'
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
