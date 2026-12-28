import { noHorizontalOverflow } from './auth';
import { expect, openNav, test } from './fixtures';

test(
	'the menu: name, tools, pages, then account and version',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.goto('/docker');
		const nav = await openNav(page);
		const y = async (locator: import('@playwright/test').Locator) =>
			(await locator.boundingBox())!.y;
		const x = async (locator: import('@playwright/test').Locator) =>
			(await locator.boundingBox())!.x;
		const terminal = nav.getByRole('button', { name: 'Terminal', exact: true });
		const files = nav.getByRole('button', { name: 'Dosyalar', exact: true });
		const user = nav.getByTestId('current-user');
		const version = nav.getByTestId('menu-version');
		const language = nav.getByRole('link', { name: 'tr', exact: true });
		const logout = nav.getByRole('button', { name: 'Çıkış yap…' });
		const rows = [
			await y(nav.getByTestId('brand')),
			await y(terminal),
			await y(nav.getByRole('link', { name: 'Panel', exact: true })),
			await y(user),
			await y(logout)
		];
		expect(rows).toEqual([...rows].sort((a, b) => a - b));
		expect(await y(files)).toBe(await y(terminal));
		// the other servers are a tool as well: after the files, over any page
		const servers = nav.getByRole('button', { name: 'Öteki sunucular', exact: true });
		expect(await y(servers)).toBe(await y(files));
		expect(await x(servers)).toBeGreaterThan(await x(files));
		await expect(version).toHaveText(/^v\d+\.\d+\.\d+/);
		expect(Math.abs((await y(version)) - (await y(user)))).toBeLessThan(8);
		// language and theme at the left, signing out at the right end
		expect(await x(language)).toBeLessThan(await x(logout));
		const [box, out] = [await nav.boundingBox(), await logout.boundingBox()];
		expect(box!.x + box!.width - (out!.x + out!.width)).toBeLessThan(24);
		// signing out is an everyday action: in the text colour, not red
		const colours = await logout.evaluate((el) => ({
			icon: getComputedStyle(el).color,
			text: getComputedStyle(el.closest('[data-sidebar="sidebar"]') ?? document.body).color
		}));
		expect(colours.icon).toBe(colours.text);
		for (const gone of ['Terminal', 'Dosyalar', 'Servisler', 'Öteki sunucular'])
			await expect(nav.getByRole('link', { name: gone, exact: true })).toHaveCount(0);
	}
);

test(
	'files and terminal open over the page and leave it as it was',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.goto('/docker?tab=images');
		await (await openNav(page)).getByRole('button', { name: 'Dosyalar', exact: true }).click();
		const files = page.getByTestId('files-window');
		await expect(files.getByTestId('file-row').first()).toBeVisible();
		const o = await noHorizontalOverflow(page);
		expect(o.scroll).toBeLessThanOrEqual(o.client);
		await page.keyboard.press('Escape');
		await expect(files).toBeHidden();
		await expect(page).toHaveURL(/\/docker\?tab=images$/);
		// the old addresses lead home with the window open, once
		await page.goto('/files?path=%2Fsrv');
		await expect(files).toBeVisible();
		await expect(page).toHaveURL(/\/$/);
		await page.reload();
		await expect(page.getByRole('heading', { name: 'Panel', exact: true })).toBeVisible();
		await expect(files).toHaveCount(0);
	}
);
