// Cloudflare's DNS API (v4) with an API token. Requests go only to api.cloudflare.com, through the
// SSRF-checked fetch. The token needs Zone › Zone › Read and Zone › DNS › Edit; clearing
// the cache also needs Zone › Cache Purge › Purge.
import { setTimeout as sleep } from 'node:timers/promises';
import { jsonBody, safeFetch } from '#lib/server/platform/safe-fetch.js';
import {
	DnsError,
	type DnsProvider,
	type DnsRecord,
	type DnsZone,
	type NewRecord
} from './types.js';

const API = 'https://api.cloudflare.com/client/v4';
/** The largest pages Cloudflare gives of zones and of records. */
const PAGE = { zones: 50, records: 100 };
const PAGES = 200;
/** How often a question is asked again, and the longest it waits for that (`Retry-After`). */
export const again = { times: 3, waitMs: 1000, maxMs: 20_000 };
/** Too many requests: nothing was done. An error of its server: only what may be done twice. */
const mayAskAgain = (status: number, method: string): boolean =>
	status === 429 || (status >= 500 && (method === 'GET' || method === 'PUT'));

type Envelope<T> = {
	success: boolean;
	errors?: { code: number; message: string }[];
	result: T;
	result_info?: { page: number; total_pages: number };
};
type CfRecord = {
	id: string;
	type: string;
	name: string;
	content: string;
	proxied?: boolean;
	priority?: number;
};

const toRecord = (r: CfRecord): DnsRecord => ({
	id: r.id,
	type: r.type,
	name: r.name,
	content: r.content,
	proxied: r.proxied === true,
	...(r.priority === undefined ? {} : { priority: r.priority })
});

export function cloudflare(token: string): DnsProvider {
	async function call<T>(
		method: 'GET' | 'POST' | 'PUT' | 'DELETE',
		path: string,
		body?: unknown
	): Promise<Envelope<T>> {
		const ask = () =>
			safeFetch(`${API}${path}`, {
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
		for (let n = 0; n < again.times && mayAskAgain(res.status, method); n++) {
			const said = Number(res.headers.get('retry-after')) * 1000;
			// longer than somebody waits for a page: the refusal is told instead
			if (said > again.maxMs) break;
			await sleep(Math.max(said || 0, again.waitMs * 2 ** n));
			res = await ask();
		}
		let parsed: Envelope<T>;
		try {
			parsed = jsonBody<Envelope<T>>(res);
		} catch {
			throw new Error(`Cloudflare answered ${res.status}`);
		}
		if (typeof parsed !== 'object' || parsed === null)
			throw new Error(`Cloudflare answered ${res.status}`);
		if (!parsed.success) {
			const msg = parsed.errors?.map((e) => e.message).join('; ') || `HTTP ${res.status}`;
			// 401/403: the token or its permissions; the user fixes these
			if (res.status === 400 || res.status === 401 || res.status === 403) throw new DnsError(msg);
			throw new Error(`Cloudflare: ${msg}`);
		}
		return parsed;
	}
	/** Every page of a list. */
	async function all<T>(path: string, perPage: number): Promise<T[]> {
		const out: T[] = [];
		for (let page = 1; page <= PAGES; page++) {
			const res = await call<T[]>(
				'GET',
				`${path}${path.includes('?') ? '&' : '?'}per_page=${perPage}&page=${page}`
			);
			out.push(...res.result);
			if (!res.result_info || page >= res.result_info.total_pages) break;
		}
		return out;
	}
	const rec = (r: NewRecord) => ({ proxied: false, ...r, ttl: 1 });
	return {
		async zones() {
			const zones = await all<DnsZone>('/zones', PAGE.zones);
			return zones.map((z) => ({ id: z.id, name: z.name.toLowerCase() }));
		},
		async records(zone, name) {
			const path = `/zones/${encodeURIComponent(zone.id)}/dns_records?name=${encodeURIComponent(name)}`;
			return (await all<CfRecord>(path, PAGE.records)).map(toRecord);
		},
		async create(zone, record) {
			const res = await call<CfRecord>(
				'POST',
				`/zones/${encodeURIComponent(zone.id)}/dns_records`,
				rec(record)
			);
			return toRecord(res.result);
		},
		async update(zone, id, record) {
			const res = await call<CfRecord>(
				'PUT',
				`/zones/${encodeURIComponent(zone.id)}/dns_records/${encodeURIComponent(id)}`,
				rec(record)
			);
			return toRecord(res.result);
		},
		async remove(zone, id) {
			await call(
				'DELETE',
				`/zones/${encodeURIComponent(zone.id)}/dns_records/${encodeURIComponent(id)}`
			);
		},
		// by name on every plan: https://developers.cloudflare.com/changelog/post/2025-04-01-purge-for-all/
		async purge(zone, hosts) {
			await call('POST', `/zones/${encodeURIComponent(zone.id)}/purge_cache`, { hosts });
		}
	};
}
