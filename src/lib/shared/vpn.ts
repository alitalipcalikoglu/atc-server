// WireGuard pieces shared by the panel and the agent: IPv4 subnet arithmetic, the three config
// texts (the server's wg-quick file, a device's file), the
// `wg show dump` parser and the private DNS file. Pure: no I/O.
import { z } from 'zod';

export * from './vpn-net.js';
import { isIpv4, parseSubnet, VPN_INTERFACE } from './vpn-net.js';

/** A WireGuard key: 32 bytes, base64 (the last character carries 4 bits, then "="). */
export const wgKey = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/);
export const ipv4 = z.string().refine(isIpv4);
/** Private subnets only, /16 to /29: a VPN never takes a public range. */
export const vpnSubnet = z.string().refine((s) => parseSubnet(s) !== null);

export type VpnPeer = { publicKey: string; presharedKey: string; address: string };

const peerBlock = (p: VpnPeer): string =>
	`[Peer]\nPublicKey = ${p.publicKey}\nPresharedKey = ${p.presharedKey}\nAllowedIPs = ${p.address}/32\n`;

/** The server's file for `wg-quick@wg0` (kept at /etc/wireguard/wg0.conf, root only). */
export function serverConf(o: {
	privateKey: string;
	address: string;
	subnet: string;
	port: number;
	peers: readonly VpnPeer[];
}): string {
	const bits = parseSubnet(o.subnet)?.bits ?? 24;
	return [
		'# Written by ATC Server; changes here are replaced.',
		`[Interface]\nAddress = ${o.address}/${bits}\nListenPort = ${o.port}\nPrivateKey = ${o.privateKey}\n`,
		...o.peers.map(peerBlock)
	].join('\n');
}

/**
 * A device's file. Split tunnel: only the VPN subnet goes through the tunnel; the DNS line (the
 * server's VPN address) is there when the private DNS is on.
 */
export function clientConf(o: {
	privateKey: string;
	address: string;
	subnet: string;
	dns: string | null;
	serverPublicKey: string;
	presharedKey: string;
	endpoint: string;
	port: number;
}): string {
	const host = o.endpoint.includes(':') ? `[${o.endpoint}]` : o.endpoint;
	return [
		'[Interface]',
		`PrivateKey = ${o.privateKey}`,
		`Address = ${o.address}/32`,
		...(o.dns ? [`DNS = ${o.dns}`] : []),
		'',
		'[Peer]',
		`PublicKey = ${o.serverPublicKey}`,
		`PresharedKey = ${o.presharedKey}`,
		`Endpoint = ${host}:${o.port}`,
		`AllowedIPs = ${o.subnet}`,
		'PersistentKeepalive = 25',
		''
	].join('\n');
}

export const peerStatus = z.object({
	publicKey: z.string(),
	endpoint: z.string().nullable(),
	/** Seconds since the epoch; 0 = never. */
	latestHandshake: z.number().int().nonnegative(),
	rx: z.number().int().nonnegative(),
	tx: z.number().int().nonnegative()
});
export type PeerStatus = z.infer<typeof peerStatus>;

/**
 * `wg show wg0 dump`: the first line is the interface (it holds the private key: dropped here and
 * never kept), then one tab-separated line per peer.
 */
export function parseDump(text: string): PeerStatus[] {
	const out: PeerStatus[] = [];
	for (const line of text.split('\n').slice(1)) {
		const f = line.split('\t');
		if (f.length < 8 || !f[0]) continue;
		out.push({
			publicKey: f[0],
			endpoint: f[2] && f[2] !== '(none)' ? f[2] : null,
			latestHandshake: Number(f[4]) || 0,
			rx: Number(f[5]) || 0,
			tx: Number(f[6]) || 0
		});
	}
	return out;
}

/**
 * dnsmasq's file for the private DNS: answers on the VPN address only; the VPN-only names go to
 * the server's VPN address, everything else to the server's own resolvers.
 */
/** Where the server's own resolvers are listed, best first; the first that exists is read. */
export const RESOLV_FILES = ['/run/systemd/resolve/resolv.conf', '/etc/resolv.conf'] as const;
/** Asked when the server lists no resolvers at all. */
const FALLBACK_SERVERS = ['1.1.1.1', '9.9.9.9'];

/**
 * One name and nothing else: `address=/x/` alone also answers for every name below it, and a VPN
 * device could not reach `shop.x` on another server (audit 2026-12-26). `local` keeps a public
 * IPv6 address of the name from leading past the VPN; `#` stands for the usual resolvers.
 */
function privateName(name: string, o: { address: string; names: readonly string[] }): string[] {
	const own = [`address=/${name}/${o.address}`, `local=/${name}/`];
	return name.startsWith('*.') || o.names.includes(`*.${name}`)
		? own
		: [...own, `server=/*.${name}/#`];
}

/**
 * The private DNS: the names of VPN-only sites answer with the VPN address, the rest goes to the
 * server's own resolvers. `resolvFile` is the one that exists here (systemd-resolved's upstream list,
 * else /etc/resolv.conf); null when neither does, then public resolvers are asked.
 */
export function dnsmasqConf(o: {
	address: string;
	names: readonly string[];
	resolvFile: string | null;
}): string {
	return [
		'# Written by ATC Server; changes here are replaced.',
		`interface=${VPN_INTERFACE}`,
		`listen-address=${o.address}`,
		'bind-interfaces',
		'except-interface=lo',
		'no-hosts',
		...(o.resolvFile
			? [`resolv-file=${o.resolvFile}`]
			: ['no-resolv', ...FALLBACK_SERVERS.map((s) => `server=${s}`)]),
		'cache-size=1000',
		...o.names.flatMap((n) => privateName(n, o)),
		''
	].join('\n');
}
