// The VPN operations against a stand-in for the server: its programs answer from a table and the
// files of the VPN live in memory.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaggedRule } from '../os/types.ts';

type Answer = { code?: number; stdout?: string; stderr?: string } | Error;
const host = vi.hoisted(() => ({
	ran: [] as string[],
	/** the first whose key the command line starts with answers */
	answers: [] as [string, () => Answer][],
	files: new Map<string, string>(),
	removed: [] as string[],
	tagged: null as TaggedRule[] | null,
	setTagged: [] as TaggedRule[][],
	/** What the host's firewall has in force. */
	input: null as { active: false } | { active: true; v4: string; v6: string | null } | null,
	linkUp: false,
	ipv6: true,
	/** Programs the server does not have. */
	without: [] as string[],
	/** Whether only the firewall's own rules were asked for, each time. */
	ownAsked: [] as boolean[]
}));
const OURS =
	/^\/(etc\/wireguard|etc\/atc-server|etc\/atc-vpn-guards|etc\/systemd\/system|var\/lib\/atc-server)(\/|$)/;

// the files of the system are somewhere else here: written through the stand-in below
vi.mock('../os/system-file.ts', () => import('../os/system-file.fake.ts'));
vi.mock('../exec.ts', () => ({
	exec: (cmd: string, args: string[], opts: { okCodes?: number[] } = {}) => {
		const line = [cmd, ...args].join(' ');
		host.ran.push(line);
		let a: Answer = {};
		if (line === 'ip link show wg0') a = { code: host.linkUp ? 0 : 1 };
		const own = host.answers.find(([k]) => line.startsWith(k));
		if (own) a = own[1]();
		if (a instanceof Error) return Promise.reject(a);
		const code = a.code ?? 0;
		if (!(opts.okCodes ?? [0]).includes(code))
			return Promise.reject(new Error(`${cmd} exited with ${code}`));
		return Promise.resolve({ code, stdout: a.stdout ?? '', stderr: a.stderr ?? '' });
	}
}));
vi.mock('../os/files.ts', async (actual) => ({
	...(await actual<typeof import('../os/files.ts')>()),
	hasProgram: (name: string) => Promise.resolve(!host.without.includes(name)),
	hasIpv6: () => Promise.resolve(host.ipv6)
}));
vi.mock('./docker.ts', () => ({
	DOCKER_SOCKET: '/nonexistent/docker.sock',
	installed: () => Promise.resolve(false)
}));
vi.mock('../os/index.ts', async (actual) => ({
	...(await actual<typeof import('../os/index.ts')>()),
	platform: () => ({
		firewall: {
			status: () =>
				Promise.resolve({ installed: true, active: host.input?.active !== false, rules: [] }),
			inputRules: (own?: boolean) => (host.ownAsked.push(!!own), Promise.resolve(host.input)),
			packets: () => Promise.resolve(null),
			tagged: () => Promise.resolve(host.tagged),
			setTagged: (_tag: string, rules: TaggedRule[]) => {
				host.setTagged.push(rules);
				return Promise.resolve();
			}
		}
	})
}));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	const missing = (path: string) =>
		Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' }) as NodeJS.ErrnoException;
	return {
		...real,
		mkdir: (path: string, ...rest: never[]) =>
			OURS.test(path) ? Promise.resolve(undefined) : real.mkdir(path, ...rest),
		access: (path: string, mode?: number) => {
			if (!OURS.test(path)) return real.access(path, mode);
			return host.files.has(path) ? Promise.resolve() : Promise.reject(missing(path));
		},
		chmod: (path: string, mode: number) =>
			OURS.test(path) ? Promise.resolve() : real.chmod(path, mode),
		readFile: (path: string, ...rest: never[]) => {
			if (!OURS.test(path)) return real.readFile(path, ...rest);
			const text = host.files.get(path);
			return text === undefined ? Promise.reject(missing(path)) : Promise.resolve(text);
		},
		writeFile: (path: string, data: string, ...rest: never[]) => {
			if (!OURS.test(path)) return real.writeFile(path, data, ...rest);
			host.files.set(path, String(data));
			return Promise.resolve();
		},
		rename: (from: string, to: string) => {
			if (!OURS.test(from)) return real.rename(from, to);
			host.files.set(to, host.files.get(from) ?? '');
			host.files.delete(from);
			return Promise.resolve();
		},
		rm: (path: string, ...rest: never[]) => {
			if (!OURS.test(path)) return real.rm(path, ...rest);
			host.removed.push(path);
			host.files.delete(path);
			return Promise.resolve();
		}
	};
});

import { callOp } from './op-call.ts';
import './vpn.ts';
import { restoreDockerGuards } from './vpn-guards.ts';

const WG_CONF = '/etc/wireguard/wg0.conf';
/** The first line of a file the panel wrote, in every release. */
const OWN = '# Written by ATC Server; changes here are replaced.\n';
const GUARDS = '/var/lib/atc-server/vpn-guards.json';
const off = {
	enabled: false,
	privateKey: 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=',
	address: '10.88.0.1',
	subnet: '10.88.0.0/24',
	port: 51820,
	peers: [],
	dns: { enabled: false, names: [] },
	guards: []
};
/** `systemctl show` of a unit that is known and in this state. */
const shows = (state: string) => () => ({ stdout: `LoadState=loaded\nActiveState=${state}\n` });
const unknown = () => ({ stdout: 'LoadState=not-found\nActiveState=inactive\n' });

/** Both guards of the tests below as ufw sets them. */
const hostChain = (...ports: number[]) =>
	[
		'-A ufw-user-input -s 10.88.0.3/32 -i wg0 -p tcp -m tcp --dport 18091 -j ACCEPT',
		'-A ufw-user-input -i wg0 -p tcp -m tcp --dport 5432 -j ACCEPT',
		...ports.map((p) => `-A ufw-user-input -p tcp -m tcp --dport ${p} -j DROP`)
	].join('\n');

beforeEach(() => {
	host.ran = [];
	host.answers = [];
	host.files = new Map([[WG_CONF, `${OWN}[Interface]\nPrivateKey = …\n`]]);
	host.removed = [];
	host.tagged = null;
	host.setTagged = [];
	host.input = { active: true, v4: hostChain(18091, 5432), v6: null };
	host.linkUp = false;
	host.ipv6 = true;
	host.without = [];
	host.ownAsked = [];
});

// regression: the exit codes 1 and 5 of `disable --now` counted as stopped
describe('a VPN that does not stop', () => {
	const stuck = () => {
		host.linkUp = true;
		host.answers.push(
			['systemctl disable --now wg-quick@wg0', () => ({ code: 1, stderr: 'Job failed.' })],
			['systemctl show -p LoadState -p ActiveState wg-quick@wg0', shows('failed')],
			['systemctl show -p LoadState -p ActiveState atc-vpn-dns', unknown],
			// taking the interface away by hand does not work either
			['ip link delete dev wg0', () => ({ code: 1 })]
		);
	};

	it('is not reported off: nothing of it is removed and no rule is touched', async () => {
		stuck();
		await expect(callOp('vpn.remove', {})).rejects.toMatchObject({
			code: 'exec_failed',
			detail: { reason: 'vpn_still_up', unit: 'wg-quick@wg0' }
		});
		expect(host.removed).toEqual([]);
		expect(host.files.has(WG_CONF)).toBe(true);
		expect(host.setTagged).toEqual([]);
	});

	it('fails the change that turns it off, before the firewall is touched', async () => {
		stuck();
		await expect(callOp('vpn.apply', off)).rejects.toMatchObject({
			detail: { reason: 'vpn_still_up' }
		});
		expect(host.setTagged).toEqual([]);
		expect(host.files.has(GUARDS)).toBe(false);
	});

	it('is stopped by taking its interface away when its unit could not', async () => {
		host.linkUp = true;
		host.answers.push(
			['systemctl disable --now wg-quick@wg0', () => ({ code: 1 })],
			['systemctl show -p LoadState -p ActiveState wg-quick@wg0', shows('failed')],
			['systemctl show -p LoadState -p ActiveState atc-vpn-dns', unknown],
			[
				'ip link delete dev wg0',
				() => {
					host.linkUp = false;
					return {};
				}
			]
		);
		expect(await callOp('vpn.apply', off)).toEqual({ ok: true, active: false });
		expect(host.ran).toContain('ip link delete dev wg0');
		expect(host.setTagged).toEqual([[]]);
	});

	it('says which service still runs when it is the DNS', async () => {
		host.answers.push(
			['systemctl disable --now atc-vpn-dns', () => ({ code: 1 })],
			['systemctl show -p LoadState -p ActiveState atc-vpn-dns', shows('active')]
		);
		await expect(callOp('vpn.remove', {})).rejects.toMatchObject({
			detail: { reason: 'vpn_still_up', unit: 'atc-vpn-dns' }
		});
		expect(host.removed).toEqual([]);
	});

	it('is removed when both are down, a unit systemd does not know included', async () => {
		host.answers.push(
			['systemctl disable --now atc-vpn-dns', () => ({ code: 5 })],
			['systemctl show -p LoadState -p ActiveState atc-vpn-dns', unknown],
			['systemctl show -p LoadState -p ActiveState wg-quick@wg0', shows('inactive')]
		);
		expect(await callOp('vpn.remove', {})).toEqual({ ok: true });
		expect(host.removed).toContain(WG_CONF);
		expect(host.setTagged).toEqual([[]]);
	});
});

// regression: any wg0 of the server was taken for the rest of a setup cut short: the panel stopped
// it at its start and deleted the file with the private key in it
describe('a wg0 the panel did not make', () => {
	const theirs = '[Interface]\nAddress = 10.9.0.1/24\nPrivateKey = …\n';
	const stops = () => host.ran.filter((l) => l.includes('wg-quick@wg0') && !l.includes(' show '));

	it('is named, and does not read as something of the panel to clear', async () => {
		host.files.set(WG_CONF, theirs);
		host.linkUp = true;
		host.answers.push(['systemctl is-active atc-vpn-dns', () => ({ code: 3 })]);
		expect(await callOp('vpn.status', {})).toMatchObject({
			foreign: true,
			active: false,
			configured: false,
			peers: []
		});
	});

	it('is one that was brought up without a file too', async () => {
		host.files.delete(WG_CONF);
		host.linkUp = true;
		host.answers.push(['systemctl is-active atc-vpn-dns', () => ({ code: 3 })]);
		expect(await callOp('vpn.status', {})).toMatchObject({ foreign: true, configured: false });
		host.linkUp = false;
		expect(await callOp('vpn.status', {})).toMatchObject({ foreign: false, configured: false });
	});

	it('is neither stopped, nor written over, nor deleted', async () => {
		host.files.set(WG_CONF, theirs);
		host.linkUp = true;
		await expect(callOp('vpn.apply', { ...off, enabled: true })).rejects.toMatchObject({
			detail: { reason: 'vpn_foreign' }
		});
		host.answers.push(['systemctl show -p LoadState -p ActiveState atc-vpn-dns', unknown]);
		await callOp('vpn.apply', off);
		expect(await callOp('vpn.remove', {})).toEqual({ ok: true });
		expect(host.files.get(WG_CONF)).toBe(theirs);
		expect(stops()).toEqual([]);
	});
});

describe('what the agent says about its port guards', () => {
	const stored = [
		{ port: 18091, proto: 'tcp', via: 'docker', devices: ['10.88.0.3'] },
		{ port: 5432, proto: 'tcp', via: 'host', devices: null }
	];
	const JUMP = '-A FORWARD -j DOCKER-USER';
	const chain = (...rules: string[]) =>
		['-P FORWARD DROP', '-N DOCKER-USER', JUMP, ...rules, ''].join('\n');
	const drop = (port: number) =>
		`-A DOCKER-USER -p tcp -m conntrack --ctstate DNAT --ctorigdstport ${port} --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP`;

	it('names the guarded ports whose rule is not in the chain of Docker', async () => {
		host.files.set(GUARDS, JSON.stringify(stored));
		host.answers.push(
			['iptables -w 5 -S', () => ({ stdout: chain(drop(18091)) })],
			['ip6tables -w 5 -S', () => ({ stdout: '' })]
		);
		expect(await callOp('vpn.status', {})).toMatchObject({
			active: false,
			unguarded: [{ port: 5432, proto: 'tcp' }],
			guardsKnown: true
		});
		host.answers.unshift(['iptables -w 5 -S', () => ({ stdout: chain(drop(18091), drop(5432)) })]);
		expect((await callOp('vpn.status', {})).unguarded).toEqual([]);
	});

	// regression: neither IPv6 nor the host's own firewall was looked at
	it('names a port that is open over IPv6, in the firewall of the host, or with that off', async () => {
		host.files.set(GUARDS, JSON.stringify(stored));
		const v6 = { stdout: chain(drop(18091), drop(5432)) };
		host.answers.push(
			['iptables -w 5 -S', () => ({ stdout: chain(drop(18091), drop(5432)) })],
			['ip6tables -w 5 -S', () => v6]
		);
		const open = async () => (await callOp('vpn.status', {})).unguarded!.map((g) => g.port);
		expect(await open()).toEqual([]);
		v6.stdout = chain(drop(5432));
		expect(await open()).toEqual([18091]);
		v6.stdout = chain(drop(18091), drop(5432));
		host.input = { active: true, v4: hostChain(18091), v6: null };
		expect(await open()).toEqual([5432]);
		host.input = { active: true, v4: hostChain(18091, 5432), v6: '' };
		expect(await open()).toEqual([18091, 5432]);
		host.input = { active: false };
		expect(await callOp('vpn.status', {})).toMatchObject({ firewallOff: true, guardsKnown: true });
		expect(await open()).toEqual([18091, 5432]);
		host.input = null;
		expect(await callOp('vpn.status', {})).toMatchObject({ unguarded: [], guardsKnown: false });
	});

	// regression: an IPv6 chain that could not be read counted as closed
	it('does not know its guards when the IPv6 chain cannot be read, unless there is no IPv6', async () => {
		host.files.set(GUARDS, JSON.stringify(stored));
		host.answers.push(
			['iptables -w 5 -S', () => ({ stdout: chain(drop(18091), drop(5432)) })],
			['ip6tables -w 5 -S', () => new Error('the lock is held')]
		);
		expect((await callOp('vpn.status', {})).guardsKnown).toBe(false);
		host.ipv6 = false;
		expect(await callOp('vpn.status', {})).toMatchObject({ unguarded: [], guardsKnown: true });
	});

	// regression: IPv6 with nothing to ask it by read as "no IPv6"
	it('does not know its guards where IPv6 is there and `ip6tables` is not', async () => {
		host.files.set(GUARDS, JSON.stringify(stored));
		host.without = ['ip6tables'];
		host.answers.push(['iptables -w 5 -S', () => ({ stdout: chain(drop(18091), drop(5432)) })]);
		expect(await callOp('vpn.status', {})).toMatchObject({ unguarded: [], guardsKnown: false });
		// what is known to be open is said all the same
		host.input = { active: true, v4: hostChain(18091), v6: null };
		expect(await callOp('vpn.status', {})).toMatchObject({
			unguarded: [{ port: 5432, proto: 'tcp' }],
			guardsKnown: false
		});
	});

	// regression: without Docker's IPv4 chain its IPv6 one was not looked at
	it('looks at the IPv6 chain of Docker when the IPv4 one is missing', async () => {
		host.files.set(GUARDS, JSON.stringify(stored));
		host.answers.push(
			['iptables -w 5 -S', () => ({ stdout: '-P FORWARD ACCEPT' })],
			['ip6tables -w 5 -S', () => ({ stdout: chain(drop(18091)) })]
		);
		const open = async () => (await callOp('vpn.status', {})).unguarded!.map((g) => g.port);
		expect(await open()).toEqual([18091, 5432]);
		host.answers[1]![1] = () => ({ stdout: chain(drop(18091), drop(5432)) });
		expect(await open()).toEqual([18091]);
	});

	it('closes what it can over IPv6 before it says that the IPv4 chain is missing', async () => {
		host.answers.push(
			['systemctl show -p LoadState -p ActiveState', unknown],
			['iptables -w 10 -S DOCKER-USER', () => ({ code: 1 })],
			['ip6tables -w 10 -S DOCKER-USER', () => ({ stdout: '-N DOCKER-USER' })]
		);
		const guards = [{ port: 18091, proto: 'tcp' as const, via: 'docker' as const, devices: null }];
		await expect(callOp('vpn.apply', { ...off, guards })).rejects.toThrow('DOCKER-USER');
		expect(host.ran).toContain('ip6tables-restore -w 10 --noflush');
	});

	// regression: the rules were right in a chain no packet came to
	it('calls a port open when no rule leads to the chain of Docker', async () => {
		host.files.set(GUARDS, JSON.stringify(stored));
		const table = { stdout: chain(drop(18091), drop(5432)) };
		host.answers.push(
			['iptables -w 5 -S', () => table],
			['ip6tables -w 5 -S', () => ({ stdout: '' })]
		);
		const open = async () => (await callOp('vpn.status', {})).unguarded!.map((g) => g.port);
		expect(await open()).toEqual([]);
		table.stdout = table.stdout.replace(JUMP, '').replace('FORWARD DROP', 'FORWARD ACCEPT');
		expect(await open()).toEqual([18091, 5432]);
	});

	it('sets the rules of a port that is not closed again, and leaves the others alone', async () => {
		host.answers.push(
			['systemctl show -p LoadState -p ActiveState', unknown],
			['iptables -w 10 -S DOCKER-USER', () => ({ stdout: chain() })],
			['ip6tables -w 10 -S DOCKER-USER', () => ({ code: 1 })]
		);
		const guards = [
			{ port: 5432, proto: 'tcp' as const, via: 'host' as const, devices: null },
			{ port: 18091, proto: 'tcp' as const, via: 'host' as const, devices: ['10.88.0.3'] }
		];
		const set = async (v4: string) => {
			host.setTagged = [];
			host.input = { active: true, v4, v6: null };
			await callOp('vpn.apply', { ...off, guards });
			return host.setTagged.map((rules) =>
				rules.filter((r) => r.port !== off.port).map((r) => `${r.action} ${r.port}`)
			);
		};
		const all = ['allow 5432', 'deny 5432', 'allow 18091', 'deny 18091'];
		const [first, ...more] = await set(hostChain(18091, 5432));
		expect([...first!].sort()).toEqual([...all].sort());
		expect(more).toEqual([]);
		// what stands before its rules is not mended by setting them again
		expect(host.ownAsked).toEqual([true]);
		// open: both of its rules go and come back
		const open = await set(hostChain(18091));
		expect(open).toHaveLength(3);
		expect(open[1]!.sort()).toEqual(['allow 18091', 'deny 18091']);
		expect(open[2]!.sort()).toEqual([...all].sort());
		// a device cannot get in: the drop stays all along
		const shut = await set(hostChain(18091, 5432).replace(/^.*10\.88\.0\.3.*\n/, ''));
		expect(shut[1]!.sort()).toEqual(['allow 5432', 'deny 18091', 'deny 5432']);
	});

	it('counts only the ports of containers while Docker has no chain', async () => {
		host.files.set(GUARDS, JSON.stringify(stored));
		host.answers.push(['iptables -w 5 -S', () => ({ stdout: '' })]);
		expect((await callOp('vpn.status', {})).unguarded).toEqual([{ port: 18091, proto: 'tcp' }]);
	});

	it('has none to name when nothing is guarded', async () => {
		expect(await callOp('vpn.status', {})).toMatchObject({ unguarded: [], guardsKnown: true });
		expect(host.ran.join('\n')).not.toContain('iptables');
	});

	// a record that cannot be read was "no guards": nothing was set again and nothing was said
	it('says that it cannot tell when its record cannot be read', async () => {
		host.files.set(GUARDS, '{"port":');
		expect(await callOp('vpn.status', {})).toMatchObject({ unguarded: [], guardsKnown: false });
	});

	it('records every guarded port for the path of Docker, one entry a port', async () => {
		host.answers.push(
			['systemctl show -p LoadState -p ActiveState', unknown],
			['iptables -w 10 -S DOCKER-USER', () => ({ stdout: chain() })],
			['ip6tables -w 10 -S DOCKER-USER', () => ({ code: 1 })]
		);
		await callOp('vpn.apply', {
			...off,
			guards: [
				{ port: 5432, proto: 'tcp', via: 'host', devices: ['10.88.0.2'] },
				{ port: 5432, proto: 'tcp', via: 'docker', devices: ['10.88.0.3'] }
			]
		});
		expect(JSON.parse(host.files.get(GUARDS)!)).toEqual([
			{ port: 5432, proto: 'tcp', via: 'docker', devices: ['10.88.0.2', '10.88.0.3'] }
		]);
		expect(host.ran).toContain('iptables-restore -w 10 --noflush');
	});
});

// regression: taking the panel off left nobody to set the guards after a restart
describe('the guards without the agent, and with it again', () => {
	const UNIT = '/etc/systemd/system/atc-vpn-guards.service';
	const lines = (file: string) => host.files.get(file)!.trim().split('\n');

	it('keeps the rules as text beside its record, for the unit a removal leaves', async () => {
		host.answers.push(
			['systemctl show -p LoadState -p ActiveState', unknown],
			['iptables -w 10 -S DOCKER-USER', () => ({ stdout: '-N DOCKER-USER\n' })],
			['ip6tables -w 10 -S DOCKER-USER', () => ({ code: 1 })]
		);
		await callOp('vpn.apply', {
			...off,
			guards: [
				{ port: 5432, proto: 'tcp', via: 'host', devices: ['10.88.0.2'] },
				{ port: 9000, proto: 'udp', via: 'docker', devices: null }
			]
		});
		expect(lines('/var/lib/atc-server/vpn-guards.v4')).toEqual([
			'-I DOCKER-USER -p tcp -m conntrack --ctstate DNAT --ctorigdstport 5432 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP',
			'-I DOCKER-USER -s 10.88.0.2/32 -i wg0 -p tcp -m conntrack --ctstate DNAT --ctorigdstport 5432 --ctdir ORIGINAL -m comment --comment atc-vpn -j RETURN',
			'-I DOCKER-USER ! -i wg0 -p udp -m conntrack --ctstate DNAT --ctorigdstport 9000 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP'
		]);
		// the VPN addresses are IPv4: over IPv6 a port for chosen devices is closed to everyone
		expect(lines('/var/lib/atc-server/vpn-guards.v6')).toHaveLength(2);
		// none left: the files say so, and a removal leaves no unit
		host.answers.unshift(['iptables -w 10 -S DOCKER-USER', () => ({ stdout: '-N DOCKER-USER\n' })]);
		await callOp('vpn.apply', off);
		expect(host.files.get('/var/lib/atc-server/vpn-guards.v4')).toBe('');
	});

	it('takes the guards back from that unit when it starts again', async () => {
		host.files.set(UNIT, '[Unit]\n');
		host.files.set('/etc/atc-vpn-guards/v4', 'old rules\n');
		host.files.set(GUARDS, '[]');
		host.answers.push(['iptables -w 10 -S DOCKER-USER', () => ({ stdout: '-N DOCKER-USER\n' })]);
		await restoreDockerGuards();
		expect(host.ran).toContain('systemctl disable --now atc-vpn-guards.service');
		expect(host.removed).toEqual(expect.arrayContaining([UNIT, '/etc/atc-vpn-guards']));
		expect(host.ran).toContain('systemctl daemon-reload');
		// nothing is guarded any more: what that unit had set is looked for and taken out
		expect(host.ran).toContain('iptables -w 10 -S DOCKER-USER');
	});

	it('touches nothing of the kind on a server that never had the unit', async () => {
		await restoreDockerGuards();
		expect(host.ran.join('\n')).not.toContain('atc-vpn-guards');
		expect(host.removed).toEqual([]);
	});
});

// regression: the traffic of the devices was read with the whole status of the VPN (its
// files, its units, its firewall) every minute
describe('the devices alone', () => {
	beforeEach(() => {
		host.ran.length = 0;
		host.answers.length = 0;
	});

	it('are read with one command, and a VPN that is off is an answer', async () => {
		host.answers.push(['wg show', () => ({ code: 1 })]);
		expect(await callOp('vpn.peers', {})).toEqual({ active: false, peers: [] });
		expect(host.ran).toHaveLength(1);
		expect(host.ran[0]).toMatch(/^wg show \S+ dump$/);
	});
});
