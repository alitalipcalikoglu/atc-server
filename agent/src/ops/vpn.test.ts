import { describe, expect, it } from 'vitest';
import { taggedPlan, taggedRuleArgs } from '../os/ufw.ts';
import { exec } from '../exec.ts';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { join } from 'node:path';
import {
	dockerGuardRules,
	dockerGuardScript,
	firstExisting,
	inGuardTurn,
	keepDockerGuards,
	missingGuards,
	portGuards,
	syncArgs,
	taggedDockerRules,
	vpnFirewallRules,
	VPN_TAG,
	portPacketCount,
	addsGuard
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
	// regression: a port rule for one device let every device on wg0 reach the port
	it('lets in only the devices a rule names, ahead of the deny for everyone else', () => {
		const rules = vpnFirewallRules({
			...base,
			guards: [
				{ port: 3001, proto: 'tcp', via: 'host', devices: ['10.88.0.3', '10.88.0.2'] },
				{ port: 8080, proto: 'tcp', via: 'docker', devices: null }
			]
		});
		expect(rules).toEqual([
			{ action: 'allow', port: 3001, proto: 'tcp', iface: 'wg0', first: true, from: '10.88.0.2' },
			{ action: 'allow', port: 3001, proto: 'tcp', iface: 'wg0', first: true, from: '10.88.0.3' },
			{ action: 'deny', port: 3001, proto: 'tcp', first: true },
			// a container port too: docker-proxy serves it (over IPv6 above all) through the host input
			{ action: 'allow', port: 8080, proto: 'tcp', iface: 'wg0', first: true },
			{ action: 'deny', port: 8080, proto: 'tcp', first: true },
			{ action: 'allow', port: 51820, proto: 'udp' },
			{ action: 'allow', port: 53, proto: 'any', iface: 'wg0' }
		]);
		expect(taggedRuleArgs(rules[0]!, VPN_TAG, true).join(' ')).toBe(
			'insert 1 allow in on wg0 from 10.88.0.2 to any port 3001 proto tcp comment atc-vpn'
		);
		expect(taggedRuleArgs(rules[3]!, VPN_TAG, true).join(' ')).toBe(
			'insert 1 allow in on wg0 to any port 8080 proto tcp comment atc-vpn'
		);
		// a rule with no device left (or the VPN off) only closes the port
		expect(
			vpnFirewallRules({
				...base,
				enabled: false,
				guards: [{ port: 3001, proto: 'tcp', via: 'host', devices: [] }]
			})
		).toEqual([{ action: 'deny', port: 3001, proto: 'tcp', first: true }]);
	});

	it('changes ufw rules without a moment in which a port is open', () => {
		const a = { action: 'allow', port: 3001, proto: 'tcp', iface: 'wg0', first: true } as const;
		const deny = { action: 'deny', port: 3001, proto: 'tcp', first: true } as const;
		const one = { ...a, from: '10.88.0.2' };
		const plan = taggedPlan([a, deny], [one, deny]);
		// the new allow goes in before the old one goes; the deny stays where it is
		expect(plan).toEqual({ clearFirst: false, add: [one], remove: [a] });
		// rules set by an older agent are unknown: only then is everything replaced
		expect(taggedPlan(null, [one, deny]).clearFirst).toBe(true);
	});

	// regression: only a device's own address passed, every other VPN device and IPv6 were let in
	it('drops a published container port for all but the devices let in, IPv6 too', () => {
		const g = { port: 8080, proto: 'tcp' as const, via: 'docker' as const, devices: ['10.88.0.2'] };
		expect(dockerGuardRules(g, false).map((r) => r.join(' '))).toEqual([
			'-p tcp -m conntrack --ctstate DNAT --ctorigdstport 8080 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP',
			'-s 10.88.0.2/32 -i wg0 -p tcp -m conntrack --ctstate DNAT --ctorigdstport 8080 --ctdir ORIGINAL -m comment --comment atc-vpn -j RETURN'
		]);
		// the VPN addresses are IPv4: over IPv6 the port is closed to everyone
		expect(dockerGuardRules(g, true)).toHaveLength(1);
		expect(dockerGuardRules({ ...g, devices: null }, false)[0]!.slice(0, 3)).toEqual([
			'!',
			'-i',
			'wg0'
		]);
	});

	// regression: the old rules were deleted one by one and the new ones added after: a gap, and a
	// failure halfway left the port open
	it('swaps the container guards in one iptables-restore transaction', () => {
		const old =
			'-A DOCKER-USER ! -i wg0 -p tcp -m conntrack --ctorigdstport 8080 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP';
		const listing = ['-N DOCKER-USER', old, '-A DOCKER-USER -j RETURN'].join('\n');
		expect(taggedDockerRules(listing)).toEqual([['-D', ...old.split(' ').slice(1)]]);
		const script = dockerGuardScript(
			listing,
			[{ port: 8080, proto: 'tcp', via: 'docker', devices: ['10.88.0.2'] }],
			false
		)!;
		const lines = script.trim().split('\n');
		expect(lines[0]).toBe('*filter');
		expect(lines.at(-1)).toBe('COMMIT');
		expect(lines[1]).toBe(old.replace('-A ', '-D '));
		// inserted at the top in turn: the drop first, so the device's return ends above it
		expect(lines[2]).toMatch(/-I DOCKER-USER -p tcp .* -j DROP$/);
		expect(lines[3]).toMatch(/-I DOCKER-USER -s 10\.88\.0\.2\/32 -i wg0 .* -j RETURN$/);
		expect(dockerGuardScript('-N DOCKER-USER\n', [], false)).toBeNull();
	});
});

// audit 2026-12-23: a port closed by its number, or the port behind a site, was closed in ufw only:
// when a container published it, Docker's own path passed ufw by and the port stayed open
describe('guards on the path of Docker', () => {
	const host = (port: number, devices: string[] | null) =>
		({ port, proto: 'tcp', via: 'host', devices }) as const;
	const own = (port: number, devices: string[] | null) =>
		({ port, proto: 'tcp', via: 'docker', devices }) as const;

	it('holds one entry a port, with the devices of every rule on it', () => {
		expect(
			portGuards([
				host(9000, ['10.88.0.3']),
				own(9000, ['10.88.0.2']),
				host(22, []),
				host(5432, ['10.88.0.2']),
				host(5432, null)
			])
		).toEqual([
			{ port: 9000, proto: 'tcp', via: 'docker', devices: ['10.88.0.2', '10.88.0.3'] },
			{ port: 22, proto: 'tcp', via: 'host', devices: [] },
			{ port: 5432, proto: 'tcp', via: 'host', devices: null }
		]);
	});

	it('closes a port that is no container site of the panel on that path as well', () => {
		const script = dockerGuardScript(
			'-N DOCKER-USER\n',
			portGuards([host(5432, null), host(9000, ['10.88.0.2'])]),
			false
		)!;
		expect(script).toContain(
			'-I DOCKER-USER ! -i wg0 -p tcp -m conntrack --ctstate DNAT --ctorigdstport 5432 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP'
		);
		expect(script).toMatch(/-I DOCKER-USER -p tcp .*--ctorigdstport 9000 .*-j DROP/);
		expect(script).toMatch(
			/-I DOCKER-USER -s 10\.88\.0\.2\/32 -i wg0 .*--ctorigdstport 9000 .*-j RETURN/
		);
	});

	// what a container sends out to the same port number elsewhere is not what came for the port
	it('meets only what was sent on to a container, never what a container sends out', () => {
		for (const g of [own(8080, null), own(8080, ['10.88.0.2'])])
			for (const rule of dockerGuardRules(g, false))
				expect(rule.join(' ')).toContain('-m conntrack --ctstate DNAT --ctorigdstport 8080');
	});

	it('takes the rules of an older version out with the ones it puts in', () => {
		const old =
			'-A DOCKER-USER -p tcp -m conntrack --ctorigdstport 8080 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP';
		const lines = dockerGuardScript(`-N DOCKER-USER\n${old}\n`, [own(8080, [])], false)!.split(
			'\n'
		);
		expect(lines[1]).toBe(old.replace('-A ', '-D '));
		expect(lines[2]).toContain('--ctstate DNAT');
	});

	it('tells the ports whose drop is not in the chain', () => {
		const listing = [
			'-N DOCKER-USER',
			'-A DOCKER-USER -s 10.88.0.3/32 -i wg0 -p tcp -m conntrack --ctstate DNAT --ctorigdstport 18091 --ctdir ORIGINAL -m comment --comment atc-vpn -j RETURN',
			'-A DOCKER-USER -p tcp -m conntrack --ctstate DNAT --ctorigdstport 18091 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP',
			// somebody else's rule on the port of another guard does not count
			'-A DOCKER-USER -p tcp -m conntrack --ctorigdstport 1809 --ctdir ORIGINAL -j DROP',
			'-A DOCKER-USER -p udp -m conntrack --ctstate DNAT --ctorigdstport 9000 --ctdir ORIGINAL -m comment --comment atc-vpn -j DROP',
			'-A DOCKER-USER -j RETURN'
		].join('\n');
		const guards = [own(18091, ['10.88.0.3']), host(1809, null), host(9000, null)];
		expect(missingGuards(listing, guards).map((g) => g.port)).toEqual([1809, 9000]);
		expect(missingGuards(listing, [own(18091, null)])).toEqual([]);
		expect(missingGuards('-N DOCKER-USER\n', guards)).toHaveLength(3);
	});
});

describe('vpn link', () => {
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

describe('vpn container guards across Docker restarts', () => {
	/** A stand-in for dockerd: an event stream that stays open until the daemon stops. */
	function fakeDaemon(socketPath: string) {
		const open = new Set<import('node:http').ServerResponse>();
		const server = createServer((req, res) => {
			expect(req.url).toContain('/events');
			res.writeHead(200, { 'content-type': 'application/json' });
			res.write('');
			open.add(res);
		});
		return {
			start: () => new Promise<void>((r) => server.listen(socketPath, r)),
			stop: () =>
				new Promise<void>((r) => {
					for (const res of open) res.destroy();
					open.clear();
					server.close(() => r());
				})
		};
	}
	const until = async (cond: () => boolean) => {
		for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
		expect(cond()).toBe(true);
	};

	// regression: the agent set the guards once at its start; Docker started after it (a reboot) or
	// restarted later left the published ports open until the next VPN change
	it('sets the guards each time Docker comes up, and stops once none are wanted', async () => {
		const socketPath = join(mkdtempSync(join(tmpdir(), 'atc-dockerd-')), 'docker.sock');
		let applied = 0;
		let wanted = true;
		const daemon = fakeDaemon(socketPath);
		// Docker not up yet: the keeper waits for it
		const keep = keepDockerGuards({
			socketPath,
			backoffMs: [20, 40],
			apply: () => {
				applied++;
				return Promise.resolve(wanted ? 'set' : 'none');
			}
		});
		await new Promise((r) => setTimeout(r, 60));
		expect(applied).toBe(0);
		await daemon.start();
		await until(() => applied === 1);
		// Docker restarts
		await daemon.stop();
		await daemon.start();
		await until(() => applied === 2);
		// the guards went: the stream is let go after the next start
		wanted = false;
		await daemon.stop();
		await daemon.start();
		await until(() => applied === 3);
		await daemon.stop();
		await daemon.start();
		await new Promise((r) => setTimeout(r, 150));
		expect(applied).toBe(3);
		keep.stop();
		await daemon.stop();
	});
});

// audit 2026-12-23: guards that could not be set (a held iptables lock, a chain not there yet) were
// logged and counted as set: nothing tried again until Docker's next start, the port stayed open
describe('guards that could not be set', () => {
	const until = async (cond: () => boolean) => {
		for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
		expect(cond()).toBe(true);
	};
	const daemonAt = async (socketPath: string) => {
		const open = new Set<import('node:http').ServerResponse>();
		const server = createServer((_req, res) => {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.write('');
			open.add(res);
		});
		await new Promise<void>((r) => server.listen(socketPath, r));
		return () =>
			new Promise<void>((r) => {
				for (const res of open) res.destroy();
				server.close(() => r());
			});
	};

	it('are tried again with a growing wait until they stand, with Docker running all along', async () => {
		const socketPath = join(mkdtempSync(join(tmpdir(), 'atc-dockerd-')), 'docker.sock');
		const stopDaemon = await daemonAt(socketPath);
		const at: number[] = [];
		const keep = keepDockerGuards({
			socketPath,
			backoffMs: [20, 200],
			apply: () => {
				at.push(Date.now());
				// the first two fail, one of them by throwing
				if (at.length === 1) return Promise.resolve('failed');
				if (at.length === 2) return Promise.reject(new Error('iptables: lock held'));
				return Promise.resolve('set');
			}
		});
		await until(() => at.length === 3);
		// the second wait is longer than the first
		expect(at[2]! - at[1]!).toBeGreaterThan(at[1]! - at[0]! - 5);
		// they stand: nothing more is tried
		await new Promise((r) => setTimeout(r, 250));
		expect(at).toHaveLength(3);
		keep.stop();
		await stopDaemon();
	});

	it('are not tried any more once the watch is stopped', async () => {
		const socketPath = join(mkdtempSync(join(tmpdir(), 'atc-dockerd-')), 'docker.sock');
		const stopDaemon = await daemonAt(socketPath);
		let applied = 0;
		const keep = keepDockerGuards({
			socketPath,
			backoffMs: [30, 60],
			apply: () => {
				applied++;
				return Promise.resolve('failed');
			}
		});
		await until(() => applied >= 2);
		keep.stop();
		const then = applied;
		await new Promise((r) => setTimeout(r, 200));
		expect(applied).toBe(then);
		await stopDaemon();
	});
});

// regression (live check): the first guard and the watch on Docker applied side by side and every
// rule stood twice in DOCKER-USER
describe('guard changes', () => {
	it('run one after another, and a failed one does not hold up the next', async () => {
		const steps: string[] = [];
		const work =
			(name: string, fail = false) =>
			async () => {
				steps.push(`${name} reads`);
				await new Promise((r) => setTimeout(r, 5));
				steps.push(`${name} writes`);
				if (fail) throw new Error(name);
				return name;
			};
		const a = inGuardTurn(work('a', true));
		const b = inGuardTurn(work('b'));
		await expect(a).rejects.toThrow('a');
		expect(await b).toBe('b');
		expect(steps).toEqual(['a reads', 'a writes', 'b reads', 'b writes']);
	});
});

// regression (audit): with the firewall off a VPN rule could not be taken back, or stayed in ufw
describe('guards while the firewall is off', () => {
	const deny = (port: number) => ({ action: 'deny' as const, port, proto: 'tcp' as const });
	const allow = { action: 'allow' as const, port: 51820, proto: 'udp' as const };
	it('tells a new guard from one kept or taken away', () => {
		expect(addsGuard([deny(22), deny(3900)], [deny(22), allow])).toBe(false);
		expect(addsGuard([deny(22)], [])).toBe(false);
		expect(addsGuard([deny(22)], [deny(22), deny(8080)])).toBe(true);
		expect(addsGuard(null, [allow])).toBe(false);
		expect(addsGuard(null, [deny(22)])).toBe(true);
	});
});
