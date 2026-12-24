import type { Cookies } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mode = vi.hoisted(() => ({ secure: true }));
vi.mock('../config.js', async (original) => {
	const real = await original<typeof import('../config.js')>();
	return {
		...real,
		config: {
			...real.config,
			get SESSION_SECURE() {
				return mode.secure;
			}
		}
	};
});

const { clearSessionCookie, readSessionCookie, setSessionCookie } = await import('./cookies.js');

type Written = { name: string; value: string | null; secure: boolean; path: string };
/** The cookies of one request: what came, and what the answer sets or removes. */
function jar(sent: Record<string, string>) {
	const written: Written[] = [];
	const cookies = {
		get: (name: string) => sent[name],
		set: (name: string, value: string, o: { secure: boolean; path: string }) =>
			void written.push({ name, value, secure: o.secure, path: o.path }),
		delete: (name: string, o: { secure: boolean; path: string }) =>
			void written.push({ name, value: null, secure: o.secure, path: o.path })
	} as unknown as Cookies;
	return { cookies, written };
}
const later = new Date(Date.now() + 86_400_000);

describe('the session cookie', () => {
	beforeEach(() => {
		mode.secure = true;
	});

	// audit 2026-12-23: over HTTPS the cookie carries the `__Host-` name, which a browser takes only
	// from the HTTPS address itself: no plain-http page of the host can put one in its place
	it('carries the __Host- name over HTTPS, written for the whole host and for TLS alone', () => {
		const { cookies, written } = jar({});
		setSessionCookie(cookies, 'tok', later);
		expect(written).toEqual([
			{ name: '__Host-atc_session', value: 'tok', secure: true, path: '/' }
		]);
		expect(readSessionCookie(jar({ '__Host-atc_session': 'tok' }).cookies)).toEqual({
			token: 'tok',
			old: false
		});
	});

	it('still reads one under the old name, says so, and moves it', () => {
		const { cookies, written } = jar({ atc_session: 'before' });
		expect(readSessionCookie(cookies)).toEqual({ token: 'before', old: true });
		setSessionCookie(cookies, 'before', later);
		expect(written.map((w) => [w.name, w.value])).toEqual([
			['__Host-atc_session', 'before'],
			['atc_session', null]
		]);
		// with both, the new name counts: the old one is whoever's
		expect(
			readSessionCookie(jar({ '__Host-atc_session': 'tok', atc_session: 'planted' }).cookies)
		).toEqual({ token: 'tok', old: false });
	});

	it('removes both names at the sign-out', () => {
		const { cookies, written } = jar({ '__Host-atc_session': 'tok', atc_session: 'before' });
		clearSessionCookie(cookies);
		expect(written.map((w) => [w.name, w.value, w.secure])).toEqual([
			['__Host-atc_session', null, true],
			['atc_session', null, true]
		]);
	});

	it('keeps the plain name on a panel over plain http, where the prefix cannot be used', () => {
		mode.secure = false;
		const { cookies, written } = jar({ atc_session: 'tok', '__Host-atc_session': 'ignored' });
		expect(readSessionCookie(cookies)).toEqual({ token: 'tok', old: false });
		setSessionCookie(cookies, 'tok', later);
		clearSessionCookie(cookies);
		expect(written).toEqual([
			{ name: 'atc_session', value: 'tok', secure: false, path: '/' },
			{ name: 'atc_session', value: null, secure: false, path: '/' }
		]);
	});
});
