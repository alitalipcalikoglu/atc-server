import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	saved: undefined as { ip: string; ip6: string | null; checkedAt: string } | undefined,
	v4: null as string | null,
	v6: null as string | null,
	asked: 0
}));
vi.mock('#lib/server/settings.js', () => ({
	getSetting: () => state.saved,
	setSetting: (_key: string, value: typeof state.saved) => (state.saved = value),
	deleteSetting: vi.fn()
}));
vi.mock('#lib/server/platform/safe-fetch.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/platform/safe-fetch.js')>()),
	safeFetch: (url: string) => {
		state.asked++;
		const ip = url.includes('[') ? state.v6 : state.v4;
		if (!ip) return Promise.reject(new Error('unreachable'));
		return Promise.resolve({ status: 200, text: `ip=${ip}\n` });
	}
}));
const { interfaceIp, parseTrace, serverAddresses } =
	await import('#lib/server/host/server-identity.js');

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

describe('serverAddresses', () => {
	const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

	it('asks again when the answer is old, per family', async () => {
		Object.assign(state, { v4: '8.8.4.4', v6: '2606:4700::1', asked: 0 });
		state.saved = { ip: '9.9.9.9', ip6: null, checkedAt: at(10) };
		expect(await serverAddresses()).toEqual({ v4: '9.9.9.9', v6: null });
		expect(state.asked).toBe(0);
		state.saved = { ip: '9.9.9.9', ip6: null, checkedAt: at(90) };
		expect(await serverAddresses()).toEqual({ v4: '8.8.4.4', v6: '2606:4700::1' });
	});

	it('never falls back to an old address when a fresh one is asked for', async () => {
		Object.assign(state, { v4: null, v6: null });
		state.saved = { ip: '9.9.9.9', ip6: null, checkedAt: at(90) };
		expect(await serverAddresses()).toEqual({ v4: '9.9.9.9', v6: null });
		await expect(serverAddresses(true)).rejects.toThrow('unreachable');
		Object.assign(state, { v6: '2606:4700::1' });
		expect(await serverAddresses(true)).toEqual({ v4: null, v6: '2606:4700::1' });
	});
});
