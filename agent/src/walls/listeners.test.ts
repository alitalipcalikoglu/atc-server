import { expect, it } from 'vitest';
import { closedTo, listenersIn, type Listener } from './listeners.ts';
import type { Published } from './places.ts';
import { portsIn } from './ports.ts';

const HEAD =
	'  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
const line = (local: string, st: string, uid: number) =>
	`   0: ${local} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000   ${uid}        0 1 1 0\n`;

it('reads who listens from what the kernel tells', () => {
	const four = HEAD + line('0100007F:0F3C', '0A', 499) + line('00000000:0FA2', '0A', 0);
	expect(listenersIn(four + line('0100007F:9999', '01', 1), 'tcp')).toEqual([
		{ v6: false, address: '127.0.0.1', port: 3900, proto: 'tcp', uid: 499 },
		{ v6: false, address: null, port: 4002, proto: 'tcp', uid: 0 }
	]);
	const six =
		HEAD +
		line('00000000000000000000000001000000:0016', '0A', 0) +
		line('0'.repeat(32) + ':0050', '0A', 33);
	expect(listenersIn(six, 'tcp').map((l) => [l.v6, l.address, l.port])).toEqual([
		[true, '::1', 22],
		[true, null, 80]
	]);
	// regression: an IPv4 address in the clothes of IPv6 was closed for IPv6, where nobody knocks
	const mapped =
		HEAD +
		line('0000000000000000FFFF00000100007F:0FA3', '0A', 7) +
		line('0000000000000000FFFF000000000000:0FA4', '0A', 7);
	expect(listenersIn(mapped, 'tcp').map((l) => [l.v6, l.address, l.port])).toEqual([
		[false, '127.0.0.1', 4003],
		[false, null, 4004]
	]);
	// the near end of a question is no service
	const udp = HEAD + line('0100007F:0035', '07', 0) + line('00000000:D431', '07', 5);
	expect(listenersIn(udp, 'udp').map((l) => l.port)).toEqual([53]);
});

const on = (
	uid: number,
	port: number,
	address: string | null = '127.0.0.1',
	v6 = false
): Listener => ({
	uid,
	port,
	address,
	v6,
	proto: 'tcp'
});
const container = (
	port: number,
	name: string,
	address: string | null = '127.0.0.1'
): Published => ({
	address,
	port,
	proto: 'tcp',
	container: name,
	project: undefined
});
const ports = (
	uid: number,
	l: Listener[],
	p: Published[] = [],
	given: { ports?: number[]; container?: string } = {}
) =>
	closedTo(uid, l, p, {
		ports: given.ports ?? [],
		isGiven: (x) => x.container === given.container
	}).map((c) => `${c.v6 ? 6 : 4} ${c.address ?? '*'} ${c.port}`);

it('closes what others listen on, and leaves an app its own', () => {
	expect(ports(501, [on(501, 4000), on(501, 4001, null), on(502, 4002), on(0, 3900)])).toEqual([
		'4 127.0.0.1 3900',
		'4 127.0.0.1 4002'
	]);
	expect(ports(501, [on(502, 4002)], [], { ports: [4002] })).toEqual([]);
});

it('takes one on every IPv6 address for IPv4 too, unless the app has the port there', () => {
	expect(ports(501, [on(502, 4002, null, true)])).toEqual(['4 * 4002', '6 * 4002']);
	expect(ports(501, [on(502, 4002, null, true), on(501, 4002)])).toEqual(['6 * 4002']);
});

it('closes the port of a container unless it was given, and none that is open to the world', () => {
	const docker = [container(5433, 'atc-db-shop'), container(587, 'mail', null)];
	// with or without a program of Docker behind the port
	const proxies = [on(0, 5433), on(0, 587, null), on(0, 587, null, true)];
	for (const l of [[], proxies]) {
		expect(ports(501, l, docker)).toEqual(['4 127.0.0.1 5433']);
		expect(ports(501, l, docker, { container: 'atc-db-shop' })).toEqual([]);
	}
});

// regression: a given or public port of a container opened the same number everywhere
it('opens the very place that was given, not its number', () => {
	const given = { container: 'atc-db-shop' };
	const docker = [container(5433, 'atc-db-shop', '10.0.0.1'), container(587, 'mail', null)];
	const others = [on(502, 5433), on(502, 587)];
	expect(ports(501, others, docker, given)).toEqual(['4 127.0.0.1 587', '4 127.0.0.1 5433']);
	// regression: of a port on IPv6 the two spellings were two places
	const six = [container(5434, 'atc-db-shop', '::1')];
	expect(ports(501, [on(0, 5434, '::1', true)], six, given)).toEqual([]);
	const udp = { ...on(502, 587, null), proto: 'udp' as const };
	expect(ports(501, [udp], docker, given)).toEqual(['4 * 587']);
});

it('finds the port of the bridge a container sits behind', () => {
	const inside = [
		{ ifindex: 1, ifname: 'lo', addr_info: [{ local: '127.0.0.1', scope: 'host' }] },
		{
			ifindex: 2,
			link_index: 35,
			ifname: 'eth0',
			addr_info: [
				{ local: '172.18.0.2', scope: 'global' },
				{ local: 'fe80::1', scope: 'link' }
			]
		}
	];
	const outside = [
		{ ifindex: 35, link_index: 2, ifname: 'veth35' },
		{ ifindex: 2, link_index: 35, ifname: 'eth0' }
	];
	expect(portsIn(inside, outside)).toEqual([{ port: 'veth35', addresses: ['172.18.0.2'] }]);
});
