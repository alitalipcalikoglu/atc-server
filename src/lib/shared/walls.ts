// What an app may reach: the words the panel, the agent and the browser share. The rules themselves
// are made by the agent (agent/src/walls).

/** One allowed destination: a name, an address or a range, on one port or on all. */
export type Destination = { host: string; port: number | null };

/** An app on pm2 (by its account) or a stack of Docker (by its project). */
export const WALL_KINDS = ['app', 'stack'] as const;
export type WallKind = (typeof WALL_KINDS)[number];

export const MAX_DESTINATIONS = 200;
/** What one app is given of the services of this server, of each kind. */
export const MAX_NEAR = 200;

const V4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const NAME =
	/^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;

/** The eight groups of an IPv6 address; null when it is none. */
function groups(text: string): number[] | null {
	if (!/^[0-9a-f:]{2,39}$/i.test(text)) return null;
	const [first = '', second, ...more] = text.split('::');
	if (more.length) return null;
	const read = (half: string): number[] | null => {
		if (half === '') return [];
		const parts = half.split(':');
		return parts.every((p) => /^[0-9a-f]{1,4}$/i.test(p))
			? parts.map((p) => parseInt(p, 16))
			: null;
	};
	const [head, tail] = [read(first), second === undefined ? [] : read(second)];
	if (!head || !tail) return null;
	const gap = 8 - head.length - tail.length;
	if (second === undefined ? gap !== 0 : gap < 1) return null;
	return [...head, ...Array<number>(gap).fill(0), ...tail];
}

export type Range = { v6: boolean; base: bigint; bits: number };

/** An address or a range as numbers; null for anything else. Bits behind the prefix are dropped. */
export function parseRange(text: string): Range | null {
	const [address = '', prefix, ...rest] = text.split('/');
	if (rest.length || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) return null;
	const v4 = V4.test(address);
	const parts = v4 ? address.split('.').map(Number) : groups(address);
	if (!parts) return null;
	const size = v4 ? 32 : 128;
	const bits = prefix === undefined ? size : Number(prefix);
	if (bits > size) return null;
	const value = parts.reduce((sum, p) => (sum << (v4 ? 8n : 16n)) + BigInt(p), 0n);
	const free = BigInt(size - bits);
	return { v6: !v4, base: (value >> free) << free, bits };
}

/** The longest run of zeros of an IPv6 address as `::`, the way the kernel tells it. */
function shortened(address: string): string {
	const [longest = ''] = (address.match(/(?<![^:])0(?::0)+(?![^:])/g) ?? []).sort(
		(a, b) => b.length - a.length
	);
	if (!longest) return address;
	const at = `:${address}:`.indexOf(`:${longest}:`);
	const [before, after] = [address.slice(0, at), address.slice(at + longest.length)];
	return `${before.replace(/:$/, '')}::${after.replace(/^:/, '')}`;
}

/** The range as the rules and the panel write it. */
export function rangeText({ v6, base, bits }: Range): string {
	const count = v6 ? 8 : 4;
	const width = v6 ? 16n : 8n;
	const parts = Array.from({ length: count }, (_, i) =>
		((base >> (width * BigInt(count - 1 - i))) & ((1n << width) - 1n)).toString(v6 ? 16 : 10)
	);
	const address = v6 ? shortened(parts.join(':')) : parts.join('.');
	return bits === (v6 ? 128 : 32) ? address : `${address}/${bits}`;
}

/** Each range once and none that lies inside another: the kernel refuses a set with such. */
export function disjoint(ranges: readonly Range[]): Range[] {
	const out: Range[] = [];
	for (const r of [...ranges].sort((a, b) => a.bits - b.bits)) {
		const size = BigInt(r.v6 ? 128 : 32);
		const inside = out.some(
			(o) =>
				o.v6 === r.v6 && r.base >> (size - BigInt(o.bits)) === o.base >> (size - BigInt(o.bits))
		);
		if (!inside) out.push(r);
	}
	return out;
}

/** `api.example.com`, `203.0.113.7:443`, `10.0.0.0/8`, `[2001:db8::1]:443`; null when it is none. */
export function parseDestination(line: string): Destination | null {
	const text = line.trim().toLowerCase();
	const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(text);
	// an IPv6 address has colons of its own: with a port it stands in brackets
	const plain = text.split(':').length > 2 ? ['', text] : /^([^:]+)(?::(\d{1,5}))?$/.exec(text);
	const [, host = '', written] = bracketed ?? plain ?? [];
	const port = written === undefined ? null : Number(written);
	if (port !== null && (port < 1 || port > 65535)) return null;
	const range = parseRange(host);
	if (bracketed && !range?.v6) return null;
	if (range) return { host: rangeText(range), port };
	const name = host.replace(/\.$/, '');
	return NAME.test(name) ? { host: name, port } : null;
}

export const destinationText = ({ host, port }: Destination): string =>
	port === null ? host : host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
