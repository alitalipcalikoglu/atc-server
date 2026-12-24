import { expect, test } from './fixtures';
import { createSamples, PAGES, removeSamples, type Samples } from './pages';

// The budget of every page (audit 2026-12-23: only six addresses were measured, the heaviest pages
// were not among them, and nothing counted what an open page asks the server). Two measurements a
// page: the JavaScript it loads, and the requests it makes in five minutes after it has loaded,
// with the clock moved forward. A page left open is what costs a small server most.
const KB = 1024;
/**
 * JavaScript of one page, compressed. Measured 2026-12-25 (1.62.21): the heaviest are /server
 * (407.8 KB) and /apps/[id] (400.7 KB) with their charts, the others 185 to 265 KB.
 */
const JS_MAX = Number(process.env.ATC_BUDGET_JS ?? 0) || 420 * KB;
/**
 * Requests of an open page in five minutes. Measured 2026-12-25: none on any page (the panel is
 * told by its one live stream and polls only while a job runs); the room is for a reload or two.
 */
const REQUESTS_MAX = Number(process.env.ATC_BUDGET_REQUESTS ?? 0) || 5;
const WATCHED = /__data\.json|\/api\//;

let samples: Samples;
test.beforeAll(async ({ browser }, t) => {
	if (t.project.name !== 'desktop') return;
	const page = await browser.newPage();
	samples = await createSamples(page, 'budget');
	await page.close();
});
test.afterAll(async ({ browser }, t) => {
	if (t.project.name !== 'desktop') return;
	const page = await browser.newPage();
	await removeSamples(page, samples);
	await page.close();
});

for (const [route, address] of Object.entries(PAGES)) {
	test(`${route} keeps to the budget of a page`, async ({ page }, t) => {
		test.skip(t.project.name !== 'desktop', 'measured once');
		test.setTimeout(60_000);
		let bytes = 0;
		const sizes: Promise<void>[] = [];
		const asked: string[] = [];
		let loaded = false;
		page.on('requestfinished', (r) => {
			if (r.resourceType() === 'script')
				sizes.push(r.sizes().then((s) => void (bytes += s.responseBodySize)));
		});
		page.on('request', (r) => {
			const url = new URL(r.url());
			if (loaded && WATCHED.test(url.pathname)) asked.push(url.pathname + url.search);
		});
		await page.clock.install();
		await page.goto(address(samples));
		await page.waitForLoadState('networkidle');
		await Promise.all(sizes);
		loaded = true;
		// five minutes of an open page, a minute at a time so that what a timer starts can answer
		for (let minute = 0; minute < 5; minute++) {
			await page.clock.runFor(60_000);
			await page.waitForLoadState('networkidle');
		}
		if (process.env.ATC_BUDGET_PRINT)
			console.log(`BUDGET ${route} js=${(bytes / KB).toFixed(1)} requests=${asked.length}`);
		expect(bytes, `${(bytes / KB).toFixed(1)} KB of JavaScript`).toBeLessThanOrEqual(JS_MAX);
		const counts = new Map<string, number>();
		for (const a of asked) counts.set(a, (counts.get(a) ?? 0) + 1);
		const list = [...counts].map(([a, n]) => `${n} × ${a}`).join(', ');
		expect(asked.length, `${asked.length} requests in five minutes: ${list}`).toBeLessThanOrEqual(
			REQUESTS_MAX
		);
	});
}
