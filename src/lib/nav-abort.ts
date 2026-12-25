// When the user moves on to another page before the last one finished loading, the browser
// stops waiting for that page's data (`__data.json`): the request is cancelled and the server
// stops its work for it (src/lib/server/page-read.ts). SvelteKit already ignores the old answer;
// this saves the server producing it. It must not see a failure though: it answers one by loading
// the page anew from the server, over the one the user went to. The data of the page being opened is kept, also when it
// was fetched ahead (link preloading).

type Pending = { path: string; controller: AbortController };

const pending = new Set<Pending>();
/** When page data was last given up. */
let givenUpAt = -Infinity;
/** How long after it an error of a load counts as that request ending. */
const GIVEN_UP_MS = 2000;

/** `/x/__data.json` (or `/__data.json`) → the page path it loads. */
export function pageOfData(url: URL): string | null {
	if (!url.pathname.endsWith('/__data.json')) return null;
	return url.pathname.slice(0, -'/__data.json'.length) || '/';
}

/**
 * What a request given up answers: "go to the page you asked about". The navigation or refresh that
 * waits for it was overtaken and drops it; one that was not (its page fetched ahead and opened
 * later) asks again.
 */
function answerGivenUp(data: URL, path: string): Response {
	const query = new URLSearchParams(data.search);
	for (const key of [...query.keys()]) if (key.startsWith('x-sveltekit-')) query.delete(key);
	const location = path + (query.size ? `?${query}` : '');
	return new Response(`${JSON.stringify({ type: 'redirect', location })}\n`, {
		headers: { 'content-type': 'text/sveltekit-data' }
	});
}

const samePage = (a: string, b: string): boolean => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

/** Wraps fetch once: page-data requests can then be given up. */
const TRACKED = Symbol.for('atc.trackPageData');

export function trackPageData(win: Window = window): void {
	const marked = win as Window & { [TRACKED]?: true };
	if (marked[TRACKED]) return;
	marked[TRACKED] = true;
	const original = win.fetch.bind(win);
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
		pending.add(entry);
		return original(input, { ...init, signal })
			.catch((e: unknown) => {
				if (controller.signal.aborted) return answerGivenUp(url, path);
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
	if (given > 0) givenUpAt = Date.now();
	return given;
}

/**
 * Whether an error of a page load is a request given up here. A browser reports that as an abort;
 * WebKit reports a request cut while its answer was still coming in as a failed load ("TypeError:
 * Load failed"), and the console of every iPhone showed an error for each page left early.
 */
export function givenUp(error: unknown, now = Date.now()): boolean {
	if (error instanceof DOMException && error.name === 'AbortError') return true;
	return error instanceof TypeError && now - givenUpAt < GIVEN_UP_MS;
}
