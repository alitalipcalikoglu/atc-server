// The rules that hold an app to the destinations written for it, as one table of nftables that is
// the panel's own: neither ufw nor Docker writes there, and neither's reload takes it away. What the
// table drops is dropped, whatever the other tables say. Pure: what is known comes in, text goes out.
import { disjoint, parseRange, rangeText } from '../../../src/lib/shared/walls.ts';

export const TABLE = 'atc_walls';
/** The blocked destinations of an app are kept this long, so many of them. */
const SEEN = 'size 256; flags dynamic,timeout; timeout 1d;';

/** An allowed address or range, on one port or on all. */
export type Allowed = { address: string; port: number | null };
/** One app under rules. `number` names its chain and its sets. */
export type Walled = { number: number; label: string; allowed: readonly Allowed[] };
/** A bridge of Docker with at least one container under rules. */
export type WalledBridge = {
	device: string;
	/** The addresses of its running containers: under which app's rules, or none (`null`). */
	members: readonly { address: string; number: number | null }[];
};
export type Walls = {
	apps: readonly Walled[];
	/** The accounts of apps that run on the server itself. */
	accounts: readonly { uid: number; number: number }[];
	bridges: readonly WalledBridge[];
	/** Every bridge of Docker: what goes from one to another stays on the server. */
	allBridges: readonly string[];
	/** The name servers an app may ask. */
	resolvers: readonly string[];
	/** The control group of background work (path below the root), whose processes are free. */
	free: string | null;
};

const list = (items: readonly string[]): string => `{ ${items.join(', ')} }`;

/** `ip daddr { … }` and `ip6 daddr { … }` for these addresses, each followed by `then`. */
function matchAddresses(side: 'saddr' | 'daddr', texts: readonly string[], then: string): string[] {
	const ranges = disjoint(texts.flatMap((t) => parseRange(t) ?? []));
	return [false, true].flatMap((v6) => {
		const own = ranges.filter((r) => r.v6 === v6).map(rangeText);
		return own.length ? [`${v6 ? 'ip6' : 'ip'} ${side} ${list(own)} ${then}`] : [];
	});
}

const portMatch = (port: number): string => `meta l4proto { tcp, udp } th dport ${port}`;

function appChain(app: Walled, resolvers: readonly string[]): string[] {
	const everywhere = app.allowed.filter((a) => a.port === null).map((a) => a.address);
	const ports = [...new Set(app.allowed.flatMap((a) => a.port ?? []))].sort((a, b) => a - b);
	return [
		...matchAddresses('daddr', resolvers, `${portMatch(53)} accept`),
		...matchAddresses('daddr', everywhere, 'accept'),
		...ports.flatMap((port) =>
			matchAddresses(
				'daddr',
				app.allowed.filter((a) => a.port === port).map((a) => a.address),
				`${portMatch(port)} accept`
			)
		),
		// what IPv6 itself needs to find a neighbour and its router
		'icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert, nd-router-solicit, nd-router-advert } accept',
		`meta l4proto { tcp, udp } update @seen4_${app.number} { ip daddr . meta l4proto . th dport }`,
		`meta l4proto { tcp, udp } update @seen6_${app.number} { ip6 daddr . meta l4proto . th dport }`,
		'meta l4proto tcp reject with tcp reset',
		'reject with icmpx type admin-prohibited'
	];
}

const chain = (name: string, lines: readonly string[]): string[] => [
	`	chain ${name} {`,
	...lines.map((l) => `		${l}`),
	'	}'
];

/**
 * A bridge with a container under rules knows all its containers. One it does not know yet, started
 * a moment ago, waits: its packets are dropped until the next look has found out whose it is, so no
 * start is a gap. What answers a visitor is free, and so is what stays on the server.
 */
function bridgeChain(b: WalledBridge, index: number, own: string): string[] {
	const under = [...new Set(b.members.flatMap((m) => m.number ?? []))].sort((x, y) => x - y);
	const at = (number: number | null) =>
		b.members.filter((m) => m.number === number).map((m) => m.address);
	return chain(`bridge_${index}`, [
		...(own ? [`oifname ${own} accept`] : []),
		'ct direction reply accept',
		...under.flatMap((n) => matchAddresses('saddr', at(n), `goto app_${n}`)),
		...matchAddresses('saddr', at(null), 'accept'),
		'drop'
	]);
}

/** Input for `nft -f`: the table as a whole, in one step. Without apps under rules, its end. */
export function wallScript(w: Walls): string {
	const head = [`table inet ${TABLE} {}`, `delete table inet ${TABLE}`];
	if (!w.apps.length) return [...head, ''].join('\n');
	const bridges = list(w.allBridges.map((b) => JSON.stringify(b)));
	const own = w.allBridges.length ? bridges : '';
	return [
		...head,
		`table inet ${TABLE} {`,
		...w.apps.flatMap((a) => [
			`	# ${a.label}`,
			`	set seen4_${a.number} { type ipv4_addr . inet_proto . inet_service; ${SEEN} }`,
			`	set seen6_${a.number} { type ipv6_addr . inet_proto . inet_service; ${SEEN} }`,
			...chain(`app_${a.number}`, appChain(a, w.resolvers))
		]),
		// before the addresses are rewritten for a published port: 127.0.0.1 is still 127.0.0.1 here
		...chain('leaving', [
			'type filter hook output priority -160; policy accept;',
			'oifname "lo" accept',
			...(own ? [`oifname ${own} accept`] : []),
			'ct direction reply accept',
			...(w.free
				? [`socket cgroupv2 level ${w.free.split('/').length} ${JSON.stringify(w.free)} accept`]
				: []),
			...w.accounts.map((a) => `meta skuid ${a.uid} goto app_${a.number}`)
		]),
		...w.bridges.flatMap((b, i) => bridgeChain(b, i, own)),
		...chain('passing', [
			'type filter hook forward priority -10; policy accept;',
			...w.bridges.map((b, i) => `iifname ${JSON.stringify(b.device)} goto bridge_${i}`)
		]),
		'}',
		''
	].join('\n');
}
