import { expect, test } from './fixtures';

// Performance budget: the JavaScript a page loads, as transferred (compressed), stays under a fixed
// limit set a little above what it measured when the budget was introduced (2026-12-18). A failure
// lists the biggest files, so the growth is easy to find. Raise a limit only on purpose.
const KB = 1024;
const BUDGETS: Record<string, { total: number; files: number }> = {
	// 2026-12-27 (1.77.0): the page of the other servers brought its name, its icon and the name of
	// its job into every page, a small file each: 143 files, the size stays where it was
	'/': { total: 250 * KB, files: 150 },
	// 2026-12-28 (1.81.0): the question whether the account may change anything is a small file of its
	// own, asked by every button of the panel
	// 2026-12-28 (1.84.1): the window of the other servers opens from every page: 251.4 KB, 153 files
	'/apps': { total: 255 * KB, files: 138 },
	'/notifications': { total: 240 * KB, files: 125 },
	// 2026-12-20: the tools are windows; their old addresses load the home page with the window on it
	// 2026-12-24 (1.62.4): both stood at their limit and passed it by 86 bytes and by one file with
	// the texts and checks of that release (site passwords, the address of the panel); raised by
	// what a few such releases add, not more
	'/?open=files': { total: 295 * KB, files: 160 },
	// 2026-12-25 (1.64.0): the mail page shares parts with it, which split into 3 more small files
	// 2026-12-28 (1.85.0): the list of the job kinds and a form's revision are small files of their own
	// 2027-01-01 (1.94.1): the log of a job says what it left out, a text in a file of its own: 201
	'/server': { total: 450 * KB, files: 205 },
	// 2026-12-24 (1.62.20): the layout gained the gate on live reloads, the question about unsaved
	// text and the windows that load on opening: 317.2 KB measured
	// 2026-12-28 (1.81.0): stood 1 KB below its limit; the texts of the read-only role took it
	'/?open=terminal': { total: 330 * KB, files: 156 }
};
/** No single file may grow past this: a new heavy dependency shows up here first. */
const LARGEST = 80 * KB;

for (const [path, budget] of Object.entries(BUDGETS)) {
	test(`${path} loads at most ${budget.total / KB} KB of JavaScript`, async ({ page }, t) => {
		test.skip(t.project.name !== 'desktop', 'measured once');
		const js: { file: string; bytes: number }[] = [];
		const pending: Promise<void>[] = [];
		page.on('requestfinished', (r) => {
			if (r.resourceType() !== 'script') return;
			pending.push(
				r.sizes().then((s) => {
					js.push({ file: new URL(r.url()).pathname, bytes: s.responseBodySize });
				})
			);
		});
		await page.goto(path);
		await page.waitForLoadState('networkidle');
		await Promise.all(pending);
		const total = js.reduce((a, b) => a + b.bytes, 0);
		const biggest = [...js].sort((a, b) => b.bytes - a.bytes).slice(0, 5);
		const top = biggest.map((f) => `${f.file} ${(f.bytes / KB).toFixed(1)} KB`).join(', ');
		expect(total, `total ${(total / KB).toFixed(1)} KB; biggest: ${top}`).toBeLessThanOrEqual(
			budget.total
		);
		expect(js.length, `${js.length} script files`).toBeLessThanOrEqual(budget.files);
		expect(biggest[0].bytes, `largest file: ${top}`).toBeLessThanOrEqual(LARGEST);
	});
}

/** Whether a page fetched a script or stylesheet whose text holds `mark`. */
async function fetches(
	page: import('@playwright/test').Page,
	path: string,
	kind: 'script' | 'stylesheet',
	mark: string
): Promise<boolean> {
	const bodies: Promise<string>[] = [];
	const seen = (r: import('@playwright/test').Response) => {
		if (r.request().resourceType() === kind) bodies.push(r.text().catch(() => ''));
	};
	page.on('response', seen);
	await page.goto(path);
	await page.waitForLoadState('networkidle');
	page.off('response', seen);
	return (await Promise.all(bodies)).some((b) => b.includes(mark));
}
/** The chart library names itself in its code. */
const loadsCharts = (page: import('@playwright/test').Page, path: string) =>
	fetches(page, path, 'script', 'LayerChart');

// regression: every page that could show a chart loaded the chart library (about
// 75 KB compressed) with its first paint, even on tabs without a chart
test('the chart library loads only with a chart', async ({ page }, t) => {
	test.skip(t.project.name !== 'desktop', 'measured once');
	expect(await loadsCharts(page, '/server?tab=settings')).toBe(false);
	expect(await loadsCharts(page, '/apps')).toBe(false);
	expect(await loadsCharts(page, '/server')).toBe(true);
});

// regression: the agent's op table (and the schema library with it) came with the app,
// backups and server pages, about 50 KB compressed that no page uses
test('the agent’s op table stays on the server', async ({ page }, t) => {
	test.skip(t.project.name !== 'desktop', 'measured once');
	for (const path of ['/server', '/backups', '/?open=files', '/docker'])
		expect(await fetches(page, path, 'script', 'docker.container.create'), path).toBe(false);
});

// regression: the terminal's stylesheet came with every page that can open one
test('the terminal stylesheet loads only with a terminal', async ({ page }, t) => {
	test.skip(t.project.name !== 'desktop', 'measured once');
	expect(await fetches(page, '/?open=files', 'stylesheet', '.xterm-helpers')).toBe(false);
	expect(await fetches(page, '/?open=terminal', 'stylesheet', '.xterm-helpers')).toBe(true);
});

// regression: the text font arrived after the first paint and moved table rows
test('the page brings its text font with it', async ({ page }, t) => {
	test.skip(t.project.name !== 'desktop', 'measured once');
	const html = await (await page.request.get('/settings?tab=audit')).text();
	const fonts = [...html.matchAll(/<link[^>]+rel="preload"[^>]+as="font"[^>]*>/g)].map((l) => l[0]);
	expect(fonts.some((l) => /inter-latin-wght-normal/.test(l))).toBe(true);
	expect(fonts.some((l) => /inter-latin-ext-wght-normal/.test(l))).toBe(true);
	expect(fonts).toHaveLength(2);
});
