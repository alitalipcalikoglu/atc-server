// review 2026-12-25: the guards were looked for in their own chain only, whether a packet came there or
// not. The tables are as `iptables -S` gives them.
import { describe, expect, it } from 'vitest';
import { guardState, type PortGuard } from '../ops/vpn-guard-state.ts';
import { rulesOnTheWay } from './rule-path.ts';

const guard: PortGuard = { port: 5432, proto: 'tcp', devices: ['10.88.0.3'] };
const UFW = `-P INPUT DROP
-P FORWARD DROP
-N ts-input
-N ufw-before-input
-N ufw-not-local
-N ufw-user-input
-A INPUT -j ts-input
-A INPUT -p tcp -m multiport --dports 22 -j f2b-sshd
-A INPUT -j ufw-before-input
-A ts-input -i tailscale0 -j ACCEPT
-A ufw-before-input -i lo -j ACCEPT
-A ufw-before-input -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
-A ufw-before-input -p icmp -m icmp --icmp-type 8 -j ACCEPT
-A ufw-before-input -j ufw-not-local
-A ufw-before-input -j ufw-user-input
-A ufw-not-local -m addrtype --dst-type LOCAL -j RETURN
-A ufw-not-local -j DROP
-A ufw-user-input -s 10.88.0.3/32 -i wg0 -p tcp -m tcp --dport 5432 -m comment --comment "a -j DROP" -j ACCEPT
-A ufw-user-input -p tcp -m tcp --dport 5432 -j DROP`;
const host = (table: string) =>
	guardState(rulesOnTheWay(table, 'INPUT', 'ufw-user-input'), guard, 'host');
const first = (rule: string, chain = 'INPUT') =>
	UFW.replace(`-A ${chain} `, `-A ${chain} ${rule}\n-A ${chain} `);

describe('the way to the rules of the firewall', () => {
	it('is there on a server with ufw, fail2ban and another tunnel', () => {
		expect(host(UFW)).toBe('set');
	});

	it('is cut when a chain on it lost its rule', () => {
		const open = UFW.replace('-P INPUT DROP', '-P INPUT ACCEPT');
		expect(host(open.replace('-A INPUT -j ufw-before-input\n', ''))).toBe('open');
		expect(host(open.replace('-A ufw-before-input -j ufw-user-input\n', ''))).toBe('open');
		// a rule that sends only some packets there is no way for the others
		expect(
			host(open.replace('-A INPUT -j ufw-before-input', '-A INPUT -i eth1 -j ufw-before-input'))
		).toBe('open');
		// nobody gets in then, the device of the rule neither
		expect(host(UFW.replace('-A INPUT -j ufw-before-input\n', ''))).toBe('shut');
	});

	it.each([
		'-p tcp -m tcp --dport 5432 -j ACCEPT',
		'-j ACCEPT',
		'-i eth0 -j ACCEPT',
		'-i wg0 -j ACCEPT',
		// security review 2026-12-25: a condition nobody read made the rule count for nothing
		'-p tcp -m state --state NEW -m tcp --dport 5432 -j ACCEPT',
		'-p tcp -m conntrack --ctstate NEW,ESTABLISHED -m tcp --dport 5432 -j ACCEPT',
		'-p tcp -m tcp --dport 5432 --tcp-flags FIN,SYN,RST,ACK SYN -j ACCEPT',
		'-p tcp -m tcp --dport 5432 -m limit --limit 5/sec -j ACCEPT',
		'! -s 192.0.2.7/32 -p tcp -m tcp --dport 5432 -j ACCEPT',
		'-d 198.51.100.4/32 -p tcp -m tcp --dport 5432 -j ACCEPT',
		// options with two values hid the target of the rule
		'-p tcp -m set ! --match-set blocked src -m tcp --dport 5432 -j ACCEPT',
		'-p tcp -m set --match-set ports dst -j ACCEPT',
		'-p tcp -m tcp --tcp-flags RST NONE -j ACCEPT',
		'-p tcp -m socket --transparent -j ACCEPT',
		'-p tcp -m comment --comment -j -m tcp --dport 5432 -j ACCEPT',
		// raw rules can leave a connection untracked: not only a later packet of one let in before
		'-m conntrack --ctstate RELATED,ESTABLISHED,UNTRACKED -j ACCEPT',
		'-i wg+ -j ACCEPT',
		'-i wg+ -m limit --limit 5/sec -j ACCEPT',
		'-i + -j ACCEPT'
	])('is open when "%s" comes before it', (rule) => {
		expect(host(first(rule))).toBe('open');
		expect(host(first(rule, 'ufw-before-input'))).toBe('open');
		expect(host(first(rule, 'ts-input'))).toBe('open');
	});

	it.each([
		'-s 192.0.2.7/32 -j ACCEPT',
		'-p tcp -m tcp --dport 22 -j ACCEPT',
		'-i docker0 -j ACCEPT',
		'-i docker+ -j ACCEPT',
		'-i docker0 -m limit --limit 5/sec -j ACCEPT',
		'-m state --state RELATED,ESTABLISHED -j ACCEPT',
		'-m conntrack --ctstate INVALID -j DROP',
		'-m iprange --src-range 192.0.2.1-192.0.2.9 -j ACCEPT',
		'-p tcp -m state --state NEW -m tcp --dport 22 -j ACCEPT',
		'-p tcp -j LOG'
	])('is not called open for "%s"', (rule) => {
		expect(host(first(rule))).toBe('set');
	});

	// security review 2026-12-25: `w+` holds the VPN and a wireless card, not the card to the internet
	it('does not take a drop for some interfaces for one of all', () => {
		const bare = UFW.replace('\n-A ufw-user-input -p tcp -m tcp --dport 5432 -j DROP', '');
		expect(
			host(`${bare}\n-A ufw-user-input -i w+ -j DROP`.replace('INPUT DROP', 'INPUT ACCEPT'))
		).toBe('open');
		expect(host(`${bare}\n-A ufw-user-input -i + -j DROP`)).toBe('set');
		expect(host(first('-i w+ -j ACCEPT'))).toBe('open');
	});

	it('takes the condition of the rule that leads to another chain along', () => {
		const more = (when: string) => `-N mine\n-A mine -p tcp -j ACCEPT\n${first(`${when} -j mine`)}`;
		expect(host(more('-p tcp -m tcp --dport 5432'))).toBe('open');
		expect(host(more('-p tcp -m tcp --dport 443'))).toBe('set');
	});

	it('says that a device cannot get in when everything is dropped before', () => {
		expect(host(first('-j DROP'))).toBe('shut');
	});
});

describe('the way to the chain of Docker', () => {
	const DOCKER = `-P FORWARD ACCEPT
-N DOCKER-FORWARD
-N DOCKER-USER
-A FORWARD -j DOCKER-USER
-A FORWARD -j DOCKER-FORWARD
-A DOCKER-FORWARD -j ACCEPT
-A DOCKER-USER -s 10.88.0.3/32 -i wg0 -p tcp -m conntrack --ctstate DNAT --ctorigdstport 5432 --ctdir ORIGINAL -j RETURN
-A DOCKER-USER -p tcp -m conntrack --ctstate DNAT --ctorigdstport 5432 --ctdir ORIGINAL -j DROP`;
	const docker = (table: string) =>
		guardState(rulesOnTheWay(table, 'FORWARD', 'DOCKER-USER'), guard, 'docker');

	it('is there while the first rule leads to it, and not once that is gone or comes late', () => {
		expect(docker(DOCKER)).toBe('set');
		expect(docker(DOCKER.replace('-A FORWARD -j DOCKER-USER\n', ''))).toBe('open');
		const jump = '-A FORWARD -j DOCKER-USER\n';
		const late = DOCKER.replace(jump, '').replace(
			'-A FORWARD -j DOCKER-FORWARD\n',
			`-A FORWARD -j DOCKER-FORWARD\n${jump}`
		);
		expect(docker(late)).toBe('open');
	});

	it.each([
		['-o docker0 -j ACCEPT', 'open'],
		['-m state --state NEW -j ACCEPT', 'open'],
		['-i eth0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT', 'set'],
		['-i docker0 ! -o docker0 -j ACCEPT', 'set']
	])('takes "%s" before it for %s', (rule, state) => {
		const jump = '-A FORWARD -j DOCKER-USER\n';
		expect(docker(DOCKER.replace(jump, `-A FORWARD ${rule}\n${jump}`))).toBe(state);
	});
});
