import { readdirSync } from 'node:fs';
import { deleteSessionRow } from './auth';
import { expect, ownTest, test } from './fixtures';

// Nothing answers without a session, whatever is added to src/routes later: every page, its form
// actions and every API method are asked without a cookie and with a made-up one.

const PUBLIC = new Set(['/login', '/login/totp', '/setup', '/theme', '/api/health']);
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const routes = readdirSync('src/routes', { recursive: true, encoding: 'utf8' })
	.filter((f) => /\+(page\.svelte|page\.server\.ts|server\.ts)$/.test(f))
	.map((file) => {
		const parts = file.split('/').slice(0, -1);
		const path = parts.filter((p) => !p.startsWith('(')).map((p) => p.replace(/\[.*\]/, '1'));
		return { file, url: `/${path.join('/')}`, api: file.endsWith('+server.ts') };
	})
	.filter((r) => !PUBLIC.has(r.url) && r.url !== '/manifest.webmanifest');

test.describe('without a session', () => {
	test.use({ storageState: { cookies: [], origins: [] } });

	test('every page, action and API method is refused', async ({ request, baseURL }) => {
		expect(routes.length).toBeGreaterThan(50);
		const answered: string[] = [];
		for (const cookie of ['', `atc_session=${'A'.repeat(43)}`])
			for (const r of routes) {
				const urls = r.api ? [r.url] : [r.url, `/en${r.url}`, `${r.url}?/anything`];
				for (const url of urls)
					for (const method of r.api ? METHODS : url.includes('?/') ? ['POST'] : ['GET']) {
						const res = await request.fetch(url, {
							method,
							maxRedirects: 0,
							headers: { cookie, origin: baseURL! },
							...(method === 'GET' ? {} : { data: {} })
						});
						const to = res.headers().location ?? '';
						if (res.status() === 401 || (res.status() === 303 && /\/login/.test(to))) continue;
						// the language prefix of the home page loses its slash first
						if (res.status() === 308 && to.endsWith('/en')) continue;
						answered.push(`${method} ${url} → ${res.status()} ${to}`);
					}
			}
		expect(answered).toEqual([]);
	});

	test('a malformed address is no server error', async ({ request }) => {
		for (const path of ['//', '//sites', '//example.org/x']) {
			const res = await request.get(`http://127.0.0.1:${process.env.PW_PORT ?? 4173}${path}`, {
				maxRedirects: 0
			});
			expect(res.status(), path).toBeLessThan(500);
		}
	});
});

test('a request another site makes the browser send changes nothing', async ({ request }) => {
	const headers = { origin: 'https://elsewhere.example' };
	for (const [method, url] of [
		['POST', '/api/docker/volumes'],
		['POST', '/settings?/revokeOthers'],
		['DELETE', '/api/push'],
		['PUT', '/api/files/upload?path=/srv/x']
	]) {
		const res = await request.fetch(url, { method, headers, data: {} });
		expect(res.status(), url).toBe(403);
	}
});

// regression: a terminal stayed connected after the session was revoked
ownTest('a revoked session ends its open terminal', async ({ own }) => {
	const { page, session } = own;
	await page.goto('/terminal');
	await expect(page.getByTestId('terminal')).toContainText('fake$');
	deleteSessionRow(session.id);
	await expect(page).toHaveURL(/\/login\?next=%2Fterminal/, { timeout: 15_000 });
});
