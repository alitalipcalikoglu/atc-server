// One question to the API of a DNS provider: with its token, only over the SSRF-checked fetch, and
// asked again when the provider says "too many" or cannot answer for a moment.
import { setTimeout as sleep } from 'node:timers/promises';
import { jsonBody, safeFetch, type SafeResponse } from '#lib/server/platform/safe-fetch.js';

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
/** How often a question is asked again, and the longest it waits for that (`Retry-After`). */
export const again = { times: 3, waitMs: 1000, maxMs: 20_000 };
/** Too many requests: nothing was done. An error of its server: only what may be done twice. */
const mayAskAgain = (status: number, method: Method): boolean =>
	status === 429 || (status >= 500 && (method === 'GET' || method === 'PUT'));

export async function askApi(
	url: string,
	token: string,
	method: Method,
	body?: unknown,
	/** More answers after which nothing was done and it is worth asking again. */
	busy: readonly number[] = []
): Promise<SafeResponse> {
	const ask = () =>
		safeFetch(url, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				...(body ? { 'content-type': 'application/json' } : {})
			},
			body: body ? JSON.stringify(body) : undefined,
			timeoutMs: 15_000,
			maxBytes: 1024 * 1024
		});
	let res = await ask();
	for (
		let n = 0;
		n < again.times && (mayAskAgain(res.status, method) || busy.includes(res.status));
		n++
	) {
		const said = Number(res.headers.get('retry-after')) * 1000;
		// longer than somebody waits for a page: the refusal is told instead
		if (said > again.maxMs) break;
		await sleep(Math.max(said || 0, again.waitMs * 2 ** n));
		res = await ask();
	}
	return res;
}

/**
 * Every page of a list, which stands under `key`. `more`: whether the provider names a page after
 * this one.
 */
export async function allPages<P extends object, T>(
	get: (path: string) => Promise<P | null>,
	path: string,
	key: string,
	limits: { perPage: number; pages: number },
	more: (said: P) => unknown
): Promise<T[]> {
	const out: T[] = [];
	for (let page = 1; page <= limits.pages; page++) {
		const joint = path.includes('?') ? '&' : '?';
		const said = await get(`${path}${joint}per_page=${limits.perPage}&page=${page}`);
		out.push(...((said as Record<string, T[]> | null)?.[key] ?? []));
		if (!said || !more(said)) break;
	}
	return out;
}

/** The JSON of an answer; one that is none is told by its status. */
export function answerOf<T extends object>(res: SafeResponse, provider: string): T {
	let parsed: T | null = null;
	try {
		parsed = jsonBody<T>(res);
	} catch {
		// told below
	}
	if (typeof parsed !== 'object' || parsed === null)
		throw new Error(`${provider} answered ${res.status}`);
	return parsed;
}
