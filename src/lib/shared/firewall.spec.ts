import { describe, expect, it } from 'vitest';
import { portReach, ruleCovers, sshReach } from './firewall.js';

const rule = (to: string, action = 'ALLOW', from = 'Anywhere', ports?: string) => ({
	to,
	action,
	from,
	...(ports ? { ports } : {})
});

describe('what firewall rules let in', () => {
	it('matches single ports, lists, ranges and application profiles, TCP only', () => {
		expect(ruleCovers(rule('80,443/tcp'), 443)).toBe(true);
		expect(ruleCovers(rule('8000:8100/tcp'), 8050)).toBe(true);
		expect(ruleCovers(rule('22'), 22)).toBe(true);
		expect(ruleCovers(rule('Anywhere'), 1)).toBe(true);
		expect(ruleCovers(rule('80/tcp'), 443)).toBe(false);
		expect(ruleCovers(rule('22/udp'), 22)).toBe(false);
		expect(ruleCovers(rule('OpenSSH', 'ALLOW', 'Anywhere', '22/tcp'), 22)).toBe(true);
	});

	// regression (audit): the page said SSH is open although an earlier rule shuts it
	it('lets the first matching rule decide', () => {
		expect(portReach([rule('22/tcp', 'DENY'), rule('22/tcp')], 22)).toBe('closed');
		expect(portReach([rule('22/tcp'), rule('22/tcp', 'DENY')], 22)).toBe('open');
		expect(portReach([rule('22/tcp', 'LIMIT')], 22)).toBe('open');
		expect(portReach([], 22)).toBe('closed');
		expect(portReach([], 22, 'allow')).toBe('open');
	});

	it('tells some addresses and the VPN from everyone', () => {
		const deny = rule('22/tcp', 'DENY');
		expect(portReach([rule('22/tcp', 'ALLOW', '203.0.113.4')], 22)).toBe('restricted');
		expect(portReach([rule('22/tcp on wg0'), deny, rule('22/tcp')], 22)).toBe('vpn');
		expect(sshReach([rule('22/tcp on wg0'), deny], [22, 2222])).toBe('vpn');
		expect(sshReach([rule('2222/tcp')], [22, 2222])).toBe('open');
	});
});
