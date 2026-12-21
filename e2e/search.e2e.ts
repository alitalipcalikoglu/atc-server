import { noHorizontalOverflow, withDb } from './auth';
import { expect, hydrated, openNav, test } from './fixtures';

// The search window (Ctrl+K): pages and tabs come from the client, the records from /api/search.

test('finds a page tab and a site from the keyboard and goes there', async ({ page }, t) => {
	const id = `e2e-search-${t.project.name}`;
	const now = new Date().toISOString();
	withDb((d) =>
		d
			.prepare(
				`INSERT OR REPLACE INTO site (id, name, domains, kind, tls, created_at, updated_at)
				 VALUES (?, ?, ?, 'proxy', 'none', ?, ?)`
			)
			.run(
				id,
				`Aranan ${t.project.name}`,
				JSON.stringify([`aranan.${t.project.name}.e2e.test`]),
				now,
				now
			)
	);
	await page.goto('/server');
	await hydrated(page);
	if (t.project.name === 'phone') {
		// no keyboard shortcut on a phone: the button in the menu opens it
		const nav = await openNav(page);
		await nav.getByRole('button', { name: 'Ara…' }).click();
	} else await page.keyboard.press('Control+k');
	const dialog = page.getByTestId('search-dialog');
	await expect(dialog).toBeVisible();
	const field = dialog.getByRole('combobox');
	await expect(field).toBeFocused();
	// a tab is found by its own name and by its page's
	await field.fill('sertifika');
	const options = dialog.getByRole('option');
	await expect(options.first()).toContainText('Sertifikalar');
	await expect(options.first()).toContainText('Sayfa');
	await field.fill('zzzz-nothing-like-this');
	await expect(dialog.getByText('Eşleşen bir şey yok.')).toBeVisible();
	// records arrive from the server, by name or by domain
	await field.fill(`aranan.${t.project.name}.e2e.test`);
	const record = dialog.getByRole('option').filter({ hasText: `Aranan ${t.project.name}` });
	await expect(record).toContainText('Site');
	const { scroll, client } = await noHorizontalOverflow(page);
	expect(scroll).toBeLessThanOrEqual(client);
	await field.fill('sertifika');
	await field.press('Enter');
	await expect(page).toHaveURL(/\/sites\?tab=certificates$/);
	await expect(dialog).toBeHidden();
	withDb((d) => d.prepare('DELETE FROM site WHERE id = ?').run(id));
});

test('Ctrl+K leaves an open window alone', async ({ page }, t) => {
	test.skip(t.project.name === 'phone', 'a keyboard shortcut');
	await page.goto('/sites');
	await hydrated(page);
	await page.getByRole('button', { name: 'Yeni site…' }).click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await page.keyboard.press('Control+k');
	await expect(page.getByTestId('search-dialog')).toHaveCount(0);
});
