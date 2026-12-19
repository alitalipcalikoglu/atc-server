import { describe, expect, it } from 'vitest';
import { taggedRuleArgs } from '../os/ufw.ts';
import { exec } from '../exec.ts';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	dockerGuardArgs,
	firstExisting,
	syncArgs,
	taggedDockerRules,
	vpnFirewallRules,
	VPN_TAG,
	portPacketCount
} from './vpn.ts';

const KEY = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=';
const base = {
	enabled: true,
	privateKey: KEY,
	address: '10.88.0.1',
	subnet: '10.88.0.0/24',
	port: 51820,
	peers: [],
	dns: { enabled: true, names: [] }
};

describe('vpn guards', () => {
	it('lets wg0 in ahead of the deny that closes a VPN-only port for everyone else', () => {
		const rules = vpnFirewallRules({
			...base,
			guards: [
				{ port: 3001, proto: 'tcp', via: 'host' },
				{ port: 8080, proto: 'tcp', via: 'docker' }
			]
		});
		expect(rules).toEqual([
			{ action: 'allow', port: 3001, proto: 'tcp', iface: 'wg0', first: true },
			{ action: 'deny', port: 3001, proto: 'tcp', first: true },
			{ action: 'allow', port: 51820, proto: 'udp' },
			{ action: 'allow', port: 53, proto: 'any', iface: 'wg0' }
		]);
		// the VPN off: the guards stay, the VPN's own port closes
		expect(
			vpnFirewallRules({
				...base,
				enabled: false,
				guards: [{ port: 3001, proto: 'tcp', via: 'host' }]
			})
		).toHaveLength(2);
		expect(taggedRuleArgs(rules[0]!, VPN_TAG, true)).toEqual(
			'insert 1 allow in on wg0 to any port 3001 proto tcp comment atc-vpn'.split(' ')
		);
		expect(taggedRuleArgs(rules[2]!, VPN_TAG, false)).toEqual([
			'allow',
			'51820/udp',
			'comment',
			'atc-vpn'
		]);
	});

	it('drops published container ports outside wg0 and finds its own rules again', () => {
		const add = dockerGuardArgs({ port: 8080, proto: 'tcp', via: 'docker' }, '-I');
		expect(add.join(' ')).toBe(
			'-I DOCKER-USER ! -i wg0 -p tcp -m conntrack --ctorigdstport 8080 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP'
		);
		const listing = [
			'-N DOCKER-USER',
			'-A DOCKER-USER ! -i wg0 -p tcp -m conntrack --ctorigdstport 8080 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP',
			'-A DOCKER-USER -j RETURN'
		].join('\n');
		expect(taggedDockerRules(listing)).toEqual([['-D', ...add.slice(1)]]);
	});
});

describe('wg syncconf', () => {
	// regression: `wg syncconf wg0 /dev/stdin` exited with 1 on every device change, because a
	// child's stdin from Node is a socket that cannot be opened as /dev/stdin
	it('reads the stripped file through a pipe, never /dev/stdin', async () => {
		const args = syncArgs('wg0');
		expect(args.join(' ')).not.toContain('/dev/stdin');
		expect(args.at(-1)).toBe('wg0');
		// the same shell shape with stand-ins for wg and wg-quick
		const script = args[1]!.replace('wg syncconf "$1"', 'cat').replace('wg-quick strip', 'echo');
		const r = await exec('bash', ['-c', script, 'atc-vpn', 'wg0']);
		expect(r.stdout.trim()).toBe('wg0');
	});
});

// regression: dnsmasq was given systemd-resolved's list on a server without it and never started
it('picks the resolver list that exists; a dangling link does not count', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-resolv-'));
	const dangling = join(dir, 'resolved');
	symlinkSync(join(dir, 'missing'), dangling);
	const etc = join(dir, 'resolv.conf');
	writeFileSync(etc, 'nameserver 192.0.2.1\n');
	expect(await firstExisting([dangling, etc])).toBe(etc);
	expect(await firstExisting([dangling])).toBeNull();
});

describe('vpn port packets', () => {
	// a phone that never connected: the panel tells whether its packets reach the server at all
	it('counts the packets ufw let in on the VPN port', () => {
		const listing = [
			'Chain ufw-user-input (1 references)',
			'    pkts      bytes target     prot opt in     out     source               destination',
			'      12      1776 ACCEPT     udp  --  *      *       0.0.0.0/0            0.0.0.0/0            udp dpt:51820',
			'       3       180 ACCEPT     tcp  --  *      *       0.0.0.0/0            0.0.0.0/0            tcp dpt:22',
			'       5       300 ACCEPT     udp  --  *      *       0.0.0.0/0            0.0.0.0/0            udp dpt:518200'
		].join('\n');
		expect(portPacketCount(listing, 51820)).toBe(12);
		expect(portPacketCount(listing, 53)).toBe(0);
	});
});
