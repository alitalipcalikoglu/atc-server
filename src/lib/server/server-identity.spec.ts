import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/settings.js', () => ({
	getSetting: vi.fn(),
	setSetting: vi.fn(),
	deleteSetting: vi.fn()
}));
const { interfaceIp, parseTrace } = await import('./server-identity.js');

const card = (ipv4: string[], ipv6: string[] = []) => ({
	name: 'eth0',
	state: 'up',
	mac: null,
	ipv4,
	ipv6
});

describe('parseTrace', () => {
	it('reads the address and refuses anything that is not a public one', () => {
		expect(parseTrace('fl=1\nh=1.1.1.1\nip=8.8.4.4\nts=1\n')).toBe('8.8.4.4');
		expect(parseTrace('ip=2606:4700::1111\n')).toBe('2606:4700::1111');
		for (const t of ['', 'ip=10.0.0.4', 'ip=<script>', 'zip=8.8.4.4'])
			expect(parseTrace(t)).toBeNull();
	});
});

describe('interfaceIp', () => {
	it('finds a public address on a card, IPv4 first', () => {
		expect(interfaceIp([card(['10.0.0.4/24'], ['2606:4700::1/64']), card(['8.8.4.4/32'])])).toBe(
			'8.8.4.4'
		);
		expect(interfaceIp([card(['10.0.0.4/24'], ['2606:4700::1/64'])])).toBe('2606:4700::1');
		expect(interfaceIp([card(['172.17.0.1/16'], ['fdb2::1/64'])])).toBeNull();
	});
});
