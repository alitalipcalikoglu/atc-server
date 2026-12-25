import { expect, openNav, test } from './fixtures';

// Headless Chromium hides scrollbars by default (no width, so no compensation). This file runs
// with real scrollbars, where the dialog scroll lock would otherwise pad the body sideways.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test(
	'opening a dialog does not shift the page sideways',
	{ tag: '@phone' },
	async ({ page, browserName }) => {
		// the launch option above is Chromium's; WebKit on Linux always draws scrollbars that take room
		test.skip(browserName === 'webkit', 'a Chromium launch option');
		await page.goto('/settings?tab=account');
		const widthOf = () =>
			page
				.locator('main')
				.first()
				.evaluate((el) => el.getBoundingClientRect().width);
		const before = await widthOf();
		const nav = await openNav(page);
		await nav.getByRole('button', { name: 'Çıkış yap…' }).click();
		await expect(page.getByRole('alertdialog')).toBeVisible();
		expect(await widthOf()).toBe(before);
		expect(await page.evaluate(() => getComputedStyle(document.body).paddingRight)).toBe('0px');
		await page.getByRole('alertdialog').getByRole('button', { name: 'Vazgeç' }).click();
		await expect(page.getByRole('alertdialog')).toHaveCount(0);
		expect(await widthOf()).toBe(before);
	}
);
