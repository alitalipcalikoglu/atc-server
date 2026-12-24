// IPv4 and subnet arithmetic of the VPN, and its fixed numbers. Pure and without the schema
// library: the pages use it too, and what they import is sent to the browser (audit 2026-12-23:
// one address check brought the whole schema library into every page that shows a site).

export const VPN_INTERFACE = 'wg0';
export const VPN_DEFAULT_PORT = 51820;
export const VPN_DEFAULT_SUBNET = '10.88.0.0/24';
/** Most devices one server takes (also the size limit of the agent's op). */
export const VPN_MAX_DEVICES = 250;
/** A handshake newer than this means the device is connected (WireGuard re-keys every 2 minutes). */
export const VPN_CONNECTED_SECONDS = 180;

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
export const isIpv4 = (text: string): boolean => IPV4.test(text);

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
	if (!m?.[1] || !m[2] || !isIpv4(m[1])) return null;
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
	if (!s || !isIpv4(ip)) return false;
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
