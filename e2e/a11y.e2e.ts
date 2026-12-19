import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures';

// Accessibility sweep: every page and tab of the panel is checked with axe-core against WCAG 2.2 AA
// in both themes on the desktop and in the default dark theme on the phone (colours and contrast are
// the same at any width; the phone pass catches what the narrow layout changes). Only serious and
// critical violations fail; moderate and
// minor ones are printed so they can be picked up without blocking a release.

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const FAILING = new Set(['serious', 'critical']);
const project = (t: TestInfo) => t.project.name;
/** The themes a project scans: both on the desktop, the default one on the phone. */
const themes = (t: TestInfo) =>
	project(t) === 'phone' ? (['dark'] as const) : (['light', 'dark'] as const);

const tabs = (path: string, names: readonly string[]) => [
	path,
	...names.slice(1).map((n) => `${path}?tab=${n}`)
];

const GROUPS: Record<string, string[]> = {
	home: ['/', '/terminal'],
	server: tabs('/server', ['overview', 'disks', 'tasks', 'settings']),
	services: [
		...tabs('/services', ['services', 'processes', 'journal', 'updates']),
		'/services/caddy.service'
	],
	files: ['/files?path=%2Fsrv%2Fe2e-desktop', '/files/edit?path=%2Fsrv%2Fe2e-desktop%2Falpha.txt'],
	docker: [
		...tabs('/docker', ['containers', 'images', 'volumes', 'networks', 'stacks', 'settings']),
		...tabs('/docker/c0ffee000001', ['overview', 'logs', 'console'])
	],
	databases: ['/databases'],
	security: tabs('/security', ['overview', 'firewall', 'ssh', 'users', 'fail2ban']),
	backups: tabs('/backups', ['overview', 'snapshots', 'plan', 'repository']),
	notifications: tabs('/notifications', ['channels', 'rules', 'events', 'browser']),
	settings: tabs('/settings', [
		'general',
		'account',
		'security',
		'maintenance',
		'dependencies',
		'updates',
		'audit'
	])
};

type Found = { url: string; theme: string; line: string };

/** Colour transitions (a button changing variant as a stream connects) would be sampled midway. */
async function settled(page: Page): Promise<void> {
	await page.waitForFunction(
		() => document.getAnimations().every((a) => !(a instanceof CSSTransition)),
		undefined,
		{ timeout: 5000 }
	);
}

async function scan(page: Page, url: string, theme: string, found: Found[]): Promise<void> {
	await page.goto(url);
	await expect(page.locator('h1')).toHaveCount(1);
	await settled(page);
	const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
	for (const v of result.violations) {
		const targets = v.nodes
			.slice(0, 4)
			.map((n) => n.target.join(' '))
			.join(' | ');
		const line = `${v.id} (${v.impact}) ${v.help} → ${targets}`;
		if (FAILING.has(v.impact ?? '')) found.push({ url, theme, line });
		else console.log(`a11y minor ${theme} ${url}: ${line}`);
	}
}

async function withTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
	const baseURL = test.info().project.use.baseURL!;
	await page.context().addCookies([{ name: 'theme', value: theme, url: baseURL }]);
}

const report = (found: Found[]) => found.map((f) => `[${f.theme}] ${f.url}: ${f.line}`);

for (const [name, urls] of Object.entries(GROUPS)) {
	test(`${name} pages have no serious axe violations in either theme`, async ({ page }) => {
		const found: Found[] = [];
		for (const theme of themes(test.info())) {
			await withTheme(page, theme);
			for (const url of urls) await scan(page, url, theme, found);
		}
		expect(report(found)).toEqual([]);
	});
}

test('app and site detail pages have no serious axe violations', async ({ page }, t) => {
	// one app and one site of this project's own, removed again at the end
	await page.goto('/apps');
	await page.getByRole('button', { name: 'Yeni uygulama…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Ad', { exact: true }).fill(`A11y ${project(t)}`);
	await dialog.getByLabel('Depo adresi').fill('git@github.com:acme/a11y.git');
	await dialog.getByRole('button', { name: 'Gelişmiş ayarlar' }).click();
	await dialog.getByLabel('Başlangıç dosyası').fill('server.js');
	await dialog.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
	await expect(page).toHaveURL(/\/apps\/[\w-]+\?tab=deploy$/);
	const appId = /\/apps\/([\w-]+)\?/.exec(page.url())![1];

	await page.goto('/sites');
	await page.getByRole('button', { name: 'Yeni site…' }).click();
	const site = page.getByRole('dialog');
	await site.getByLabel('Ad', { exact: true }).fill(`A11y ${project(t)}`);
	await site.getByLabel('Alan adları', { exact: true }).fill(`a11y-${project(t)}.example.test`);
	await site.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(site).toBeHidden();
	const siteId = await page
		.locator(`[data-testid="site-row"][data-name="A11y ${project(t)}"]`)
		.getAttribute('data-id');

	const found: Found[] = [];
	try {
		for (const theme of themes(test.info())) {
			await withTheme(page, theme);
			const urls = [
				...tabs(`/apps/${appId}`, [
					'overview',
					'deploy',
					'releases',
					'logs',
					'env',
					'files',
					'settings'
				]),
				'/sites?tab=monitor',
				'/sites?tab=certificates',
				...(siteId ? tabs(`/sites/${siteId}`, ['deploy', 'releases', 'access', 'settings']) : [])
			];
			for (const url of urls) await scan(page, url, theme, found);
		}
	} finally {
		await withTheme(page, 'light');
		await page.goto(`/apps/${appId}?tab=settings`);
		await page.getByRole('button', { name: 'Uygulamayı sil…' }).click();
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Uygulamayı sil', exact: true })
			.click();
		await expect(page).toHaveURL(/\/apps$/);
		if (siteId) {
			await page.goto(`/sites/${siteId}?tab=settings`);
			await page.getByRole('button', { name: 'Siteyi sil…' }).click();
			await page
				.getByRole('alertdialog')
				.getByRole('button', { name: 'Siteyi sil', exact: true })
				.click();
			await expect(page).toHaveURL(/\/sites/);
		}
	}
	expect(siteId, 'the created site has a row').toBeTruthy();
	expect(report(found)).toEqual([]);
});

test('the login page has no serious axe violations', async ({ browser }) => {
	const context = await browser.newContext({ storageState: undefined });
	const page = await context.newPage();
	const found: Found[] = [];
	try {
		for (const theme of themes(test.info())) {
			await withTheme(page, theme);
			await page.goto('/login');
			await expect(page.getByRole('button', { name: 'Giriş yap' })).toBeVisible();
			await settled(page);
			const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
			for (const v of result.violations) {
				if (!FAILING.has(v.impact ?? '')) continue;
				found.push({
					url: '/login',
					theme,
					line: `${v.id} (${v.impact}) ${v.help} → ${v.nodes[0]?.target.join(' ')}`
				});
			}
		}
	} finally {
		await context.close();
	}
	expect(report(found)).toEqual([]);
});
