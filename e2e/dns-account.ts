// Connecting and taking out a DNS account (Settings › DNS) as its owner does.
import type { Page } from '@playwright/test';
import { withDb } from './auth';
import { expect } from './fixtures';

export const dnsRow = (page: Page, name: string) =>
	page.locator(`[data-testid=dns-account][data-name="${name}"]`);

export async function connectDns(
	page: Page,
	token: string,
	o: { name?: string; provider?: string } = {}
): Promise<void> {
	const { name = '', provider = 'Cloudflare' } = o;
	await page.goto('/settings?tab=dns');
	await page.getByRole('button', { name: 'Hesap ekle…' }).first().click();
	const dialog = page.getByRole('dialog');
	if (provider !== 'Cloudflare') {
		await dialog.getByRole('combobox', { name: 'Sağlayıcı' }).click();
		await page.getByRole('option', { name: provider }).click();
	}
	if (name) await dialog.getByLabel('Ad', { exact: true }).fill(name);
	await dialog.getByLabel(`${provider} API token`).fill(token);
	await dialog.getByRole('button', { name: 'Hesabı bağla' }).click();
	await expect(dialog).toBeHidden();
	await expect(dnsRow(page, name || provider)).toBeVisible();
}

/** What the next test starts with: no account. */
export const forgetDns = (): void => {
	withDb((db) => db.prepare('delete from dns_account').run());
};
