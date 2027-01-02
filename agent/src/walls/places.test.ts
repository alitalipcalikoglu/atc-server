import { expect, it } from 'vitest';
import { placesOf, type DockerView } from './places.ts';
import { wallScript } from './ruleset.ts';

const id = (c: string) => c.repeat(64);
type Container = DockerView['containers'][number];
const container = (
	name: string,
	networks: Record<string, { NetworkID: string; IPAddress?: string; GlobalIPv6Address?: string }>,
	o: { project?: string; mode?: string } = {}
): Container => ({
	Id: id(name[0] ?? 'x'),
	Names: [`/${name}`],
	Image: 'x',
	State: 'running',
	Status: 'Up',
	Created: 0,
	Labels: o.project ? { 'com.docker.compose.project': o.project } : {},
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
const shop = { kind: 'stack' as const, target: 'shop', allow: [] };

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
		accounts: [{ uid: 990, number: 0 }],
		bridges: [{ device: 'shop0', members: [{ address: '172.20.0.2', number: 0 }] }],
		allBridges: ['docker0', 'shop0'],
		resolvers: ['192.0.2.53'],
		free: 'system.slice/system-atcworker.slice'
	});
	const lines = text.split('\n').map((l) => l.trim());
	expect(lines.slice(0, 2)).toEqual(['table inet atc_walls {}', 'delete table inet atc_walls']);
	expect(lines).toContain('ip daddr { 10.0.0.0/8 } accept');
	expect(lines).toContain('ip daddr { 203.0.113.7 } meta l4proto { tcp, udp } th dport 443 accept');
	expect(lines).toContain(
		'ip6 daddr { 2001:db8:0:0:0:0:0:1 } meta l4proto { tcp, udp } th dport 443 accept'
	);
	expect(lines).toContain('iifname "shop0" goto bridge_0');
	const at = (l: string) => lines.indexOf(l);
	expect(at('meta skuid 990 goto app_0')).toBeGreaterThan(
		at('socket cgroupv2 level 2 "system.slice/system-atcworker.slice" accept')
	);
	// a container that is not known yet waits
	expect(lines[at('ip saddr { 172.20.0.2 } goto app_0') + 1]).toBe('drop');
});

it('takes the table away when nobody is held', () => {
	const none = { apps: [], accounts: [], bridges: [], allBridges: [], resolvers: [], free: null };
	expect(wallScript(none)).toBe('table inet atc_walls {}\ndelete table inet atc_walls\n');
});
