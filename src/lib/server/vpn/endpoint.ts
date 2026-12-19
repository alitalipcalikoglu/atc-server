// Whether devices can reach the VPN at the address they are given. WireGuard is UDP straight to
// the server: an address behind Cloudflare's proxy (a proxied domain) or a private one never gets
// a packet through, and the device just stays "not connected" with nothing to say why.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { allowList } from '#lib/server/api/keys.js';
import { isPublicAddress } from '#lib/server/notify/safe-fetch.js';
import type { EndpointProblem } from '#lib/vpn.js';

/** Cloudflare's published proxy ranges (cloudflare.com/ips); a fixed list, no request needed. */
export const CLOUDFLARE_RANGES = [
	'173.245.48.0/20',
	'103.21.244.0/22',
	'103.22.200.0/22',
	'103.31.4.0/22',
	'141.101.64.0/18',
	'108.162.192.0/18',
	'190.93.240.0/20',
	'188.114.96.0/20',
	'197.234.240.0/22',
	'198.41.128.0/17',
	'162.158.0.0/15',
	'104.16.0.0/13',
	'104.24.0.0/14',
	'172.64.0.0/13',
	'131.0.72.0/22',
	'2400:cb00::/32',
	'2606:4700::/32',
	'2803:f800::/32',
	'2405:b500::/32',
	'2405:8100::/32',
	'2a06:98c0::/29',
	'2c0f:f248::/32'
] as const;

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
	else if (process.env.ATC_E2E_FAKE_STATS === '1') return null;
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
