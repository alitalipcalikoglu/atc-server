import { request, type TestInfo } from '@playwright/test';
import { noHorizontalOverflow, withDb } from './auth';
import { expect, ownTest } from './fixtures';

// Settings › API and the REST API itself, on the fake host (ATC_E2E_FAKE_STATS=1). Keys are shared
// state, so the flow runs on the desktop project only; the phone project checks the layout.
const isPhone = (t: TestInfo) => t.project.name === 'phone';
const NAME = 'E2E betik';

ownTest(
	'an API key is shown once, works only within its scopes and stops at revoke',
	{ tag: '@phone' },
	async ({ own }, t) => {
		const { page } = own;
		await page.goto('/settings?tab=api');
		await expect(page.locator('h1')).toHaveCount(1);
		await expect(page.getByTestId('api-endpoints')).toContainText('POST /apps/{id}/deploy');
		await expect(page.getByTestId('api-endpoints')).toContainText('Uygulamayı durdur');
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
		if (isPhone(t)) return;
		withDb((db) => db.prepare(`delete from api_key where name = ?`).run(NAME));
		const origin = new URL(page.url()).origin;

		await page.getByTestId('api-key-add').click();
		const dialog = page.getByRole('dialog');
		// regression: the scope fields had no space between their rows
		const scopes = dialog.getByTestId('api-scopes').locator(':scope > *');
		const [upper, lower] = [await scopes.nth(0).boundingBox(), await scopes.nth(2).boundingBox()];
		expect(lower!.y - (upper!.y + upper!.height)).toBeGreaterThanOrEqual(12);
		await dialog.getByLabel('Ad', { exact: true }).fill(NAME);
		await dialog.getByLabel('İzinli adresler').fill('nonsense');
		await dialog.getByRole('button', { name: 'Anahtarı oluştur' }).click();
		await expect(
			dialog.getByText('Geçerli bir IP adresi ya da aralığı değil: nonsense').first()
		).toBeVisible();
		await dialog.getByLabel('İzinli adresler').fill('');
		await dialog.getByLabel('Docker', { exact: true }).click();
		await page.getByRole('option', { name: 'Yazma', exact: true }).click();
		await dialog.getByRole('button', { name: 'Anahtarı oluştur' }).click();

		const shown = page.getByTestId('api-token');
		await expect(shown).toContainText('Bu anahtar bir daha gösterilmez');
		const token = ((await shown.locator('code').first().textContent()) ?? '').trim();
		expect(token).toMatch(/^atc_[A-Za-z0-9_-]{43}$/);
		await page.getByRole('button', { name: 'Anahtarı aldım, kapat' }).click();
		const row = page.locator(`[data-testid="api-key-row"][data-name="${NAME}"]`);
		await expect(row).toContainText('Hiç kullanılmadı');
		await expect(row).toContainText('Docker: Yazma');
		expect(JSON.stringify(withDb((db) => db.prepare(`select * from api_key`).all()))).not.toContain(
			token
		);

		// the browser session is not a key
		expect((await page.context().request.get(`${origin}/api/v1/server`)).status()).toBe(401);

		const api = await request.newContext({
			baseURL: `${origin}/api/v1/`,
			extraHTTPHeaders: { authorization: `Bearer ${token}` }
		});
		const server = await api.get('server');
		expect(server.status()).toBe(200);
		expect(await server.json()).toMatchObject({ version: expect.any(String) });
		const apps = await api.get('apps');
		expect(apps.status()).toBe(403);
		expect(await apps.json()).toEqual({ error: 'scope', needed: 'apps:read' });
		const containers = await api.get('containers');
		expect(((await containers.json()) as { name: string }[]).map((c) => c.name)).toContain(
			'legacy-web'
		);
		// lists come a page at a time; the total and the next page are in headers
		const total = Number(containers.headers()['x-total-count']);
		expect(total).toBeGreaterThanOrEqual(3);
		const one = await api.get('containers?limit=1&offset=1');
		expect((await one.json()) as unknown[]).toHaveLength(1);
		expect(one.headers()['link']).toContain('offset=2');
		expect((await api.get('containers?limit=0')).status()).toBe(400);
		// a body over the limit is refused
		const big = await api.post('containers/e2e-web/restart', { data: 'x'.repeat(70 * 1024) });
		expect(big.status()).toBe(413);
		const restart = await api.post('containers/e2e-web/restart');
		expect(restart.status()).toBe(200);
		expect(await restart.json()).toMatchObject({ ok: true, name: 'e2e-web' });
		const missing = await api.post('containers/no-such/restart');
		expect(missing.status()).toBe(400);
		expect((await api.get('nowhere')).status()).toBe(404);
		expect((await api.delete('containers')).status()).toBe(405);
		const audit = withDb(
			(db) =>
				db
					.prepare(
						`select actor from audit_log where action = 'docker.container.restart' order by id desc limit 1`
					)
					.get() as { actor: string }
		);
		expect(audit.actor).toBe(`API: ${NAME}`);

		const doc = await request.newContext();
		const spec = await doc.get(`${origin}/api/v1/openapi.json`);
		expect(spec.status()).toBe(200);
		expect(
			((await spec.json()) as { paths: Record<string, unknown> }).paths['/apps/{id}/deploy']
		).toBeTruthy();

		await page.reload();
		await expect(row).toContainText('Son kullanım');
		await row.getByRole('button', { name: `${NAME} için işlemler` }).click();
		await page.getByRole('menuitem', { name: 'İptal et…' }).click();
		const revoke = page.getByRole('alertdialog');
		await expect(revoke).toContainText('hemen 401 almaya başlar');
		await revoke.getByRole('button', { name: 'İptal et', exact: true }).click();
		await expect(page.getByText(`${NAME} anahtarı iptal edildi`)).toBeVisible();
		expect((await api.get('server')).status()).toBe(401);
		await api.dispose();
		await doc.dispose();
	}
);
