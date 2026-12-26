// The panel's own timings over the last full minute, for the Server page: how long pages (and
// their data) and REST API calls took to answer, and how long agent calls took (streams and
// long-running ops left out: they are long by design). Plus how often a cache answered.
import { MinuteWindow } from '#lib/shared/node/minute-window.js';
import { isApiV1Path } from '#lib/server/security/routes.js';

export const pageTimes = new MinuteWindow();
export const apiTimes = new MinuteWindow();
export const agentCallTimes = new MinuteWindow();

/** Which window a finished request belongs to; null for streams and the panel's own API. */
export function requestWindow(pathname: string, contentType: string | null): MinuteWindow | null {
	if (contentType?.startsWith('text/event-stream')) return null;
	if (isApiV1Path(pathname)) return apiTimes;
	if (pathname.startsWith('/api/')) return null;
	return pageTimes;
}

let cacheHits = 0;
let cacheMisses = 0;
export const noteCache = (hit: boolean): void => {
	if (hit) cacheHits++;
	else cacheMisses++;
};
/** Cache answers since the panel started: share served from memory, in percent. */
export function cacheHitRate(): { hits: number; misses: number; pct: number | null } {
	const all = cacheHits + cacheMisses;
	return {
		hits: cacheHits,
		misses: cacheMisses,
		pct: all ? Math.round((cacheHits / all) * 1000) / 10 : null
	};
}
