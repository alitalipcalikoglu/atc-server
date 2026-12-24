// Where an address is, for everything that counts or binds by address: a device on IPv6 has a whole
// /64 to itself and changes the rest of its address as it likes (and by itself, every day), so a
// limit by the full address is no limit there and a session bound to it would end every morning.
import { isIP } from 'node:net';

/**
 * The IPv4 address itself (also when written as IPv6), or the /64 of an IPv6 address as
 * `2001:db8:1:2::/64`. Anything that is no address comes back as it is.
 */
export function networkOf(address: string): string {
	let ip = address.trim().toLowerCase();
	if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) return ip.slice(7);
	const zone = ip.indexOf('%');
	if (zone >= 0) ip = ip.slice(0, zone);
	if (isIP(ip) !== 6) return ip;
	// an IPv4 tail stands for the last two of the eight groups
	const groups = (part: string): string[] =>
		part === '' ? [] : part.split(':').flatMap((g) => (g.includes('.') ? ['0', '0'] : [g]));
	const [head = '', tail] = ip.split('::');
	const first = groups(head);
	const last = tail === undefined ? [] : groups(tail);
	const all = [
		...first,
		...Array<string>(Math.max(0, 8 - first.length - last.length)).fill('0'),
		...last
	];
	return `${all
		.slice(0, 4)
		.map((g) => parseInt(g, 16).toString(16))
		.join(':')}::/64`;
}

/** Whether two addresses are the same place: the same IPv4 address or the same /64 of IPv6. */
export function sameNetwork(a: string, b: string): boolean {
	const [x, y] = [networkOf(a), networkOf(b)];
	return x === y && (isIP(x) === 4 || x.endsWith('::/64'));
}
