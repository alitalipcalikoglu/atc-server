import { auditActions, ownAccount } from './auth';
import { expect, openNav, ownTest, whenStill } from './fixtures';

// The web server's AGENT_SOCKET is served by e2e/fake-agent.ts (started in global-setup): a shell
// that prints "fake$ " prompts and echoes `echo` lines, so the WebSocket bridge runs for real.

ownTest('the terminal open right after sign-in without a second code', async ({ own }) => {
	await own.page.goto('/terminal');
	await expect(own.page).not.toHaveURL(/\/(sudo|login)/);
});

ownTest('opens a root shell, echoes input and closes after a confirm', async ({ own }) => {
	const { page } = own;
	await page.goto('/terminal');
	const window = page.getByTestId('terminal-dialog');
	await expect(window.getByRole('heading', { name: /^Terminal/ })).toBeVisible();
	// regression: the page resumes the newest waiting shell, which the other project's
	// "Tümünü kapat" may be closing at that moment; a shell of its own is attached and never closed
	await page.getByRole('button', { name: 'Yeni oturum' }).click();
	await expect(
		page.getByTestId('terminal-dialog').getByText('Bağlı', { exact: true })
	).toBeVisible();
	const term = page.getByTestId('terminal');
	await expect(term).toContainText('fake$');
	expect(auditActions()).toContain('terminal.open');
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

ownTest(
	'opening the window resumes the newest shell; a new one is opened on request and listed shells close in place',
	async ({ own }) => {
		const { page } = own;
		await page.goto('/terminal');
		const term = page.getByTestId('terminal');
		await expect(term).toContainText('fake$');
		await expect(
			page.getByTestId('terminal-dialog').getByText('Bağlı', { exact: true })
		).toBeVisible();
		await term.click();
		await page.keyboard.type('echo kaldigim-yer');
		await page.keyboard.press('Enter');
		await expect(term.locator('.xterm-rows')).toContainText(/kaldigim-yer[\s\S]*kaldigim-yer/);
		// The fake shell prints its own id in its banner; other tests leave shells behind too.
		const banner = await term.locator('.xterm-rows').textContent();
		const id = /fake shell (fake-\d+)/.exec(banner ?? '')?.[1];
		expect(id).toBeTruthy();

		// Coming back attaches to that shell again, scrollback included, instead of opening a new one.
		await page.goto('/');
		await page.goto('/terminal');
		await expect(
			page.getByTestId('terminal-dialog').getByText('Bağlı', { exact: true })
		).toBeVisible();
		await expect(term.locator('.xterm-rows')).toContainText('kaldigim-yer', { timeout: 15_000 });
		// the attached shell is listed too, marked as this tab's, without a resume button
		const mine = page.locator(`tr[data-session-id="${id}"]`);
		await expect(mine).toContainText('Bu sekmede');
		await expect(mine.getByRole('button', { name: 'Devam et' })).toHaveCount(0);

		// "Yeni oturum" opens a fresh shell; the previous one is listed and can be closed from the list.
		await page.getByRole('button', { name: 'Yeni oturum' }).click();
		await expect(term.locator('.xterm-rows')).not.toContainText('kaldigim-yer');
		await expect(term).toContainText('fake$');
		const row = page.locator(`tr[data-session-id="${id}"]`);
		await expect(row).toContainText('Beklemede', { timeout: 15_000 });
		await expect(row.getByRole('button', { name: 'Devam et' })).toBeVisible();
		await row.getByRole('button', { name: 'Kapat…' }).click();
		const dialog = page.getByRole('alertdialog');
		await expect(dialog).toContainText(`${id} oturumu kapatılsın mı?`);
		await expect(dialog).toContainText('Kabuk ve içinde çalışan komutlar');
		await dialog.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(page.getByText('Oturum kapatıldı.')).toBeVisible();
		await expect(row).toHaveCount(0);
		// The attached shell was not touched.
		await expect(
			page.getByTestId('terminal-dialog').getByText('Bağlı', { exact: true })
		).toBeVisible();

		// Every press of "Yeni oturum" leaves one more waiting shell; "Tümünü kapat…" closes the waiting
		// ones and keeps the attached ones (this tab's and other tabs', so parallel runs are not hit).
		const second = /fake shell (fake-\d+)/.exec(
			(await term.locator('.xterm-rows').textContent()) ?? ''
		)?.[1];
		expect(second).toBeTruthy();
		await page.getByRole('button', { name: 'Yeni oturum' }).click();
		await expect(term).toContainText('fake$');
		const left = page.locator(`tr[data-session-id="${second}"]`);
		await expect(left).toContainText('Beklemede', { timeout: 15_000 });
		await page.getByRole('button', { name: 'Tümünü kapat…' }).click();
		const all = page.getByRole('alertdialog');
		await expect(all).toContainText('bu sekmede veya başka yerde açık olanlar kalır');
		await all.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(page.getByText(/\d+ oturum kapatıldı\./)).toBeVisible();
		await expect(left).toHaveCount(0);
		await expect(page.locator('tr[data-session-id][data-current="true"]')).toHaveCount(1);
		await expect(
			page.getByTestId('terminal-dialog').getByText('Bağlı', { exact: true })
		).toBeVisible();

		await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(page.getByText('Kapandı', { exact: true })).toBeVisible();
	}
);

// xterm builds style sheets and style attributes; the strict policy of the panel must let its own through.
ownTest(
	'runs under the same strict CSP as every page, colours included',
	{ tag: '@phone' },
	async ({ own }) => {
		const { page } = own;
		const blocked: string[] = [];
		page.on('console', (msg) => {
			if (/Content Security Policy/i.test(msg.text())) blocked.push(msg.text());
		});
		await page.goto('/server');
		const nav = await openNav(page);
		await nav.getByRole('button', { name: 'Terminal', exact: true }).click();
		// a window over the open page; on phones the menu does not stay over it
		await expect(page).toHaveURL(/\/server$/);
		await expect(page.getByTestId('terminal-dialog')).toBeVisible();
		await expect(page.locator('[data-slot="sidebar"][data-mobile="true"]')).toHaveCount(0);
		// a shell of its own: a resumed waiting one may be closed by a parallel "Tümünü kapat"
		await page.getByRole('button', { name: 'Yeni oturum' }).click();
		const term = page.getByTestId('terminal');
		await expect(term).toContainText('fake$');
		await expect(
			page.getByTestId('terminal-dialog').getByText('Bağlı', { exact: true })
		).toBeVisible();
		const csp = await page.evaluate(() =>
			fetch(location.href).then((r) => r.headers.get('content-security-policy'))
		);
		expect(csp).not.toContain('unsafe-inline');
		// the theme's sheet is applied: light text on the dark pane
		await expect(term.locator('.xterm-rows')).toHaveCSS('color', 'rgb(230, 232, 238)');
		// and so are colours outside the palette, which xterm sets as style attributes
		await term.click();
		await page.keyboard.type('orange');
		await page.keyboard.press('Enter');
		await expect(term.locator('.xterm-rows span', { hasText: 'turuncu' })).toHaveCSS(
			'color',
			'rgb(255, 100, 0)'
		);
		expect(blocked).toEqual([]);
		await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
		await page.getByRole('button', { name: 'Kapat', exact: true }).click();
	}
);

ownTest('opens a new shell as the selected user and lists it', async ({ own }) => {
	const { page } = own;
	await page.goto('/terminal');
	const term = page.getByTestId('terminal');
	// no wait on the resumed shell: a parallel "Tümünü kapat" may close it; this test opens its own
	await page.getByRole('combobox', { name: 'Kullanıcı' }).click();
	await page.getByRole('option', { name: 'deploy' }).click();
	await page.getByRole('button', { name: 'Yeni oturum' }).click();
	await expect(term.locator('.xterm-rows')).toContainText('as deploy');
	await expect(page.locator('tr[data-session-id][data-current="true"]')).toContainText('deploy', {
		timeout: 15_000
	});

	// Coming back resumes that shell and the user select shows the account it runs as.
	await page.goto('/');
	await page.goto('/terminal');
	await expect(term.locator('.xterm-rows')).toContainText('as deploy', { timeout: 15_000 });
	await expect(page.getByRole('combobox', { name: 'Kullanıcı' })).toHaveText('deploy');
	await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
	await page.getByRole('button', { name: 'Kapat', exact: true }).click();
});

ownTest('a shell that exits leaves the session list', async ({ own }) => {
	const { page } = own;
	await page.goto('/terminal');
	// a shell of its own: a resumed waiting one may be closed by a parallel "Tümünü kapat"
	await page.getByRole('button', { name: 'Yeni oturum' }).click();
	await expect(
		page.getByTestId('terminal-dialog').getByText('Bağlı', { exact: true })
	).toBeVisible();
	const term = page.getByTestId('terminal');
	await expect(term).toContainText('fake$');
	const banner = (await term.locator('.xterm-rows').textContent()) ?? '';
	const id = /fake shell (fake-\d+)/.exec(banner)?.[1];
	expect(id).toBeTruthy();
	await expect(page.locator(`tr[data-session-id="${id}"]`)).toContainText('Bu sekmede', {
		timeout: 15_000
	});
	await term.click();
	await page.keyboard.type('exit');
	await page.keyboard.press('Enter');
	await expect(page.getByText(/Kabuk çıktı/)).toBeVisible();
	await expect(page.locator(`tr[data-session-id="${id}"]`)).toHaveCount(0);
});

ownTest('the file manager opens a shell in the directory it shows', async ({ own }, testInfo) => {
	const { page } = own;
	const dir = `/srv/e2e-${testInfo.project.name}`;
	await page.goto(`/files?path=${encodeURIComponent(dir)}`);
	await page.getByTestId('files-terminal').click();
	// in a window over the files, which Escape (vim, less…) does not close
	const dialog = page.getByTestId('terminal-dialog');
	await expect(dialog.getByRole('combobox', { name: 'Kullanıcı' })).toHaveText('root');
	const rows = dialog.locator('.xterm-rows');
	await expect(rows).toContainText(`at ${dir}`, { timeout: 15_000 });
	await page.keyboard.press('Escape');
	await page.keyboard.type('echo pencerede');
	await page.keyboard.press('Enter');
	await expect(rows).toContainText(/pencerede[\s\S]*pencerede/);
	await page.keyboard.type('exit');
	await page.keyboard.press('Enter');
	await expect(dialog.getByText(/Kabuk çıktı/)).toBeVisible();
	await dialog.getByRole('button', { name: 'Pencereyi kapat' }).click();
	await expect(dialog).toBeHidden();
	// and it opens again
	await page.getByTestId('files-terminal').click();
	await expect(rows).toContainText(`at ${dir}`, { timeout: 15_000 });
	await page.keyboard.type('exit');
	await page.keyboard.press('Enter');
});

// regression: the window put its opener into the newest waiting shell, whoever had opened it
ownTest("another administrator's shell is taken over only after a confirm", async ({ own }) => {
	const { page, session } = own;
	const rows = page.getByTestId('terminal').locator('.xterm-rows');
	await page.goto('/terminal');
	await page.getByTestId('terminal').click();
	await page.keyboard.type('echo baskasinin-isi');
	await page.keyboard.press('Enter');
	await expect(rows).toContainText(/baskasinin-isi[\s\S]*baskasinin-isi/);
	const id = /fake shell (fake-\d+)/.exec((await rows.textContent()) ?? '')?.[1];
	await page.goto('/');
	const other = ownAccount(session.id);
	try {
		await page.goto('/terminal');
		await expect(rows).toContainText('fake$');
		await expect(rows).not.toContainText('baskasinin-isi');
		const row = page.locator(`tr[data-session-id="${id}"]`);
		await row.getByRole('button', { name: 'Devral…' }).click();
		const dialog = page.getByRole('alertdialog');
		await expect(dialog).toContainText('hesabının oturumu devralınsın mı?');
		await dialog.getByRole('button', { name: 'Devral', exact: true }).click();
		await expect(rows).toContainText('baskasinin-isi', { timeout: 15_000 });
		expect(auditActions()).toContain('terminal.takeover');
		await page.getByRole('button', { name: 'Oturumu kapat…' }).click();
		await dialog.getByRole('button', { name: 'Kapat', exact: true }).click();
		await expect(page.getByText('Kapandı', { exact: true })).toBeVisible();
	} finally {
		other.remove();
	}
});

// regression: every shell opened made the window taller, until the list ran off the screen
ownTest('the window keeps its height as shells open; the list scrolls', async ({ own }) => {
	const { page } = own;
	await page.goto('/terminal');
	const window = page.getByTestId('terminal-dialog');
	const term = page.getByTestId('terminal');
	await expect(term).toContainText('fake$');
	const list = window.getByTestId('terminal-sessions');
	const height = async () => (await window.boundingBox())!.height;
	await whenStill(window);
	const before = await height();
	const listHeight = (await list.boundingBox())!.height;
	for (let i = 0; i < 6; i++) {
		await page.getByRole('button', { name: 'Yeni oturum' }).click();
		await expect(window.getByRole('heading').getByText('Bağlı', { exact: true })).toBeVisible();
	}
	await expect(list.locator('tr[data-session-id]')).not.toHaveCount(0);
	expect(await height()).toBe(before);
	expect((await list.boundingBox())!.height).toBeCloseTo(listHeight, 0);
	// more rows than fit: they scroll inside the list
	await expect.poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
	await window.getByRole('button', { name: 'Tümünü kapat…' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Kapat', exact: true }).click();
});
