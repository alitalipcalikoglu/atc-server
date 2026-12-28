// A read-only account reaches what the list of src/lib/access.ts names and nothing else, and no page
// or endpoint can be added without a line in that list.
import { describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { ACCESS, openPages, OWN_ACCOUNT_ACTIONS } from '#lib/access.js';
import { tabsOf } from '#lib/page-rule.js';
import { actionOf, allowed } from './access.js';

const files = Object.keys(
	import.meta.glob(['/src/routes/**/+server.ts', '/src/routes/**/+page*.{ts,svelte}'])
).filter((f) => !f.includes('.spec.'));
const routes = [
	...new Set(files.map((f) => f.replace(/^\/src\/routes/, '').replace(/\/\+[^/]+$/, '') || '/'))
];

type Asked = { method?: string; accept?: string; role?: 'admin' | 'viewer' };
function ask(route: string | null, query = '', { method = 'GET', accept, role }: Asked = {}) {
	const url = new URL(`http://panel.test/x${query}`);
	const request = new Request(url, { method, headers: accept ? { accept } : {} });
	const event = { url, request, route: { id: route } } as Pick<
		RequestEvent,
		'url' | 'request' | 'route'
	>;
	return allowed({ role: role ?? 'viewer' }, event);
}
const JSON_ONLY = 'application/json';

describe('the list', () => {
	it('names every page and endpoint of the panel, and nothing that is gone', () => {
		expect(routes.length).toBeGreaterThan(60);
		expect(Object.keys(ACCESS).toSorted()).toEqual(routes.toSorted());
	});

	it('closes a route nobody wrote down', () => {
		expect(ask('/api/something/new')).toEqual({ ok: false });
		expect(ask('constructor')).toEqual({ ok: false });
	});

	it('lets a read-only account change nothing but its own account', () => {
		for (const route of routes.filter((r) => ACCESS[r] !== 'open')) {
			for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
				const said = ask(route, '?/anything', { method, accept: JSON_ONLY });
				if (route === '/api/refresh' && method === 'POST') expect(said.ok).toBe(true);
				else expect(said, `${method} ${route}`).toEqual({ ok: false });
			}
		}
	});
});

describe('a read-only account', () => {
	it('opens the tabs it may, and is led to one of them when the address names none', () => {
		expect(ask('/(app)/server', '?tab=disks')).toEqual({ ok: true });
		expect(ask('/(app)/server', '?tab=journal')).toEqual({ ok: false });
		// a name no tab has shows the page's first one, which may be closed
		expect(ask('/(app)/notifications', '?tab=nonsense')).toEqual({ ok: false });
		expect(ask('/(app)/notifications', '?severity=error')).toEqual({
			ok: false,
			to: '/x?severity=error&tab=events'
		});
	});

	it('opens no files through a tab it may see', () => {
		expect(ask('/(app)/apps/[id]', '?tab=releases')).toEqual({ ok: true });
		expect(ask('/(app)/apps/[id]', '?tab=releases&release=20260101-000000')).toEqual({ ok: false });
	});

	it('changes its own password and signs its other browsers out', () => {
		for (const action of OWN_ACCOUNT_ACTIONS)
			expect(
				ask('/(app)/settings', `?tab=account&/${action}`, { method: 'POST', accept: JSON_ONLY })
			).toEqual({ ok: true });
		expect(
			ask('/(app)/settings', '?tab=account&/sessionDays', { method: 'POST', accept: JSON_ONLY })
		).toEqual({ ok: false });
	});

	it('gets no closed tab drawn as the answer of an action it may post', () => {
		// SvelteKit draws the page after an action unless only JSON is asked for
		const post = (query: string, accept: string) =>
			ask('/(app)/settings', query, { method: 'POST', accept });
		expect(post('?tab=audit&/changePassword', 'text/html')).toEqual({ ok: false });
		expect(post('?tab=audit&/changePassword', 'application/json, text/html')).toEqual({
			ok: false
		});
		expect(post('?/changePassword', 'text/html')).toEqual({ ok: false });
		expect(post('?tab=account&/changePassword', 'text/html')).toEqual({ ok: true });
	});

	it('is judged by the action SvelteKit runs: the first one named', () => {
		expect(actionOf(new URLSearchParams('tab=x&/sessionDays&/changePassword'))).toBe('sessionDays');
		expect(actionOf(new URLSearchParams('tab=x'))).toBe('default');
	});

	it('gets "not found" where nothing is', () => expect(ask(null)).toEqual({ ok: true }));
});

describe('an administrator', () => {
	it('is asked nothing', () =>
		expect(ask('/(app)/mail', '?/x', { method: 'POST', role: 'admin' })).toEqual({ ok: true }));
});

it('the browser gets the pages of the panel that are open, and nothing else of the list', () => {
	const pages = openPages();
	expect(tabsOf(pages['/(app)/server'], ['overview', 'vpn'])).toEqual(['overview']);
	expect(tabsOf(pages['/(app)/mail'], ['accounts'])).toEqual([]);
	expect(Object.keys(pages).every((route) => route.startsWith('/(app)'))).toBe(true);
	expect(JSON.stringify(pages)).not.toContain('changePassword');
});
