// The rules that hold an app to the destinations written for it, as one table of nftables that is
// the panel's own: neither ufw nor Docker writes there, and neither's reload takes it away. What the
// table drops is dropped, whatever the other tables say. Pure: what is known comes in, text goes out.
import { disjoint, parseRange, rangeText } from '../../../src/lib/shared/walls.ts';
import { EPHEMERAL, type Closed } from './listeners.ts';

export const TABLE = 'atc_walls';
/** The blocked destinations of an app are kept this long, so many of them. */
const SEEN = 'size 256; flags dynamic,timeout; timeout 1d;';

/** An allowed address or range, on one port or on all. */
export type Allowed = { address: string; port: number | null };
/** One app under rules. `number` names its chain and its sets; `allowed` null: it goes anywhere. */
export type Walled = { number: number; label: string; allowed: readonly Allowed[] | null };
/** What an app on the server itself may reach there; null: everything. */
export type Near = {
	closed: readonly Closed[];
	/** The addresses of containers it was given; the others are closed. */
	containers: readonly string[];
};
/** A bridge of Docker with at least one container under rules. */
export type WalledBridge = {
	device: string;
	/** The addresses of its running containers: under which app's rules, or none (`null`). */
	members: readonly { address: string; number: number | null }[];
};
/**
 * A bridge that an app under rules shares with others. Each container is held to its own address by
 * the port it sits behind, and one with `near` begins a conversation only with those.
 */
export type SharedBridge = {
	device: string;
	subnets: readonly string[];
	/** An app there is limited, whether or not one of its containers runs yet. */
	limited: boolean;
	members: readonly {
		port: string;
		number: number | null;
		addresses: readonly string[];
		near: readonly string[] | null;
		/** Those that never begin a conversation with it either: also what goes on with them ends. */
		apart: readonly string[];
	}[];
};
export type Walls = {
	apps: readonly Walled[];
	/** The accounts of apps that run on the server itself. */
	accounts: readonly { uid: number; number: number; near: Near | null }[];
	bridges: readonly WalledBridge[];
	/** Every bridge of Docker: what goes from one to another stays on the server. */
	allBridges: readonly string[];
	/** Bridges of somebody else that Docker's are not mistaken for (`br-lan`). */
	otherBridges: readonly string[];
	shared: readonly SharedBridge[];
	/** A table of the bridges was set before, and goes when none is needed. */
	hadShared: boolean;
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

/** Keeps what is refused in the sets `<name>4_<n>` and `<name>6_<n>`. */
const note = (name: string, number: number): string[] =>
	['ip', 'ip6'].map(
		(family, i) =>
			`meta l4proto { tcp, udp } update @${name}${i ? 6 : 4}_${number} { ${family} daddr . meta l4proto . th dport }`
	);
const noteSets = (name: string, number: number): string[] =>
	['ipv4_addr', 'ipv6_addr'].map(
		(type, i) =>
			`	set ${name}${i ? 6 : 4}_${number} { type ${type} . inet_proto . inet_service; ${SEEN} }`
	);
const REFUSE = [
	'meta l4proto tcp reject with tcp reset',
	'reject with icmpx type admin-prohibited'
];

function appChain(app: Walled & { allowed: readonly Allowed[] }, resolvers: readonly string[]) {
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
		...note('seen', app.number),
		...REFUSE
	];
}

/** What an app reaches on the addresses of the server itself: all but what is closed to it. */
function nearChain(number: number, closed: readonly Closed[]): string[] {
	const on = (v6: boolean, proto: Closed['proto']): string[] => {
		const own = closed.filter((c) => c.v6 === v6 && c.proto === proto);
		const everywhere = own.filter((c) => c.address === null).map((c) => c.port);
		const one = own.flatMap((c) => (c.address === null ? [] : [`${c.address} . ${c.port}`]));
		return [
			...(everywhere.length
				? [
						`meta nfproto ${v6 ? 'ipv6' : 'ipv4'} ${proto} dport ${list(everywhere.map(String))} goto closed_${number}`
					]
				: []),
			...(one.length
				? [`${v6 ? 'ip6' : 'ip'} daddr . ${proto} dport ${list(one)} goto closed_${number}`]
				: [])
		];
	};
	return [
		// names, and the sites of this server, which are open to the whole world
		'meta l4proto { tcp, udp } th dport 53 accept',
		'tcp dport { 80, 443 } accept',
		...on(false, 'tcp'),
		...on(true, 'tcp'),
		...on(false, 'udp'),
		...on(true, 'udp')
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

/** IPv4, IPv6 and ARP of a port with other addresses than its container's own. */
function heldToAddress(port: string, addresses: readonly string[]): string[] {
	const at = `iifname ${JSON.stringify(port)}`;
	const v4 = addresses.filter((a) => !a.includes(':'));
	const v6 = addresses.filter((a) => a.includes(':'));
	return [
		`${at} ip saddr != ${list(['0.0.0.0', ...v4])} drop`,
		`${at} arp saddr ip != ${list(['0.0.0.0', ...v4])} drop`,
		// its own address of the link, which every IPv6 device has, and none while it looks for one
		`${at} ip6 saddr != ${list(['::', 'fe80::/10', ...v6])} drop`
	];
}

/** TCP that begins a conversation: what answers one is free. */
const BEGINS = 'tcp flags & (syn | ack) == syn';
/** UDP to a service, as far as its port tells. */
const UDP_ASKS = `udp dport < ${EPHEMERAL}`;
/** Who asked a container under rules over UDP, as its answer will look: a port alone tells nothing. */
const ASKED = ['ipv4_addr', 'ipv6_addr'].map(
	(type, i) =>
		`	set asked${i ? 6 : 4} { type ${type} . inet_service . ${type} . inet_service; size 65536; flags dynamic,timeout; timeout 2m; }`
);
const UDP_ANSWERS = [
	'ip saddr . udp sport . ip daddr . udp dport @asked4 accept',
	'ip6 saddr . udp sport . ip6 daddr . udp dport @asked6 accept'
];
/** After the rules: a question that was refused is none. */
const noteAsked = (addresses: readonly string[]): string[] =>
	chain('asked', [
		'type filter hook prerouting priority -299; policy accept;',
		...matchAddresses(
			'daddr',
			addresses.filter((a) => !a.includes(':')),
			'update @asked4 { ip daddr . udp dport . ip saddr . udp sport }'
		),
		...matchAddresses(
			'daddr',
			addresses.filter((a) => a.includes(':')),
			'update @asked6 { ip6 daddr . udp dport . ip6 saddr . udp sport }'
		)
	]);

/** Nobody begins from a port nobody knows: a container that starts waits for the next look. */
function unknownWaits({ device, subnets, members }: SharedBridge): string[] {
	const known = members.length
		? ` iifname != ${list(members.map((m) => JSON.stringify(m.port)))}`
		: '';
	return [BEGINS, UDP_ASKS].flatMap((what) =>
		matchAddresses('daddr', subnets, `${what} drop`).map(
			(l) => `meta ibrname ${JSON.stringify(device)}${known} ${l}`
		)
	);
}

/**
 * The table of the bridges: what goes from one container to another on the same network never
 * passes the rules of the server. A container not known yet waits there as well.
 */
function bridgeTable(shared: readonly SharedBridge[]): string[] {
	const near = [
		...new Set(shared.flatMap((b) => b.members.flatMap((m) => (m.near ? [m.number!] : []))))
	].sort((a, b) => a - b);
	const held = shared.flatMap((b) => b.members.flatMap((m) => (m.near ? m.addresses : [])));
	return [
		`table bridge ${TABLE} {`,
		...(held.length ? ASKED : []),
		...near.flatMap((n) => [
			...noteSets('near', n),
			...chain(`closed_${n}`, [
				...note('near', n),
				'meta l4proto tcp reject with tcp reset',
				'drop'
			]),
			...chain(`near_${n}`, [
				`${BEGINS} goto closed_${n}`,
				...UDP_ANSWERS,
				`meta l4proto udp goto closed_${n}`
			])
		]),
		...chain('between', [
			'type filter hook prerouting priority -300; policy accept;',
			...shared.flatMap((b) => [
				...b.members.flatMap((m) => [
					...(m.number === null ? [] : heldToAddress(m.port, m.addresses)),
					...(m.near
						? [
								...matchAddresses('daddr', m.near, 'accept'),
								...matchAddresses('daddr', m.apart, `meta l4proto tcp goto closed_${m.number}`),
								...matchAddresses('daddr', b.subnets, `goto near_${m.number}`)
							].map((l) => `iifname ${JSON.stringify(m.port)} ${l}`)
						: [])
				]),
				...(b.limited ? unknownWaits(b) : [])
			])
		]),
		...(held.length ? noteAsked(held) : []),
		'}'
	];
}

/** Input for `nft -f`: the table as a whole, in one step. Without apps under rules, its end. */
export function wallScript(w: Walls): string {
	const between = [
		...(w.hadShared || w.shared.length
			? [`table bridge ${TABLE} {}`, `delete table bridge ${TABLE}`]
			: []),
		...(w.shared.length ? bridgeTable(w.shared) : [])
	];
	const head = [`table inet ${TABLE} {}`, `delete table inet ${TABLE}`];
	if (!w.apps.length) return [...between, ...head, ''].join('\n');
	const bridges = list(w.allBridges.map((b) => JSON.stringify(b)));
	const own = w.allBridges.length ? bridges : '';
	const held = new Set(w.bridges.map((b) => b.device));
	const passes = [...w.allBridges, ...w.otherBridges].filter((b) => !held.has(b));
	return [
		...between,
		...head,
		`table inet ${TABLE} {`,
		...w.apps.flatMap(({ allowed, ...a }) =>
			allowed === null
				? []
				: [
						`	# ${a.label}`,
						...noteSets('seen', a.number),
						...chain(`app_${a.number}`, appChain({ ...a, allowed }, w.resolvers))
					]
		),
		...w.accounts.flatMap(({ number, near }) =>
			near === null
				? []
				: [
						...noteSets('near', number),
						...chain(`closed_${number}`, [...note('near', number), ...REFUSE]),
						...chain(`near_${number}`, nearChain(number, near.closed)),
						...chain(`inside_${number}`, [
							...matchAddresses('daddr', near.containers, 'accept'),
							`goto closed_${number}`
						])
					]
		),
		// before the addresses are rewritten for a published port: 127.0.0.1 is still 127.0.0.1 here
		...chain('leaving', [
			'type filter hook output priority -160; policy accept;',
			'ct direction reply accept',
			// the steps of a deploy too: they are the app's own code
			...w.accounts.flatMap(({ uid, number, near }) =>
				near === null
					? []
					: [
							`oifname "lo" meta skuid ${uid} goto near_${number}`,
							...(own ? [`oifname ${own} meta skuid ${uid} goto inside_${number}`] : [])
						]
			),
			'oifname "lo" accept',
			...(own ? [`oifname ${own} accept`] : []),
			...(w.free
				? [`socket cgroupv2 level ${w.free.split('/').length} ${JSON.stringify(w.free)} accept`]
				: []),
			...w.accounts
				.filter((a) => w.apps.some((x) => x.number === a.number && x.allowed !== null))
				.map((a) => `meta skuid ${a.uid} goto app_${a.number}`)
		]),
		...w.bridges.flatMap((b, i) => bridgeChain(b, i, own)),
		...chain('passing', [
			'type filter hook forward priority -10; policy accept;',
			...w.bridges.map((b, i) => `iifname ${JSON.stringify(b.device)} goto bridge_${i}`),
			// a network Docker made a moment ago may be that of an app under rules: it waits as well
			...(w.bridges.length
				? [
						...(passes.length
							? [`iifname ${list(passes.map((b) => JSON.stringify(b)))} accept`]
							: []),
						'iifname "br-*" drop'
					]
				: [])
		]),
		'}',
		''
	].join('\n');
}
