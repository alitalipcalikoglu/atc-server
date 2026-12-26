// When the user moves on to another page before the last one finished loading, the browser
// stops waiting for that page's data (`__data.json`): the request is cancelled and the server
// stops its work for it (src/lib/server/platform/page-read.ts). SvelteKit already ignores the old answer;
// this saves the server producing it. It must not see a failure though: it answers one by loading
// the page anew from the server, over the one the user went to. The data of the page being opened is kept, also when it
// was fetched ahead (link preloading).

type Pending = { path: string; controller: AbortController };

const pending = new Set<Pending>();
/** `/x/__data.json` (or `/__data.json`) → the page path it loads. */
export function pageOfData(url: URL): string | null {
	if (!url.pathname.endsWith('/__data.json')) return null;
	return url.pathname.slice(0, -'/__data.json'.length) || '/';
}

/** The address of the page a data request loads, without what SvelteKit adds to it. */
function addressOf(data: URL, path: string): string {
	const query = new URLSearchParams(data.search);
	for (const key of [...query.keys()]) if (key.startsWith('x-sveltekit-')) query.delete(key);
	return path + (query.size ? `?${query}` : '');
}

/**
 * What a request given up answers. A refresh of the page shown: "nothing new". SvelteKit throws that
 * away once another page is there; a redirect it followed, back to the page that had been left, when
 * the refresh had started after the click (found by the browser tests, 2026-12-25). Any other: "go to
 * the page you asked about". The navigation that waits for it was overtaken and drops it; a page
 * fetched ahead and opened later asks again.
 */
function answerGivenUp(location: string, refresh: boolean): Response {
	const answer = refresh ? { type: 'data', nodes: [] } : { type: 'redirect', location };
	return new Response(`${JSON.stringify(answer)}\n`, {
		headers: { 'content-type': 'text/sveltekit-data' }
	});
}

/**
 * The document is being left as a whole (a reload, a link out of the panel): the browser cuts its
 * requests, and SvelteKit answers one that failed by loading the old page, over the one asked for.
 * The failure is held back this long: nobody hears it once the document is gone. When it stays after
 * all (the link was a download) the failure is told then; it is never dropped.
 */
export const UNLOAD_MS = 10_000;
let leftAt = -Infinity;

const samePage = (a: string, b: string): boolean => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

/** Wraps fetch once: page-data requests can then be given up. */
const TRACKED = Symbol.for('atc.trackPageData');

export function trackPageData(win: Window = window): void {
	const marked = win as Window & { [TRACKED]?: true };
	if (marked[TRACKED]) return;
	marked[TRACKED] = true;
	const original = win.fetch.bind(win);
	win.addEventListener('beforeunload', () => (leftAt = Date.now()));
	win.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const raw = input instanceof Request ? input.url : String(input);
		const url = new URL(raw, win.location.href);
		const path = url.origin === win.location.origin ? pageOfData(url) : null;
		const method = (
			init?.method ?? (input instanceof Request ? input.method : 'GET')
		).toUpperCase();
		if (path === null || method !== 'GET') return original(input, init);
		const controller = new AbortController();
		const signal = init?.signal
			? AbortSignal.any([init.signal, controller.signal])
			: controller.signal;
		const entry = { path, controller };
		const address = addressOf(url, path);
		const here = new URL(win.location.href);
		const refresh = address === addressOf(here, here.pathname);
		pending.add(entry);
		return original(input, { ...init, signal })
			.catch(async (e: unknown) => {
				if (controller.signal.aborted) return answerGivenUp(address, refresh);
				const wait = leftAt + UNLOAD_MS - Date.now();
				if (wait > 0) await new Promise((r) => setTimeout(r, wait));
				throw e;
			})
			.finally(() => pending.delete(entry));
	};
}

/** A navigation to `to` starts: the page data still loading for any other page is given up. */
export function leaveFor(to: string): number {
	let given = 0;
	for (const entry of pending) {
		if (samePage(entry.path, to)) continue;
		entry.controller.abort();
		pending.delete(entry);
		given++;
	}
	return given;
}
