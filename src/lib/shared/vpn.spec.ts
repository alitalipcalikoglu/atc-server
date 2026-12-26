import { describe, expect, it } from 'vitest';
import {
	clientConf,
	dnsmasqConf,
	hostAddress,
	hostCount,
	inSubnet,
	nextFreeAddress,
	parseDump,
	parseSubnet,
	serverConf,
	wgKey
} from './vpn.js';

const KEY = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=';
const PEER = {
	publicKey: 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=',
	presharedKey: KEY,
	address: '10.88.0.2'
};

describe('vpn subnet', () => {
	it('takes private /16 to /29 networks only', () => {
		expect(parseSubnet('10.88.0.0/24')).toEqual({ base: 0x0a580000, bits: 24 });
		expect(parseSubnet('192.168.50.0/24')).not.toBeNull();
		expect(parseSubnet('10.88.0.1/24')).toBeNull();
		expect(parseSubnet('8.8.8.0/24')).toBeNull();
		expect(parseSubnet('10.0.0.0/8')).toBeNull();
		expect(parseSubnet('10.88.0.0/30')).toBeNull();
	});

	it('counts and hands out addresses, the server keeping .1', () => {
		expect(hostCount('10.88.0.0/24')).toBe(254);
		expect(hostAddress('10.88.0.0/24', 1)).toBe('10.88.0.1');
		expect(nextFreeAddress('10.88.0.0/24', ['10.88.0.2', '10.88.0.4'])).toBe('10.88.0.3');
		expect(
			nextFreeAddress('10.88.0.0/29', [
				'10.88.0.2',
				'10.88.0.3',
				'10.88.0.4',
				'10.88.0.5',
				'10.88.0.6'
			])
		).toBeNull();
		expect(inSubnet('10.88.0.7', '10.88.0.0/24')).toBe(true);
		expect(inSubnet('10.89.0.7', '10.88.0.0/24')).toBe(false);
	});
});

describe('vpn config texts', () => {
	it('writes the server and device files', () => {
		const server = serverConf({
			privateKey: KEY,
			address: '10.88.0.1',
			subnet: '10.88.0.0/24',
			port: 51820,
			peers: [PEER]
		});
		expect(server).toContain('Address = 10.88.0.1/24');
		expect(server).toContain('AllowedIPs = 10.88.0.2/32');
		const device = clientConf({
			privateKey: KEY,
			address: '10.88.0.2',
			subnet: '10.88.0.0/24',
			dns: '10.88.0.1',
			serverPublicKey: PEER.publicKey,
			presharedKey: KEY,
			endpoint: 'vpn.example.com',
			port: 51820
		});
		// split tunnel: only the VPN subnet goes through the tunnel
		expect(device).toContain('AllowedIPs = 10.88.0.0/24');
		expect(device).toContain('DNS = 10.88.0.1');
		expect(device).toContain('Endpoint = vpn.example.com:51820');
		expect(
			clientConf({
				privateKey: KEY,
				address: '10.88.0.2',
				subnet: '10.88.0.0/24',
				dns: null,
				serverPublicKey: KEY,
				presharedKey: KEY,
				endpoint: '2001:db8::1',
				port: 1
			})
		).toContain('Endpoint = [2001:db8::1]:1');
		expect(wgKey.safeParse(KEY).success).toBe(true);
		expect(wgKey.safeParse('short=').success).toBe(false);
	});

	it('reads peers from wg show dump and drops the interface line', () => {
		const dump = [
			`${KEY}\tpublic\t51820\toff`,
			`${PEER.publicKey}\t(hidden)\t203.0.113.5:4000\t10.88.0.2/32\t1797660000\t1200\t3400\t25`,
			`${KEY}\t(hidden)\t(none)\t10.88.0.3/32\t0\t0\t0\toff`
		].join('\n');
		const peers = parseDump(dump);
		expect(peers).toEqual([
			{
				publicKey: PEER.publicKey,
				endpoint: '203.0.113.5:4000',
				latestHandshake: 1797660000,
				rx: 1200,
				tx: 3400
			},
			{ publicKey: KEY, endpoint: null, latestHandshake: 0, rx: 0, tx: 0 }
		]);
	});

	it('writes the private DNS file for the VPN address only', () => {
		const text = dnsmasqConf({
			address: '10.88.0.1',
			names: ['intra.example.com'],
			resolvFile: '/run/systemd/resolve/resolv.conf'
		});
		expect(text).toContain('listen-address=10.88.0.1');
		expect(text).toContain('address=/intra.example.com/10.88.0.1');
		// audit 2026-12-26: `shop.intra.example.com` on another server got this server's address too,
		// and a public IPv6 address of the name led past the VPN
		expect(text).toContain('local=/intra.example.com/');
		expect(text).toContain('server=/*.intra.example.com/#');
	});

	it('answers for the names below one only when a wildcard is among them', () => {
		const lines = (names: string[]) =>
			dnsmasqConf({ address: '10.88.0.1', names, resolvFile: null })
				.split('\n')
				.filter((l) => l.includes('/'));
		expect(lines(['*.x.test'])).toEqual(['address=/*.x.test/10.88.0.1', 'local=/*.x.test/']);
		expect(lines(['*.x.test', 'x.test'])).not.toContain('server=/*.x.test/#');
	});

	// regression: on a server without systemd-resolved dnsmasq was pointed at a missing file and
	// never started ("resolv-file is missing, cannot poll")
	it('reads the resolver list that exists, else asks public resolvers', () => {
		const at = (resolvFile: string | null) =>
			dnsmasqConf({ address: '10.88.0.1', names: [], resolvFile }).split('\n');
		expect(at('/etc/resolv.conf')).toContain('resolv-file=/etc/resolv.conf');
		const none = at(null);
		expect(none).toContain('no-resolv');
		expect(none).toContain('server=1.1.1.1');
		expect(none.some((l) => l.startsWith('resolv-file'))).toBe(false);
	});
});
