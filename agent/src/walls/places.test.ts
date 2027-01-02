import { expect, it } from 'vitest';
import { behindPorts, placesOf, type DockerView } from './places.ts';
import { wallScript, type Walls } from './ruleset.ts';

const id = (c: string) => c.repeat(64);
type Container = DockerView['containers'][number];
const container = (
	name: string,
	networks: Record<string, { NetworkID: string; IPAddress?: string; GlobalIPv6Address?: string }>,
	o: { project?: string; mode?: string; database?: boolean } = {}
): Container => ({
	Id: id(name[0] ?? 'x'),
	Names: [`/${name}`],
	Image: 'x',
	State: 'running',
	Status: 'Up',
	Created: 0,
	Labels: {
		...(o.project ? { 'com.docker.compose.project': o.project } : {}),
		...(o.database ? { 'atc.database': name } : {})
	},
	HostConfig: { NetworkMode: o.mode ?? 'atc' },
	NetworkSettings: { Networks: networks }
});
const networks: DockerView['networks'] = [
	{ Id: id('a'), Name: 'atc', Driver: 'bridge' },
	{ Id: id('b'), Name: 'bridge', Driver: 'bridge' },
	{
		Id: id('c'),
		Name: 'shop_default',
		Driver: 'bridge',
		Options: { 'com.docker.network.bridge.name': 'shop0' }
	},
	{ Id: id('d'), Name: 'lan', Driver: 'macvlan' },
	{ Id: id('e'), Name: 'host', Driver: 'host' }
];
const shop = { kind: 'stack' as const, target: 'shop', allow: [], near: null };

it('finds the bridges of a stack with everybody on them', () => {
	const p = placesOf(
		{
			networks,
			containers: [
				container(
					'web',
					{
						atc: { NetworkID: id('a'), IPAddress: '172.18.0.2' },
						shop_default: {
							NetworkID: id('c'),
							IPAddress: '172.20.0.2',
							GlobalIPv6Address: 'fd00::2'
						}
					},
					{ project: 'shop' }
				),
				container('db', { atc: { NetworkID: id('a'), IPAddress: '172.18.0.3' } }),
				container('other', { bridge: { NetworkID: id('b'), IPAddress: '172.17.0.2' } })
			]
		},
		[shop]
	);
	expect(p.bridges).toEqual([
		{
			device: `br-${'a'.repeat(12)}`,
			members: [
				{ address: '172.18.0.2', number: 0 },
				{ address: '172.18.0.3', number: null }
			]
		},
		{
			device: 'shop0',
			members: [
				{ address: '172.20.0.2', number: 0 },
				{ address: 'fd00::2', number: 0 }
			]
		}
	]);
	expect(p.allBridges).toEqual([`br-${'a'.repeat(12)}`, 'docker0', 'shop0']);
	expect(p.problems).toEqual([]);
});

it('tells which containers cannot be held', () => {
	const project = { project: 'shop' };
	const p = placesOf(
		{
			networks,
			containers: [
				container('host', {}, { ...project, mode: 'host' }),
				container('guest', {}, { ...project, mode: `container:${id('z')}` }),
				container('zed', { atc: { NetworkID: id('a'), IPAddress: '172.18.0.9' } }),
				container('lan', { lan: { NetworkID: id('d'), IPAddress: '192.0.2.9' } }, project)
			]
		},
		[shop]
	);
	expect(p.problems.map((x) => [x.container, x.reason])).toEqual([
		['host', 'host'],
		['guest', 'shared'],
		['lan', 'driver']
	]);
});

it('writes one table in one step; the free group stands before the accounts', () => {
	const text = wallScript({
		apps: [
			{
				number: 0,
				label: 'app app-shop',
				allowed: [
					{ address: '203.0.113.7', port: 443 },
					{ address: '10.0.0.0/8', port: null },
					{ address: '10.1.0.0/16', port: null },
					{ address: '2001:db8::1', port: 443 }
				]
			}
		],
		accounts: [{ uid: 990, number: 0, near: null }],
		bridges: [{ device: 'shop0', members: [{ address: '172.20.0.2', number: 0 }] }],
		allBridges: ['docker0', 'shop0'],
		otherBridges: ['br-lan'],
		shared: [],
		hadShared: false,
		resolvers: ['192.0.2.53'],
		free: 'system.slice/system-atcworker.slice'
	});
	const lines = text.split('\n').map((l) => l.trim());
	expect(lines.slice(0, 2)).toEqual(['table inet atc_walls {}', 'delete table inet atc_walls']);
	expect(lines).toContain('ip daddr { 10.0.0.0/8 } accept');
	expect(lines).toContain('ip daddr { 203.0.113.7 } meta l4proto { tcp, udp } th dport 443 accept');
	expect(lines).toContain(
		'ip6 daddr { 2001:db8::1 } meta l4proto { tcp, udp } th dport 443 accept'
	);
	expect(lines).toContain('iifname "shop0" goto bridge_0');
	const at = (l: string) => lines.indexOf(l);
	expect(at('meta skuid 990 goto app_0')).toBeGreaterThan(
		at('socket cgroupv2 level 2 "system.slice/system-atcworker.slice" accept')
	);
	// a container that is not known yet waits
	expect(lines[at('ip saddr { 172.20.0.2 } goto app_0') + 1]).toBe('drop');
});

const NONE: Walls = {
	apps: [],
	accounts: [],
	bridges: [],
	allBridges: [],
	otherBridges: [],
	shared: [],
	hadShared: false,
	resolvers: [],
	free: null
};

it('takes the tables away when nobody is held', () => {
	const inet = 'table inet atc_walls {}\ndelete table inet atc_walls\n';
	expect(wallScript(NONE)).toBe(inet);
	expect(wallScript({ ...NONE, hadShared: true })).toBe(
		`table bridge atc_walls {}\ndelete table bridge atc_walls\n${inet}`
	);
});

// regression: a stack that came back with a network of its own was free until the agent had seen it
it('a network Docker has just made waits while a stack is held; that of others passes', () => {
	const p = placesOf(
		{
			networks: [
				{ ...networks[2]!, Labels: { 'com.docker.compose.project': 'shop' } },
				networks[1]!
			],
			containers: [
				{
					...container('web', { shop_default: null as never }, { project: 'shop' }),
					State: 'exited'
				}
			]
		},
		[shop]
	);
	// its containers are down: the bridge is held all the same
	expect(p.bridges).toEqual([{ device: 'shop0', members: [] }]);
	const lines = wallScript({
		...NONE,
		...p,
		apps: [{ number: 0, label: 'x', allowed: [] }],
		otherBridges: ['br-lan']
	})
		.split('\n')
		.map((l) => l.trim());
	const at = lines.indexOf('iifname { "docker0", "br-lan" } accept');
	expect(lines.slice(at - 1, at + 2)).toEqual([
		'iifname "shop0" goto bridge_0',
		'iifname { "docker0", "br-lan" } accept',
		'iifname "br-*" drop'
	]);
});

// regression: with a neighbour's address in its packets a held container passed as the neighbour
it('holds each container of a shared network to its address, and to what it was given there', () => {
	const near = { ports: [], containers: ['db'], stacks: [] };
	const atc = {
		...networks[0]!,
		IPAM: { Config: [{ Subnet: '172.18.0.0/16', Gateway: '172.18.0.1' }] }
	};
	const on = (n: number) => ({ atc: { NetworkID: id('a'), IPAddress: `172.18.0.${n}` } });
	const view = {
		networks: [atc],
		containers: [
			container('web', on(2), { project: 'shop' }),
			container('db', on(3)),
			container('other', on(4))
		]
	};
	const ports = new Map(
		[2, 3, 4].map((n, i) => [
			view.containers[i]!.Id,
			[{ port: `veth${n}`, addresses: [`172.18.0.${n}`] }]
		])
	);
	const targets = [{ ...shop, allow: null, near }];
	expect(behindPorts(view, targets)).toHaveLength(3);
	const p = placesOf(view, targets, ports);
	expect(p.bridges).toEqual([]);
	const text = wallScript({ ...NONE, ...p, apps: [{ number: 0, label: 'x', allowed: null }] });
	const lines = text.split('\n').map((l) => l.trim());
	for (const line of [
		'iifname "veth2" ip saddr != { 0.0.0.0, 172.18.0.2 } drop',
		'iifname "veth2" arp saddr ip != { 0.0.0.0, 172.18.0.2 } drop',
		'iifname "veth2" ip daddr { 172.18.0.1, 172.18.0.2, 172.18.0.3 } accept',
		'iifname "veth2" ip daddr { 172.18.0.0/16 } goto near_0',
		`meta ibrname "br-${'a'.repeat(12)}" iifname != { "veth2", "veth3", "veth4" } ip daddr { 172.18.0.0/16 } tcp flags & (syn | ack) == syn drop`,
		// a resolver answers who asked it, and nobody else from the port of its choice
		'ip daddr { 172.18.0.2 } update @asked4 { ip daddr . udp dport . ip saddr . udp sport }',
		'ip saddr . udp sport . ip daddr . udp dport @asked4 accept'
	])
		expect(lines).toContain(line);
	// nobody else is held, and where the app may go outside is not touched
	expect(text).not.toContain('iifname "veth3"');
	expect(text).not.toContain('chain app_0');
});

// regression: the drop hung on a known member, so the first container of a limited stack was free
// until the next look; and what it had begun by then with a database it was not given went on
it('a limited stack waits before any of it is known, and ends what it should not have begun', () => {
	const atc = { ...networks[0]!, IPAM: { Config: [{ Subnet: '172.18.0.0/16' }] } };
	const on = (n: number) => ({ atc: { NetworkID: id('a'), IPAddress: `172.18.0.${n}` } });
	const view = {
		networks: [atc],
		containers: [
			container('web', on(2), { project: 'shop' }),
			container('db', on(3), { database: true }),
			container('other', on(4))
		]
	};
	const near = { ports: [], containers: [], stacks: [] };
	const made = (ports: Map<string, { port: string; addresses: string[] }[]>) =>
		wallScript({
			...NONE,
			...placesOf(view, [{ ...shop, allow: null, near }], ports),
			apps: [{ number: 0, label: 'x', allowed: null }]
		})
			.split('\n')
			.map((l) => l.trim());
	const waits = `meta ibrname "br-${'a'.repeat(12)}" ip daddr { 172.18.0.0/16 }`;
	expect(made(new Map())).toEqual(
		expect.arrayContaining([
			`${waits} tcp flags & (syn | ack) == syn drop`,
			`${waits} udp dport < 32768 drop`
		])
	);
	const known = made(
		new Map(
			[2, 3, 4].map((n, i) => [
				view.containers[i]!.Id,
				[{ port: `veth${n}`, addresses: [`172.18.0.${n}`] }]
			])
		)
	);
	// the other one may have begun it, and its answers are free
	expect(known).toContain('iifname "veth2" ip daddr { 172.18.0.3 } meta l4proto tcp goto closed_0');
});
