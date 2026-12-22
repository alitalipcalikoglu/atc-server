// Whether devices can reach the VPN at the address they are given. WireGuard is UDP straight to
// the server: an address behind Cloudflare's proxy (a proxied domain) or a private one never gets
// a packet through, and the device just stays "not connected" with nothing to say why.
import { fake } from '#lib/server/fake.js';
import { lookup } from 'node:dns/promises';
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

const resolveHost: Resolve = async (host) =>
	(await lookup(host, { all: true })).map((a) => a.address);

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
