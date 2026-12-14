import { expect, openNav, ownTest } from './fixtures';
import { grantSudoRow, withTotp } from './auth';

// The web server's AGENT_SOCKET is served by e2e/fake-agent.ts (started in global-setup): a shell
// that prints "fake$ " prompts and echoes `echo` lines, so the WebSocket bridge runs for real.

ownTest('the terminal needs sudo mode first', async ({ own }) => {
	await own.page.goto('/terminal');
	await expect(own.page).toHaveURL(/\/sudo\?next=%2Fterminal$/);
});

ownTest('opens a root shell, echoes input and closes after a confirm', async ({ own }) => {
	const { page, session } = own;
	grantSudoRow(session.id);
	await page.goto('/terminal');
	await expect(page.locator('h1')).toHaveText('Terminal');
	await expect(page).toHaveTitle('Terminal · ATC Server');
	await expect(page.getByText('Bağlı', { exact: true })).toBeVisible();
	const term = page.getByTestId('terminal');
	await expect(term).toContainText('fake$');
	await term.click();
	await page.keyboard.type('echo merhaba-dünya');
	await page.keyboard.press('Enter');
	// The echoed line appears once as typed input and once as command output.
	await expect(term.locator('.xterm-rows')).toContainText(/merhaba-dünya[\s\S]*merhaba-dünya/);
	const overflow = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth
	}));
	expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);

	await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
	await expect(page.getByRole('alertdialog')).toContainText('Kabuk ve içinde çalışan komutlar');
	await page.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(page.getByText('Kapandı', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Yeni oturum' })).toBeVisible();
});

ownTest('a shell left behind is listed and resumed with its scrollback', async ({ own }) => {
	const { page, session } = own;
	grantSudoRow(session.id);
	await page.goto('/terminal');
	const term = page.getByTestId('terminal');
	await expect(term).toContainText('fake$');
	await expect(page.getByText('Bağlı', { exact: true })).toBeVisible();
	await term.click();
	await page.keyboard.type('echo kaldigim-yer');
	await page.keyboard.press('Enter');
	await expect(term.locator('.xterm-rows')).toContainText(/kaldigim-yer[\s\S]*kaldigim-yer/);
	// The fake shell prints its own id in its banner; other tests leave shells behind too.
	const banner = await term.locator('.xterm-rows').textContent();
	const id = /fake shell (fake-\d+)/.exec(banner ?? '')?.[1];
	expect(id).toBeTruthy();

	await page.goto('/');
	await page.goto('/terminal');
	await expect(page.getByRole('heading', { name: 'Açık oturumlar', level: 2 })).toBeVisible();
	const row = page.locator(`tr[data-session-id="${id}"]`);
	await expect(row).toHaveCount(1);
	// The fresh shell opened by the visit is separate; resuming swaps it for the old one.
	await row.getByRole('button', { name: 'Devam et' }).click();
	await expect(page.getByText('Bağlı', { exact: true })).toBeVisible();
	await expect(term.locator('.xterm-rows')).toContainText('kaldigim-yer', { timeout: 15_000 });
	await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
	await page.getByRole('button', { name: 'Kapat', exact: true }).click();
	await expect(page.getByText('Kapandı', { exact: true })).toBeVisible();
});

// Regression: the terminal needs its own Content-Security-Policy (xterm sets style attributes).
// Reaching it through a client-side navigation kept the previous document's stricter policy and
// the console filled with CSP violations, so entering and leaving the page loads a fresh document.
ownTest(
	'reaching the terminal from the sidebar loads a fresh document with its own CSP',
	async ({ own }) => {
		const { page, session } = own;
		grantSudoRow(session.id);
		await page.goto('/server');
		const nav = await openNav(page);
		await nav.getByRole('link', { name: 'Terminal' }).click();
		await expect(page).toHaveURL(/\/terminal$/);
		await expect(page.getByTestId('terminal')).toContainText('fake$');
		await expect(page.getByText('Bağlı', { exact: true })).toBeVisible();
		// Leaving goes back to the strict policy, again through a full load.
		const nav2 = await openNav(page);
		await nav2.getByRole('link', { name: 'Sunucu' }).click();
		await expect(page).toHaveURL(/\/server$/);
		const csp = await page.evaluate(() =>
			fetch(location.href).then((r) => r.headers.get('content-security-policy'))
		);
		expect(csp).not.toContain("style-src-attr 'unsafe-inline'");
		await page.goto('/terminal');
		await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
		await page.getByRole('button', { name: 'Kapat', exact: true }).click();
	}
);

ownTest('the sudo prompt returns to the terminal with a full page load', async ({ own }) => {
	ownTest.setTimeout(150_000);
	const { page } = own;
	await page.goto('/terminal');
	await expect(page).toHaveURL(/\/sudo\?next=%2Fterminal$/);
	await withTotp(async (code) => {
		await page.getByLabel('Doğrulama kodu').fill(code);
		await page.getByRole('button', { name: 'Doğrula ve devam et' }).click();
		await expect(page).toHaveURL(/\/terminal$/);
	});
	await expect(page.getByTestId('terminal')).toContainText('fake$');
	await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
	await page.getByRole('button', { name: 'Kapat', exact: true }).click();
});
