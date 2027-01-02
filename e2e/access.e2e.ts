import { readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { deleteSessionRow } from './auth';
import { expect, ownTest, test } from './fixtures';

// Nothing answers without a session, whatever is added to src/routes later: every page, its form
// actions and every API method are asked without a cookie and with a made-up one.

// /invite: the page a person without an account opens; the secret of its link is the key
// /login/passkey: hands out a random challenge, the same for everybody who asks (no name, no key id)
// /offline: the fixed offline screen the service worker keeps (no data)
const PUBLIC = new Set([
	'/login',
	'/login/totp',
	'/login/passkey',
	'/setup',
	'/theme',
	'/api/health',
	'/offline',
	'/invite'
]);
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
// push-service webhooks: no session by design, the signature is the key. Unsigned they refuse
// with 401 (POST) or 405 (any other method); deploy-hooks.spec.ts covers the signature itself.
const SIGNED = new Set(['/hooks/deploy/1', '/hooks/guard/1']);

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
						if (SIGNED.has(r.url) && (res.status() === 401 || res.status() === 405)) continue;
						// the language prefix of the home page loses its slash first
						if (res.status() === 308 && to.endsWith('/en')) continue;
						answered.push(`${method} ${url} → ${res.status()} ${to}`);
					}
			}
		expect(answered).toEqual([]);
	});

	// regression: the terminal's upgrade listener parsed the address before it asked who is
	// there, and an address that is no path threw: one request ended the panel
	test('an upgrade request with a malformed address does not take the panel down', async ({
		request
	}) => {
		const port = Number(process.env.PW_PORT ?? 4173);
		for (const target of ['//', '/\\', 'http://', '//[']) {
			const answer = await new Promise<string>((resolve) => {
				let got = '';
				const c = connect(port, '127.0.0.1', () =>
					c.write(
						`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\n` +
							'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
							'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'
					)
				);
				c.on('data', (d) => (got += String(d)));
				c.on('error', () => undefined);
				c.on('close', () => resolve(got));
			});
			expect(answer, target).toBe('');
			const health = await request.get(`http://127.0.0.1:${port}/api/health`);
			expect(health.status(), target).toBe(200);
		}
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

// regression: with HTTPS off in the panel, the login page opened as https:// (the same host) could
// not sign in; SvelteKit refused the post and the page said the server was unreachable
test("a write from the panel's own host counts as its own, whatever the scheme", async ({
	playwright,
	baseURL
}) => {
	// signed out: a signed-in browser is sent away from the login page
	const request = await playwright.request.newContext({ baseURL, storageState: undefined });
	const own = new URL(baseURL!);
	const res = await request.fetch('/login', {
		method: 'POST',
		headers: {
			origin: `https://${own.host}`,
			accept: 'application/json',
			'x-sveltekit-action': 'true'
		},
		form: { username: 'nobody-here', password: 'wrong-password-1' }
	});
	expect(res.status()).toBe(200);
	// the login itself answered (wrong password), nothing refused it
	expect(await res.text()).toContain('Kullanıcı adı veya parola hatalı');
	// another site's address is still refused, as a form post without any origin
	const refused: Record<string, string>[] = [{ origin: 'https://elsewhere.example' }, {}];
	for (const headers of refused) {
		const other = await request.fetch('/login', {
			method: 'POST',
			headers,
			form: { username: 'x' }
		});
		expect(other.status()).toBe(403);
	}
	await request.dispose();
});

// regression: a terminal stayed connected after the session was revoked
ownTest('a revoked session ends its open terminal', async ({ own }) => {
	const { page, session } = own;
	await page.goto('/terminal');
	await expect(page.getByTestId('terminal')).toContainText('fake$');
	deleteSessionRow(session.id);
	await expect(page).toHaveURL(/\/login\?next=%2F(terminal)?$/, { timeout: 15_000 });
});
