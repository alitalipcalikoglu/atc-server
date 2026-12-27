// One step of the tour, measured: how long until nothing is asked for any more, which requests it
// made, and what of the screen is wrong afterwards.
import { brokenText } from './verdict.mjs';

/** Nothing asked for this long: the step is over. The wait itself is not counted. */
const QUIET_MS = 300;
const LONGEST_MS = 20_000;

/** Listens to a page; `step(kind, where, act)` measures what `act` sets off. */
export function measurer(page, { origin, shot }) {
	const steps = [];
	let calls = [];
	let errors = [];
	let open = new Set();
	let lastEnd = 0;

	const counted = (r) =>
		r.url().startsWith(origin) && ['document', 'fetch', 'xhr'].includes(r.resourceType());
	const ended = (r, call) => {
		if (!open.delete(r)) return;
		lastEnd = performance.now();
		calls.push({ method: r.method(), url: r.url(), ...call });
	};
	page.on('request', (r) => {
		if (counted(r)) open.add(r);
	});
	page.on('response', (r) => {
		// a stream has no end of its own: it is there once it answers
		if (r.headers()['content-type']?.startsWith('text/event-stream')) open.delete(r.request());
	});
	page.on('requestfinished', async (r) => {
		if (!open.has(r)) return;
		const end = r.timing().responseEnd;
		const [res, sizes] = await Promise.all([r.response(), r.sizes()]).catch(() => []);
		ended(r, {
			status: res?.status() ?? 0,
			ms: Math.max(0, end),
			bytes: sizes?.responseBodySize ?? 0
		});
	});
	page.on('requestfailed', (r) => {
		// given up by the panel itself (another page was opened), or stopped by the tour
		if (/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_FAILED/.test(r.failure()?.errorText ?? ''))
			open.delete(r);
		else ended(r, { status: 0, ms: 0, bytes: 0 });
	});
	page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
	page.on('console', (m) => {
		if (m.type() === 'error' && !/Failed to load resource/.test(m.text()))
			errors.push(m.text().slice(0, 200));
	});

	const busy = () =>
		page
			.evaluate(() =>
				[...document.querySelectorAll('[aria-busy=true]')].some((e) => e.checkVisibility())
			)
			.catch(() => true);

	/** Waits until the page is still; tells when it became so and what kept it from it. */
	async function still(from) {
		let since = from;
		for (;;) {
			const now = performance.now();
			const waits = open.size > 0 || (await busy());
			if (waits) since = performance.now();
			else if (now - Math.max(since, lastEnd) >= QUIET_MS)
				return { at: Math.max(since, lastEnd), unsettled: null };
			if (now - from > LONGEST_MS)
				return {
					at: now,
					unsettled:
						[...open].map((r) => new URL(r.url()).pathname).join(', ') || 'yükleniyor işareti'
				};
			await new Promise((r) => setTimeout(r, 25));
		}
	}

	async function look() {
		return page.evaluate(() => {
			const top = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].at(-1);
			const box = top ?? document.documentElement;
			// what the panel only passes on (a log, a file, the table of an app) is not its own text
			const text = [
				...(top ?? document.querySelector('main') ?? document.body).querySelectorAll('*')
			]
				.filter((e) => !e.closest('pre,code,textarea,script,style,.cm-editor,.xterm'))
				.flatMap((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent))
				.join('\n');
			const shift = globalThis.tourShift ?? 0;
			globalThis.tourShift = 0;
			return { text, shift, overflow: box.scrollWidth - box.clientWidth };
		});
	}

	return {
		steps,
		/** Runs `act` and measures it; the answer of `act` (false: nothing came of it, no step). */
		async step(kind, where, act) {
			calls = [];
			errors = [];
			open = new Set();
			lastEnd = 0;
			const from = performance.now();
			let failed = null;
			let told;
			try {
				told = await act();
			} catch (e) {
				failed = e.message.split('\n')[0];
			}
			if (told === false) return false;
			const shown = performance.now();
			const { at, unsettled } = await still(from);
			const { text, shift, overflow } = await look().catch(() => ({
				text: '',
				shift: 0,
				overflow: 0
			}));
			const s = {
				kind,
				where,
				ms: Math.max(at, Math.min(shown, at + QUIET_MS)) - from,
				calls: [...calls],
				errors: [...errors],
				failed,
				unsettled,
				brokenText: brokenText(text),
				overflow,
				shift
			};
			s.shot = await shot(s, steps.length);
			steps.push(s);
			return !failed;
		}
	};
}
