// The rules in force as ufw's chains show them (review 2026-12-25).
import { beforeEach, expect, it, vi } from 'vitest';

type Answer = string | Error;
type Host = { chains: Record<string, Answer>; conf: string; v6: boolean };
const host = vi.hoisted<Host>(() => ({
	chains: {},
	conf: 'IPV6=yes\n',
	v6: true
}));
vi.mock('../exec.ts', () => ({
	exec: (cmd: string) => {
		const a = host.chains[cmd] ?? new Error(cmd);
		return a instanceof Error
			? Promise.reject(a)
			: Promise.resolve({ code: 0, stdout: a, stderr: '' });
	}
}));
vi.mock('./files.ts', () => ({
	hasProgram: () => Promise.resolve(true),
	hasIpv6: () => Promise.resolve(host.v6)
}));
vi.mock('node:fs/promises', async (actual) => ({
	...(await actual<object>()),
	readFile: () => Promise.resolve(host.conf)
}));
import { ufw } from './ufw.ts';

/** ufw's own way to the rules of the user, as `iptables -S` gives it. */
const TABLE = (ufw: string, before = ''): string =>
	`-P INPUT DROP
-N ${ufw}-before-input
-N ${ufw}-user-input
${before}-A INPUT -j ${ufw}-before-input
-A ${ufw}-before-input -i lo -j ACCEPT
-A ${ufw}-before-input -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
-A ${ufw}-before-input -j ${ufw}-user-input
-A ${ufw}-user-input -p tcp -m tcp --dport 22 -j ACCEPT`;
const own = (ufw: string) => `-A ${ufw}-user-input -p tcp -m tcp --dport 22 -j ACCEPT`;
const way = (ufw: string) =>
	`-A ${ufw}-before-input -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT\n${own(ufw)}`;
const BARE = '-P INPUT ACCEPT';

beforeEach(() => {
	host.chains = { iptables: TABLE('ufw'), ip6tables: TABLE('ufw6') };
	host.conf = 'IPV6=yes\n';
	host.v6 = true;
});

it('gives both chains, and says when the firewall is off or cannot be read', async () => {
	expect(await ufw.inputRules()).toEqual({ active: true, v4: way('ufw'), v6: way('ufw6') });
	host.chains.iptables = BARE;
	expect(await ufw.inputRules()).toEqual({ active: false });
	host.chains.iptables = new Error('the lock is held');
	expect(await ufw.inputRules()).toBeNull();
});

it('counts a missing IPv6 chain as open only where IPv6 gets in', async () => {
	host.chains.ip6tables = BARE;
	expect(await ufw.inputRules()).toEqual({ active: true, v4: way('ufw'), v6: '' });
	// ufw drops all of IPv6 when it is told not to manage it
	host.conf = 'IPV6=no\n';
	expect(await ufw.inputRules()).toEqual({ active: true, v4: way('ufw'), v6: null });
	host.conf = 'IPV6=yes\n';
	host.v6 = false;
	expect(await ufw.inputRules()).toEqual({ active: true, v4: way('ufw'), v6: null });
	host.v6 = true;
	host.chains.ip6tables = new Error('the lock is held');
	expect(await ufw.inputRules()).toBeNull();
});

it('gives what is met before its rules, or its own rules alone when asked', async () => {
	const all = '-A INPUT -p tcp -m tcp --dport 5432 -j ACCEPT\n';
	host.chains.iptables = TABLE('ufw', all);
	expect(await ufw.inputRules()).toMatchObject({ v4: `${all}${way('ufw')}` });
	expect(await ufw.inputRules(true)).toEqual({ active: true, v4: own('ufw'), v6: own('ufw6') });
});

// audit 2026-12-26: whoever reads the rules knew ufw's name of the chain for IPv4 and not the one
// for IPv6: a limited port was open over IPv6 and called closed
it('writes the chain of a limited port as what it does, for both protocols', async () => {
	const limited = (ufw: string) =>
		`${TABLE(ufw)}\n-A ${ufw}-user-input -p tcp -m tcp --dport 18091 -j ${ufw}-user-limit-accept`;
	host.chains = { iptables: limited('ufw'), ip6tables: limited('ufw6') };
	const r = await ufw.inputRules(true);
	expect(r).toMatchObject({
		v4: `${own('ufw')}\n-A ufw-user-input -p tcp -m tcp --dport 18091 -j ACCEPT`,
		v6: `${own('ufw6')}\n-A ufw6-user-input -p tcp -m tcp --dport 18091 -j ACCEPT`
	});
});
