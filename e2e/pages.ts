import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { withDb } from './auth';
import { openPage, plainGit, rowMenu, startFromFile } from './fixtures';

// Every page of the panel, for the sweeps. A page missing here fails `sweep.e2e.ts`, and the tabs of
// a page are read from its own tab bar, so neither a new page nor a new tab can be forgotten.

export type Samples = {
	app: string;
	site: string;
	database: string;
	restore: string;
	/** An app built from the Dockerfile of a repository. */
	image: string;
};

/** The address of a page; detail pages take one of the samples. Keys are the route folders. */
export const PAGES: Record<string, (s: Samples) => string> = {
	'/': () => '/',
	'/apps': () => '/apps',
	'/apps/[id]': (s) => `/apps/${s.app}`,
	'/backups': () => '/backups',
	'/backups/restores/[id]': (s) => `/backups/restores/${s.restore}`,
	'/databases': () => '/databases',
	'/databases/[id]': (s) => `/databases/${s.database}`,
	'/docker': () => '/docker',
	'/docker/[id]': () => '/docker/c0ffee000001',
	'/docker/apps/[name]': (s) => `/docker/apps/${s.image}`,
	'/mail': () => '/mail',
	'/notifications': () => '/notifications',
	'/security': () => '/security',
	'/server': () => '/server',
	'/server/services/[name]': () => '/server/services/caddy.service',
	'/servers': () => '/servers',
	'/settings': () => '/settings',
	'/sites': () => '/sites',
	'/sites/[id]': (s) => `/sites/${s.site}`,
	'/store': () => '/store',
	'/uptime': () => '/uptime'
};

const name = (project: string) => `Sweep ${project}`;
const rowId = (table: 'app' | 'site', project: string) =>
	withDb(
		(db) =>
			(
				db.prepare(`SELECT id FROM ${table} WHERE name = ?`).get(name(project)) as
					{ id: string } | undefined
			)?.id
	);

export async function createSamples(page: Page, project: string): Promise<Samples> {
	await page.goto('/apps');
	await page.getByRole('button', { name: 'Yeni uygulama…' }).click();
	const app = page.getByRole('dialog');
	await plainGit(app);
	await app.getByLabel('Ad', { exact: true }).fill(name(project));
	await app.getByLabel('Depo adresi').fill('git@github.com:acme/sweep.git');
	await startFromFile(app, 'server.js');
	await app.getByRole('button', { name: 'Uygulamayı oluştur' }).click();
	await expect(page).toHaveURL(/\/apps\/[\w-]+\?tab=deploy$/);

	await page.goto('/sites');
	await page.getByRole('button', { name: 'Yeni site…' }).click();
	const site = page.getByRole('dialog');
	await site.getByLabel('Ad', { exact: true }).fill(name(project));
	await site.getByLabel('Alan adları', { exact: true }).fill(`sweep-${project}.example.test`);
	await site.getByRole('button', { name: 'Siteyi oluştur' }).click();
	await expect(site).toBeHidden();

	const database = `sweep-${project}`;
	await page.goto('/databases');
	await page.getByRole('button', { name: 'Yeni veritabanı…' }).click();
	const db = page.getByRole('dialog');
	await db.getByRole('combobox', { name: 'Motor' }).click();
	await page.getByRole('option', { name: 'Valkey' }).click();
	await db.getByLabel('Ad', { exact: true }).fill(database);
	await db.getByRole('button', { name: 'Veritabanını oluştur' }).click();
	const job = page.getByTestId('job-dialog');
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();
	await page
		.getByTestId('credentials-dialog')
		.getByRole('button', { name: 'Tamam, kaydettim' })
		.click();

	const image = `sweep-image-${project}`;
	await page.goto('/docker?tab=stacks');
	await page.getByRole('button', { name: 'Depodan oluştur…' }).click();
	const built = page.getByRole('dialog');
	await built.getByLabel('Yığın adı').fill(image);
	await plainGit(built);
	await built.getByLabel('Depo adresi').fill('https://github.com/acme/sweep.git');
	await built.getByRole('button', { name: 'Oluştur', exact: true }).click();
	await expect(job).toContainText('Tamamlandı');
	await job.getByRole('button', { name: 'Kapat', exact: true }).click();

	const restore = withDb((d) =>
		String(
			d
				.prepare(
					`INSERT INTO backup_run (kind, trigger, status, started_at, finished_at, log)
					VALUES ('restore', 'manual', 'ok', ?, ?, '/var/lib/atc-server/restores/sweep')`
				)
				.run(new Date().toISOString(), new Date().toISOString()).lastInsertRowid
		)
	);
	return { app: rowId('app', project)!, site: rowId('site', project)!, database, restore, image };
}

async function removeOne(page: Page, url: string, button: string, confirm: string): Promise<void> {
	await page.goto(url);
	await page.getByRole('button', { name: button }).click();
	const ask = page.getByRole('alertdialog');
	await ask.getByRole('button', { name: confirm, exact: true }).click();
	await expect(ask).toBeHidden();
}

export async function removeSamples(page: Page, s: Samples): Promise<void> {
	withDb((d) => d.prepare('DELETE FROM backup_run WHERE id = ?').run(Number(s.restore)));
	await removeOne(page, `/apps/${s.app}?tab=settings`, 'Uygulamayı sil…', 'Uygulamayı sil');
	await removeOne(page, `/sites/${s.site}?tab=settings`, 'Siteyi sil…', 'Siteyi sil');
	await removeOne(
		page,
		`/databases/${s.database}?tab=settings`,
		'Veritabanını sil…',
		'Veritabanını sil'
	);
	await page.goto('/docker?tab=stacks');
	const image = page.locator(`[data-testid="stack-row"][data-name="${s.image}"]`);
	await rowMenu(image, 'Sil…');
	await page
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Yığını sil', exact: true })
		.click();
	await expect(image).toHaveCount(0);
}

/** The addresses of a page and of every tab its bar offers. */
export async function tabsOf(page: Page, url: string): Promise<string[]> {
	await page.goto(url);
	const bar = page.getByRole('tablist');
	const tabs = (await bar.count())
		? await bar
				.first()
				.getByRole('tab')
				.evaluateAll((els) => els.map((el) => el.getAttribute('data-value') ?? ''))
		: [];
	const own = tabs.filter(Boolean);
	if (!own.length) return [url];
	const urls = own.map((t) => `${url}${url.includes('?') ? '&' : '?'}tab=${t}`);
	// tabs with views of their own (`?view=`)
	for (const own of ['/server?tab=services', '/server?tab=settings']) {
		const nested = urls.findIndex((u) => u === own);
		if (nested < 0) continue;
		await page.goto(urls[nested]);
		const views = await page
			.getByRole('tablist')
			.nth(1)
			.getByRole('tab')
			.evaluateAll((els) => els.map((el) => el.getAttribute('data-value') ?? ''));
		urls.splice(nested, 1, ...views.map((v) => `${own}&view=${v}`));
	}
	return urls;
}

/** Colour transitions (a button changing variant as a stream connects) would be sampled midway. */
export const settled = (page: Page): Promise<unknown> =>
	page.waitForFunction(
		// a window fades in with an animation: measured midway, its text is half transparent.
		// What turns for ever (a spinner) never ends and is not waited for.
		() =>
			document
				.getAnimations()
				.every(
					(a) =>
						!(a instanceof CSSTransition) &&
						(a.effect?.getComputedTiming().iterations === Infinity || a.playState !== 'running')
				),
		undefined,
		{ timeout: 5000 }
	);

/** A signed-in page outside a test (`beforeAll`), with navigations that wait for the app. */
export async function outsidePage(
	browser: Browser
): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await openPage(context);
	return { context, page };
}
