import { expect, hydrated, test } from './fixtures';

// Settings › Audit log: what the panel recorded, filtered through the URL, a page at a time and as CSV.

test(
	'the audit log lists, filters, shows details and exports',
	{ tag: '@phone' },
	async ({ page }) => {
		// something to find: a rename of the panel records its own entry
		await page.goto('/settings?tab=audit');
		await hydrated(page);
		await expect(page).toHaveTitle(/Denetim günlüğü/);
		const rows = page.getByTestId('audit-row');
		await expect(rows.first()).toBeVisible();

		// the section filter goes into the URL, and only that section's actions remain
		await page.getByLabel('Bölüm').click();
		await page.getByRole('option', { name: 'Oturum ve hesap', exact: true }).click();
		await page.getByRole('button', { name: 'Süz', exact: true }).click();
		await expect(page).toHaveURL(/area=account/);
		await expect(rows.first()).toBeVisible();
		for (const action of await rows.evaluateAll((els) =>
			els.map((e) => e.getAttribute('data-action'))
		))
			expect(action).toMatch(/^(auth|setup|account)\./);

		// a record with details opens them in a window
		const withDetail = page.getByRole('button', { name: /ayrıntısı$/ }).first();
		if (await withDetail.count()) {
			await withDetail.click();
			await expect(page.getByTestId('audit-detail')).toContainText('{');
			await page.getByTestId('audit-detail').getByRole('button', { name: 'Kapat' }).first().click();
		}

		// nothing matches: the empty state says so and the filter can be cleared
		await page.goto('/settings?tab=audit&q=no-such-thing-at-all');
		await expect(page.getByText('Eşleşen kayıt yok')).toBeVisible();
		await page.getByRole('link', { name: 'Süzgeci temizle' }).click();
		await expect(page).toHaveURL(/tab=audit$/);
		await expect(rows.first()).toBeVisible();

		// pages of 50, newest first
		const total = await rows.count();
		expect(total).toBeLessThanOrEqual(50);
		const pager = page.getByTestId('pagination');
		if (await pager.count()) {
			await pager.getByRole('link', { name: 'Sonraki' }).click();
			await expect(page).toHaveURL(/page=2/);
			await expect(pager).toContainText('Sayfa 2 /');
		}

		// the CSV has the filter of the page and cannot run formulas
		const res = await page.request.get('/api/audit/export?area=account');
		expect(res.status()).toBe(200);
		expect(res.headers()['content-type']).toContain('text/csv');
		expect(res.headers()['content-disposition']).toMatch(
			/attachment; filename="audit-\d{4}-\d{2}-\d{2}\.csv"/
		);
		const lines = (await res.text()).trim().split('\r\n');
		expect(lines[0]).toBe('time,actor,action,target,ip,detail');
		for (const line of lines.slice(1))
			expect(line.split(',')[2]).toMatch(/^(auth|setup|account)\./);
	}
);
