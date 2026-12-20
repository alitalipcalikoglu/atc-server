import { expect, openNav, test, whenStill } from './fixtures';

// The installed app on iOS gets the screen height as `--app-h` (src/lib/pwa-viewport.ts): windows are
// centred on it and the menu reaches it, whatever height the window reports.
test(
	'windows centre on and the menu fills the app height',
	{ tag: '@phone' },
	async ({ page }, t) => {
		test.skip(t.project.name !== 'phone', 'the phone menu sheet');
		await page.goto('/notifications');
		const nav = await openNav(page);
		await page.evaluate(() => document.documentElement.style.setProperty('--app-h', '700px'));
		await whenStill(nav);
		expect((await nav.boundingBox())?.height).toBe(700);
		// regression (user report, iPhone app): the dimming behind the menu ended at the short
		// viewport and was blurred, which the installed app draws black at the bottom
		await page.evaluate(() => {
			document.documentElement.dataset.iosApp = '';
			document.documentElement.style.setProperty('--app-h', '900px');
		});
		const dim = page.locator('[data-slot="sheet-overlay"]');
		await expect.poll(async () => (await dim.boundingBox())?.height).toBe(900);
		await expect.poll(() => dim.evaluate((el) => getComputedStyle(el).backdropFilter)).toBe('none');
		await page.evaluate(() => {
			delete document.documentElement.dataset.iosApp;
			document.documentElement.style.setProperty('--app-h', '700px');
		});
		await page.keyboard.press('Escape');
		await page.goto('/notifications');
		await page.evaluate(() => document.documentElement.style.setProperty('--app-h', '700px'));
		await page.getByRole('button', { name: 'Kanal ekle…' }).first().click();
		const dialog = page.getByRole('dialog');
		await whenStill(dialog);
		const box = (await dialog.boundingBox())!;
		expect(Math.abs(box.y + box.height / 2 - 350)).toBeLessThanOrEqual(1);
		// without the variable (every other browser) the window stays centred on the viewport
		await page.evaluate(() => document.documentElement.style.removeProperty('--app-h'));
		const vh = page.viewportSize()!.height;
		await expect
			.poll(async () => {
				const b = (await dialog.boundingBox())!;
				return Math.round(b.y + b.height / 2);
			})
			.toBe(Math.round(vh / 2));
	}
);

test(
	'a window taller than the screen scrolls its body, not the frame',
	{ tag: '@phone' },
	async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 420 });
		await page.goto('/notifications');
		await page.getByRole('button', { name: 'Kanal ekle…' }).first().click();
		const dialog = page.getByRole('dialog');
		await whenStill(dialog);
		const r = await dialog.evaluate((el) => {
			const body = el.querySelector('[data-slot="dialog-body"]') as HTMLElement;
			body.scrollTop = 10_000;
			const box = el.getBoundingClientRect();
			return {
				top: box.top,
				bottom: box.bottom,
				frameScrolls: el.scrollHeight > el.clientHeight + 1,
				bodyScrolled: body.scrollTop > 0,
				touch: getComputedStyle(body).touchAction
			};
		});
		expect(r.top).toBeGreaterThanOrEqual(0);
		expect(r.bottom).toBeLessThanOrEqual(420);
		expect(r.frameScrolls).toBe(false);
		expect(r.bodyScrolled).toBe(true);
		expect(r.touch).toBe('pan-y');
	}
);

test(
	'an open menu does not stop the installed iOS app from scrolling its viewport',
	{ tag: '@phone' },
	async ({ page }, t) => {
		test.skip(t.project.name !== 'phone', 'the phone menu sheet');
		// regression: iOS shortens the viewport of a page that cannot scroll, which left a black strip
		// under the menu; the lock on the body must not reach the viewport there
		await page.goto('/notifications');
		const line = page.locator('[data-slot="separator"][data-orientation="vertical"]').first();
		const bar = line.locator('..');
		const [a, b] = [(await line.boundingBox())!, (await bar.boundingBox())!];
		expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThanOrEqual(1);
		await page.evaluate(() => (document.documentElement.dataset.iosApp = ''));
		await openNav(page);
		const style = await page.evaluate(() => ({
			root: getComputedStyle(document.documentElement).overflowY,
			body: getComputedStyle(document.body).overflowY,
			touch: getComputedStyle(document.body).touchAction
		}));
		expect(style).toEqual({ root: 'scroll', body: 'visible', touch: 'none' });
		// the page behind stays where it was: a wheel over the dimming does not scroll it
		const y = await page.evaluate(() => window.scrollY);
		await page.mouse.move(370, 600);
		await page.mouse.wheel(0, 400);
		await page.waitForTimeout(300);
		expect(await page.evaluate(() => window.scrollY)).toBe(y);
	}
);

// a measuring aid for the installed app: five taps on the version in the menu show the heights
test(
	'five taps on the version show and hide the screen measurements',
	{ tag: '@phone' },
	async ({ page }, t) => {
		test.skip(t.project.name !== 'phone', 'the phone menu');
		await page.goto('/notifications');
		await openNav(page);
		const version = page.getByTestId('menu-version');
		for (let i = 0; i < 5; i++) await version.click();
		const probe = page.getByTestId('viewport-probe');
		await expect(probe).toContainText('inner');
		await expect(probe).toContainText('sheet');
		// it stays for the session
		await page.reload();
		await expect(probe).toBeVisible();
		await openNav(page);
		for (let i = 0; i < 5; i++) await version.click();
		await expect(probe).toHaveCount(0);
	}
);
