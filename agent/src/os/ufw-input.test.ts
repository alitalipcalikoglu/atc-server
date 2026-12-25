// The rules in force as ufw's chains show them (review 2026-12-25).
import { beforeEach, expect, it, vi } from 'vitest';

type Answer = { code: number; stdout: string } | Error;
type Host = { chains: Record<string, Answer>; conf: string; v6: boolean };
const host = vi.hoisted<Host>(() => ({
	chains: {},
	conf: 'IPV6=yes\n',
	v6: true
}));
vi.mock('../exec.ts', () => ({
	exec: (cmd: string) => {
		const a = host.chains[cmd] ?? new Error(cmd);
		return a instanceof Error ? Promise.reject(a) : Promise.resolve({ ...a, stderr: '' });
	}
}));
vi.mock('./files.ts', () => ({ hasProgram: () => Promise.resolve(true) }));
vi.mock('node:fs/promises', async (actual) => ({
	...(await actual<object>()),
	readFile: () => Promise.resolve(host.conf),
	stat: () => (host.v6 ? Promise.resolve({}) : Promise.reject(new Error('ENOENT')))
}));
import { ufw } from './ufw.ts';

beforeEach(() => {
	host.chains = { iptables: { code: 0, stdout: 'four' }, ip6tables: { code: 0, stdout: 'six' } };
	host.conf = 'IPV6=yes\n';
	host.v6 = true;
});

it('gives both chains, and says when the firewall is off or cannot be read', async () => {
	expect(await ufw.inputRules()).toEqual({ active: true, v4: 'four', v6: 'six' });
	host.chains.iptables = { code: 1, stdout: '' };
	expect(await ufw.inputRules()).toEqual({ active: false });
	host.chains.iptables = new Error('the lock is held');
	expect(await ufw.inputRules()).toBeNull();
});

it('counts a missing IPv6 chain as open only where IPv6 gets in', async () => {
	host.chains.ip6tables = { code: 1, stdout: '' };
	expect(await ufw.inputRules()).toEqual({ active: true, v4: 'four', v6: '' });
	// ufw drops all of IPv6 when it is told not to manage it
	host.conf = 'IPV6=no\n';
	expect(await ufw.inputRules()).toEqual({ active: true, v4: 'four', v6: null });
	host.conf = 'IPV6=yes\n';
	host.v6 = false;
	expect(await ufw.inputRules()).toEqual({ active: true, v4: 'four', v6: null });
	host.v6 = true;
	host.chains.ip6tables = new Error('the lock is held');
	expect(await ufw.inputRules()).toBeNull();
});
