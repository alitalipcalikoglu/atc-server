// The proxies in front of this server (Cloudflare, a load balancer). Only a request that comes from
// one of their addresses may say who the visitor is; without this every visitor behind Cloudflare
// would look like Cloudflare to the sites, their address lists and the panel's login limits.
import { z } from 'zod';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { log } from '#lib/server/log.js';
import { CLOUDFLARE_RANGES } from '#lib/cloudflare.js';

const SOURCE = 'https://api.cloudflare.com/client/v4/ips';

/** Narrow networks only: a wrong answer must never make the whole internet trusted. */
const narrow = (least: number) => (v: string) => Number(v.split('/')[1]) >= least;
const answer = z.object({
	success: z.literal(true),
	result: z.object({
		ipv4_cidrs: z
			.array(z.cidrv4().refine(narrow(10)))
			.min(5)
			.max(100),
		ipv6_cidrs: z
			.array(z.cidrv6().refine(narrow(24)))
			.min(2)
			.max(100)
	})
});

export type ProxySettings = { cloudflare: boolean; ranges: string[] };
export const proxySettings = (db: Db = getDb()): ProxySettings => {
	const s = getSetting('trusted_proxies', db);
	return { cloudflare: s?.cloudflare ?? true, ranges: s?.ranges ?? [] };
};
export const saveProxySettings = (s: ProxySettings, db: Db = getDb()): void =>
	setSetting('trusted_proxies', s, db);

/** Every address whose word on the visitor counts. */
export function trustedRanges(db: Db = getDb()): string[] {
	const s = proxySettings(db);
	const cloudflare = s.cloudflare
		? (getSetting('cloudflare_ranges', db)?.ranges ?? CLOUDFLARE_RANGES)
		: [];
	return [...new Set([...cloudflare, ...s.ranges])];
}

/** Reads Cloudflare's list again; true when it changed. The list at hand stays on any failure. */
export async function refreshCloudflareRanges(
	db: Db = getDb(),
	get: (url: string) => Promise<Response> = (url) =>
		fetch(url, { signal: AbortSignal.timeout(15_000) })
): Promise<boolean> {
	if (!proxySettings(db).cloudflare) return false;
	try {
		const r = await get(SOURCE);
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		const { result } = answer.parse(await r.json());
		const ranges = [...result.ipv4_cidrs, ...result.ipv6_cidrs];
		const before = getSetting('cloudflare_ranges', db)?.ranges ?? CLOUDFLARE_RANGES;
		if ([...before].sort().join() === [...ranges].sort().join()) return false;
		setSetting('cloudflare_ranges', { ranges }, db);
		return true;
	} catch (err) {
		log.warn({ err }, 'cloudflare address list not read');
		return false;
	}
}
