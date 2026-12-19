// WireGuard pieces shared by the panel and the agent: IPv4 subnet arithmetic, the three config
// texts (the server's wg-quick file, a device's file), the
// `wg show dump` parser and the private DNS file. Pure: no I/O.
import { z } from 'zod';

export const VPN_INTERFACE = 'wg0';
export const VPN_DEFAULT_PORT = 51820;
export const VPN_DEFAULT_SUBNET = '10.88.0.0/24';
/** Most devices one server takes (also the size limit of the agent's op). */
export const VPN_MAX_DEVICES = 250;
/** A handshake newer than this means the device is connected (WireGuard re-keys every 2 minutes). */
export const VPN_CONNECTED_SECONDS = 180;

/** A WireGuard key: 32 bytes, base64 (the last character carries 4 bits, then "="). */
export const wgKey = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/);
export const ipv4 = z
	.string()
	.regex(/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/);
/** Private subnets only, /16 to /29: a VPN never takes a public range. */
export const vpnSubnet = z.string().refine((s) => parseSubnet(s) !== null);

export const ipToInt = (ip: string): number =>
	ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
export const intToIp = (n: number): string =>
	[n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

const PRIVATE = [
	['10.0.0.0', 8],
	['172.16.0.0', 12],
	['192.168.0.0', 16],
	['100.64.0.0', 10]
] as const;

/** `10.88.0.0/24` → network and prefix; null when not a private IPv4 network of /16 to /29. */
export function parseSubnet(cidr: string): { base: number; bits: number } | null {
	const m = /^([\d.]+)\/(\d{1,2})$/.exec(cidr.trim());
	if (!m?.[1] || !m[2] || !ipv4.safeParse(m[1]).success) return null;
	const bits = Number(m[2]);
	if (bits < 16 || bits > 29) return null;
	const base = ipToInt(m[1]);
	const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
	if ((base & mask) >>> 0 !== base) return null;
	const isPrivate = PRIVATE.some(([net, b]) => {
		const pm = (0xffffffff << (32 - b)) >>> 0;
		return (base & pm) >>> 0 === ipToInt(net) && bits >= b;
	});
	return isPrivate ? { base, bits } : null;
}

/** Usable host addresses of a subnet (network and broadcast left out). */
export const hostCount = (cidr: string): number => {
	const s = parseSubnet(cidr);
	return s ? 2 ** (32 - s.bits) - 2 : 0;
};

/** The n-th host address (1 = the server). */
export function hostAddress(cidr: string, n: number): string {
	const s = parseSubnet(cidr);
	if (!s || n < 1 || n > hostCount(cidr)) throw new Error(`no host ${n} in ${cidr}`);
	return intToIp(s.base + n);
}

export function inSubnet(ip: string, cidr: string): boolean {
	const s = parseSubnet(cidr);
	if (!s || !ipv4.safeParse(ip).success) return false;
	const mask = (0xffffffff << (32 - s.bits)) >>> 0;
	return (ipToInt(ip) & mask) >>> 0 === s.base;
}

/** The first free device address (the server keeps .1); null when the subnet is full. */
export function nextFreeAddress(cidr: string, used: readonly string[]): string | null {
	const taken = new Set(used);
	for (let n = 2; n <= Math.min(hostCount(cidr), VPN_MAX_DEVICES + 1); n++) {
		const ip = hostAddress(cidr, n);
		if (!taken.has(ip)) return ip;
	}
	return null;
}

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
		...o.names.map((n) => `address=/${n}/${o.address}`),
		''
	].join('\n');
}
