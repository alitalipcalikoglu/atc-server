// Whether devices can reach the VPN at the address they are given. WireGuard is UDP straight to
// the server: an address behind Cloudflare's proxy (a proxied domain) or a private one never gets
// a packet through, and the device just stays "not connected" with nothing to say why.
import { fake } from '#lib/server/fake.js';
import { resolveName } from '#lib/server/names.js';
import { isIP } from 'node:net';
import { allowList } from '#lib/server/api/keys.js';
import { isPublicAddress } from '#lib/server/notify/safe-fetch.js';
import type { EndpointProblem } from '#lib/vpn.js';
import { CLOUDFLARE_RANGES } from '#lib/cloudflare.js';

const cloudflare = allowList(CLOUDFLARE_RANGES);

export const isCloudflareAddress = (ip: string): boolean => {
	const family = isIP(ip);
	return family !== 0 && cloudflare.check(ip, family === 4 ? 'ipv4' : 'ipv6');
};

export type Resolve = (host: string) => Promise<string[]>;

/** A name server that does not answer holds the VPN page this long, not for as long as it likes. */
const RESOLVE_MS = 3000;
/** The page reads the same name again at every load and refresh. */
const KEEP_MS = 30_000;
const KEPT_MOST = 32;
const kept = new Map<string, { at: number; addresses: string[] }>();
/**
 * Through the panel's one way to resolve a name (names.ts: a limit, shared questions, a bounded
 * number at a time). It was asked straight from the system's resolver, without a limit, on every
 * load of the page (audit 2026-12-23).
 */
const resolveHost: Resolve = async (host) => {
	const key = host.toLowerCase();
	const last = kept.get(key);
	if (last && Date.now() - last.at < KEEP_MS) return last.addresses;
	const addresses = await resolveName(host, { ms: RESOLVE_MS });
	kept.delete(key);
	kept.set(key, { at: Date.now(), addresses });
	for (const old of kept.keys()) {
		if (kept.size <= KEPT_MOST) break;
		kept.delete(old);
	}
	return addresses;
};
/** Tests: what was kept is forgotten. */
export const forgetEndpoints = (): void => kept.clear();

/** What keeps devices from reaching `host` (an address or a domain), or null when nothing does. */
export async function endpointProblem(
	host: string,
	resolve: Resolve = resolveHost
): Promise<EndpointProblem | null> {
	let addresses: string[];
	if (isIP(host)) addresses = [host];
	else if (fake()) return null;
	else {
		try {
			addresses = await resolve(host);
		} catch {
			return 'unresolved';
		}
	}
	if (addresses.length === 0) return 'unresolved';
	if (addresses.some(isCloudflareAddress)) return 'cloudflare';
	if (!addresses.some(isPublicAddress)) return 'private';
	return null;
}
