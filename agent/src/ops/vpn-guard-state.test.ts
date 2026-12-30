// regression: "is the port closed" was answered by looking for one IPv4 rule of Docker's chain.
// The chains below are as `iptables -S` gave them on a server with both kinds of guard.
import { describe, expect, it } from 'vitest';
import { dockerGuardRules } from './vpn-guards.ts';
import { guardState, type PortGuard } from './vpn-guard-state.ts';

const one: PortGuard = { port: 18091, proto: 'tcp', devices: ['10.88.0.3'] };
const all: PortGuard = { port: 9099, proto: 'tcp', devices: null };
const HOST = `-N ufw-user-input
-A ufw-user-input -s 10.88.0.3/32 -i wg0 -p tcp -m tcp --dport 18091 -j ACCEPT
-A ufw-user-input -p tcp -m tcp --dport 18091 -j DROP
-A ufw-user-input -i wg0 -p tcp -m tcp --dport 9099 -j ACCEPT
-A ufw-user-input -p tcp -m tcp --dport 9099 -j DROP
-A ufw-user-input -p tcp -m tcp --dport 22 -j ACCEPT
-A ufw-user-input -p tcp -m multiport --dports 80,443 -j ACCEPT
-A ufw-user-input -i wg0 -p udp -m udp --dport 53 -j ACCEPT`;
const HOST6 = HOST.replace(/^.*-s 10.*\n/m, '').replaceAll('ufw-user', 'ufw6-user');
const without = (text: string, part: string) =>
	text
		.split('\n')
		.filter((l) => !l.includes(part))
		.join('\n');
const above = (text: string, rule: string) => text.replace('\n', `\n-A ufw-user-input ${rule}\n`);

describe('a guard in the firewall of the host', () => {
	it('stands as ufw sets it, over IPv4 and IPv6', () => {
		for (const g of [one, all]) {
			expect(guardState(HOST, g, 'host')).toBe('set');
			expect(guardState(HOST6, g, 'host', true)).toBe('set');
		}
	});

	it('is closed by a drop for each half of the addresses, and by nothing less', () => {
		const halved = (text: string, halves: string[]) =>
			text.replace(/^(-A \S+) (-p tcp -m tcp --dport 9099 -j DROP)$/m, (_, a: string, b: string) =>
				halves.map((h) => `${a} -s ${h} ${b}`).join('\n')
			);
		const v4 = ['0.0.0.0/1', '128.0.0.0/1'];
		const v6 = ['::/1', '8000::/1'];
		expect(guardState(halved(HOST, v4), all, 'host')).toBe('set');
		expect(guardState(halved(HOST6, v6), all, 'host', true)).toBe('set');
		expect(guardState(halved(HOST, v4.slice(1)), all, 'host')).toBe('open');
		expect(guardState(halved(HOST, [v4[0]!, v4[0]!]), all, 'host')).toBe('open');
		// a rule that lets everybody in counts only when it stands above them
		const wide = '-p tcp -m tcp --dport 9099 -j ACCEPT';
		expect(guardState(`${halved(HOST, v4)}\n-A ufw-user-input ${wide}`, all, 'host')).toBe('set');
		expect(guardState(above(halved(HOST, v4), wide), all, 'host')).toBe('open');
	});

	it('is open without its drop, in either of them', () => {
		expect(guardState(without(HOST, '18091 -j DROP'), one, 'host')).toBe('open');
		expect(guardState(without(HOST6, '18091 -j DROP'), one, 'host', true)).toBe('open');
		expect(guardState('', one, 'host', true)).toBe('open');
		// the drop of the other protocol closes nothing
		expect(guardState(HOST, { ...one, proto: 'udp' }, 'host')).toBe('open');
	});

	it.each([
		'-p tcp -m tcp --dport 18091 -j ACCEPT',
		'-p tcp -m multiport --dports 443,18000:18100 -j ACCEPT',
		'-j ACCEPT',
		// `--set` is true for every packet
		'-p tcp -m tcp --dport 18091 -m conntrack --ctstate NEW -m recent --set -j ACCEPT',
		'-i wg0 -p tcp -m tcp --dport 18091 -j ACCEPT',
		// a device the rule does not let in (any more)
		'-s 10.88.0.9/32 -i wg0 -p tcp -m tcp --dport 18091 -j ACCEPT'
	])('is open when "%s" comes first', (rule) => {
		expect(guardState(above(HOST, rule), one, 'host')).toBe('open');
		// after the drop it does nothing
		expect(guardState(`${HOST}\n-A ufw-user-input ${rule}`, one, 'host')).toBe('set');
	});

	it.each([
		'-s 192.0.2.7/32 -p tcp -m tcp --dport 18091 -j ACCEPT',
		'-p tcp -m tcp --dport 1809 -j ACCEPT',
		// what ufw writes for a limited port before the rule that lets in: it only counts
		'-p tcp -m tcp --dport 18091 -m conntrack --ctstate NEW -m recent --set --name DEFAULT --mask 255.255.255.255 --rsource'
	])('is not called open for the administrator\'s own "%s"', (rule) => {
		expect(guardState(above(HOST, rule), one, 'host')).toBe('set');
	});

	it('says when a device that is let in cannot get there', () => {
		expect(guardState(without(HOST, '-s 10.88.0.3'), one, 'host')).toBe('shut');
		expect(guardState(without(HOST, '-i wg0 -p tcp'), all, 'host')).toBe('shut');
		expect(guardState(HOST, { ...one, devices: ['10.88.0.3', '10.88.0.4'] }, 'host')).toBe('shut');
	});
});

describe('a guard on the path of Docker', () => {
	// `-I` puts the last one first
	const chain = (g: PortGuard, v6: boolean) =>
		[
			'-N DOCKER-USER',
			...dockerGuardRules({ ...g, via: 'docker' }, v6)
				.reverse()
				.map((r) => `-A DOCKER-USER ${r.join(' ')}`),
			'-A DOCKER-USER -j RETURN'
		].join('\n');

	it('stands as the agent sets it', () => {
		for (const g of [one, all])
			for (const v6 of [false, true]) expect(guardState(chain(g, v6), g, 'docker', v6)).toBe('set');
	});

	it('is open without its drop, behind a return, and for a port of a container alone', () => {
		expect(guardState('-N DOCKER-USER\n-A DOCKER-USER -j RETURN', one, 'docker')).toBe('open');
		expect(
			guardState(chain(one, false).replace('\n', '\n-A DOCKER-USER -j RETURN\n'), one, 'docker')
		).toBe('open');
		const dport = '-A DOCKER-USER -p tcp -m tcp --dport 18091 -j DROP';
		expect(guardState(dport, one, 'docker')).toBe('open');
		// a rule of all of the VPN does not close the port to the devices that are not let in
		expect(guardState(chain({ ...one, devices: null }, false), one, 'docker')).toBe('open');
	});
});
