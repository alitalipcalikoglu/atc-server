// Whether a browser outside reaches this server: the address the setup names, and the firewall.

/** Networks that no address on the internet is in: private, carrier-grade NAT, link-local. */
export function isPrivateIpv4(ip) {
	const [a, b] = ip.split('.').map(Number);
	return (
		a === 10 ||
		a === 127 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254)
	);
}

/** Cards of containers, virtual machines and tunnels: nobody opens the panel there. */
const INNER = /^(docker|br-|veth|virbr|wg|tun|tap|cni|flannel)/;

/**
 * The address of this server: a public one of its network cards, or the first there is.
 * @param {NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]>} cards what `networkInterfaces()` gives
 */
export function primaryAddress(cards) {
	const found = Object.entries(cards)
		.filter(([name]) => !INNER.test(name))
		.flatMap(([, list]) => list ?? [])
		.filter((n) => n.family === 'IPv4' && !n.internal)
		.map((n) => n.address);
	return found.find((ip) => !isPrivateIpv4(ip)) ?? found[0] ?? '127.0.0.1';
}

const WEB = [80, 443];

/**
 * The web ports the firewall keeps closed, from `ufw status verbose` (in English); null when it is
 * off or not there. A port open to some addresses only counts as closed.
 */
export function closedWebPorts(status) {
	if (!/^Status: active$/m.test(status)) return null;
	if (/^Default: allow \(incoming\)/m.test(status)) return [];
	const open = new Set();
	for (const line of status.split('\n')) {
		const m = /^(.+?)\s+(?:ALLOW|LIMIT)(?: IN)?\s+Anywhere\b/.exec(line);
		if (!m || /\(v6\)/.test(m[1])) continue;
		if (m[1].trim() === 'Anywhere') return [];
		// "80,443/tcp (Nginx Full)", "80", "8000:9000/tcp"
		const spec = /(?:^|\s)([\d:,]+)(\/\w+)?(?=\s|$)/.exec(m[1].trim());
		if (!spec || (spec[2] && spec[2] !== '/tcp')) continue;
		for (const part of spec[1].split(',')) {
			const [from, to = from] = part.split(':').map(Number);
			for (const port of WEB) if (port >= from && port <= to) open.add(port);
		}
	}
	return WEB.filter((port) => !open.has(port));
}
