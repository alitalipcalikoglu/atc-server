import { expect, test } from './fixtures';

// Performance budget: the JavaScript a page loads, as transferred (compressed), stays under a fixed
// limit set a little above what it measured when the budget was introduced (2026-12-18). A failure
// lists the biggest files, so the growth is easy to find. Raise a limit only on purpose.
const KB = 1024;
const BUDGETS: Record<string, { total: number; files: number }> = {
	'/': { total: 250 * KB, files: 140 },
	'/apps': { total: 250 * KB, files: 130 },
	'/notifications': { total: 240 * KB, files: 125 },
	'/files': { total: 240 * KB, files: 120 },
	'/server': { total: 450 * KB, files: 180 },
	'/terminal': { total: 275 * KB, files: 95 }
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

/** Whether a page fetched the chart library (it names itself in its code). */
async function loadsCharts(page: import('@playwright/test').Page, path: string): Promise<boolean> {
	const bodies: Promise<string>[] = [];
	page.on('response', (r) => {
		if (r.request().resourceType() === 'script') bodies.push(r.text().catch(() => ''));
	});
	await page.goto(path);
	await page.waitForLoadState('networkidle');
	return (await Promise.all(bodies)).some((b) => b.includes('LayerChart'));
}

// regression (user report): every page that could show a chart loaded the chart library (about
// 75 KB compressed) with its first paint, even on tabs without a chart
test('the chart library loads only with a chart', async ({ page }, t) => {
	test.skip(t.project.name !== 'desktop', 'measured once');
	expect(await loadsCharts(page, '/server?tab=settings')).toBe(false);
	expect(await loadsCharts(page, '/apps')).toBe(false);
	expect(await loadsCharts(page, '/server')).toBe(true);
});
