// WireGuard: the wg0 interface (wg-quick), its devices, the private DNS (dnsmasq on the VPN address
// only) and the guards that keep VPN-only ports closed to everything but the devices let in. Keys arrive in the
// request frame and go only into root-only files or stdin: never argv, never the log. Research:
// docs/research/wireguard.md.
import { writeDurable } from '../os/system-file.ts';
import http from 'node:http';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { hasIpv6, hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { forgetStarts } from '../os/units.ts';
import { jobStep } from './stream.ts';
import { log } from '../log.ts';
import { DOCKER_SOCKET, installed as dockerInstalled } from './docker.ts';
import type { TaggedRule } from '../os/types.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { hasChain, rulesOnTheWay } from '../os/rule-path.ts';
import { guardState, type GuardPath } from './vpn-guard-state.ts';
import {
	RESOLV_FILES,
	VPN_INTERFACE,
	dnsmasqConf,
	parseDump,
	serverConf
} from '../../../src/lib/shared/vpn.ts';

const WG_DIR = '/etc/wireguard';
const WG_CONF = `${WG_DIR}/${VPN_INTERFACE}.conf`;
const WG_UNIT = `wg-quick@${VPN_INTERFACE}`;
const DNS_UNIT = 'atc-vpn-dns';
const DNS_CONF = '/etc/atc-server/vpn-dns.conf';
const DNS_UNIT_FILE = `/etc/systemd/system/${DNS_UNIT}.service`;
/** The ports to drop outside wg0 on Docker's path, kept so the agent sets them again after a reboot. */
const GUARD_STATE = '/var/lib/atc-server/vpn-guards.json';
/**
 * The same guards as the rules themselves (IPv4, IPv6), a line each: what install/uninstall.sh
 * leaves to a unit of its own when the panel is taken off the server and no agent is there to set
 * them after a reboot (install/vpn-guards.sh reads them).
 */
export const GUARD_RULES = [
	'/var/lib/atc-server/vpn-guards.v4',
	'/var/lib/atc-server/vpn-guards.v6'
];
/** The comment on every firewall rule the VPN owns. */
export const VPN_TAG = 'atc-vpn';

type Guard = OpParams<'vpn.apply'>['guards'][number];

async function writeSecretFile(path: string, content: string, mode: number): Promise<void> {
	await writeDurable(path, content, { mode });
}

const systemctl = (args: string[], okCodes: number[] = [0]) =>
	exec('systemctl', args, { timeoutMs: 60_000, okCodes });

async function linkUp(): Promise<boolean> {
	return (await exec('ip', ['link', 'show', VPN_INTERFACE], { okCodes: [0, 1] })).code === 0;
}

/**
 * Stops a unit and takes it out of the start-up, and returns only when it is down. A unit systemd
 * does not know (`LoadState=not-found`) has nothing to stop. Audit 2026-12-23: the exit codes 1 and
 * 5 of `disable --now` counted as stopped, so a VPN that did not stop was reported off, and removing
 * it deleted the configuration `wg-quick down` needs to take the interface away.
 */
async function stopUnit(unit: string, stillUp?: () => Promise<boolean>): Promise<void> {
	const stop = await systemctl(['disable', '--now', unit], [0, 1, 5]);
	const show = (await systemctl(['show', '-p', 'LoadState', '-p', 'ActiveState', unit])).stdout;
	const known = !/^LoadState=not-found$/m.test(show);
	const running = known && /^ActiveState=(active|activating|reloading|deactivating)$/m.test(show);
	if (running || (await stillUp?.()))
		throw new AgentError(
			'exec_failed',
			`${unit} is still running: ${stop.stderr.trim() || 'it did not stop'}`,
			{ reason: 'vpn_still_up', unit }
		);
}

/** The interface down for good: by its unit, and by hand when the unit could not do it. */
async function stopLink(): Promise<void> {
	await stopUnit(WG_UNIT, async () => {
		if (!(await linkUp())) return false;
		// the unit failed to take it down (or never held it): without the interface nobody connects
		await exec('ip', ['link', 'delete', 'dev', VPN_INTERFACE], { okCodes: [0, 1] });
		return linkUp();
	});
}

/** The `Address` and `ListenPort` lines: a change of either needs the interface restarted. */
const linkShape = (conf: string): string =>
	conf
		.split('\n')
		.filter((l) => /^(Address|ListenPort)\s*=/.test(l))
		.join('\n');

/** The first of `paths` that exists (a link to a missing file does not). */
export async function firstExisting(paths: readonly string[]): Promise<string | null> {
	for (const path of paths)
		if (
			await access(path).then(
				() => true,
				() => false
			)
		)
			return path;
	return null;
}

export function dnsUnit(): string {
	return [
		'# Written by ATC Server.',
		'[Unit]',
		'Description=ATC Server private DNS on the VPN',
		`After=${WG_UNIT}.service`,
		`BindsTo=${WG_UNIT}.service`,
		'',
		'[Service]',
		`ExecStart=/usr/sbin/dnsmasq --keep-in-foreground --conf-file=${DNS_CONF}`,
		'Restart=on-failure',
		'',
		'[Install]',
		`WantedBy=${WG_UNIT}.service`,
		''
	].join('\n');
}

/**
 * One entry a port: the devices of every guard on it (all of wg0 when one of them says so), and
 * `docker` when one of them is a container's own port.
 */
export function portGuards(guards: readonly Guard[]): Guard[] {
	const out = new Map<string, Guard>();
	for (const g of guards) {
		const key = `${g.port}/${g.proto}`;
		const had = out.get(key);
		out.set(key, {
			port: g.port,
			proto: g.proto,
			via: g.via === 'docker' || had?.via === 'docker' ? 'docker' : 'host',
			devices:
				g.devices === null || had?.devices === null
					? null
					: [...new Set([...(had?.devices ?? []), ...g.devices])].sort()
		});
	}
	return [...out.values()];
}

/** The ufw rules of the VPN: its UDP port, DNS on wg0, and for each guarded port (a published
 * container port too: docker-proxy serves it through the host's own input, over IPv6 above all) an
 * allow per device let in, or for all of wg0, ahead of a deny for everyone else. */
export function vpnFirewallRules(p: OpParams<'vpn.apply'>): TaggedRule[] {
	const rules: TaggedRule[] = [];
	for (const g of portGuards(p.guards)) {
		const base = { port: g.port, proto: g.proto, iface: VPN_INTERFACE, first: true } as const;
		if (g.devices === null) rules.push({ action: 'allow', ...base });
		else for (const from of g.devices) rules.push({ action: 'allow', ...base, from });
		rules.push({ action: 'deny', port: g.port, proto: g.proto, first: true });
	}
	if (p.enabled) {
		rules.push({ action: 'allow', port: p.port, proto: 'udp' });
		if (p.dns.enabled)
			rules.push({ action: 'allow', port: 53, proto: 'any', iface: VPN_INTERFACE });
	}
	return rules;
}

/**
 * What came for a port and was sent on to a container (`DNAT`): that is how a published port is
 * reached from outside. Without that word the rule also met what containers send out to the same
 * port number elsewhere, and dropped it.
 */
const match = (g: Guard): string[] => [
	'-p',
	g.proto,
	'-m',
	'conntrack',
	'--ctstate',
	'DNAT',
	'--ctorigdstport',
	String(g.port),
	'--ctdir',
	'ORIGINAL',
	'-m',
	'comment',
	'--comment',
	VPN_TAG
];

/**
 * The DOCKER-USER rules of one guarded port, in the order they are inserted at the
 * top (so the last comes first): the drop, then above it a return for each device let in. A port
 * for all of wg0 drops what does not come in on wg0. The VPN addresses are IPv4: over IPv6 nobody
 * is let in but wg0 as a whole.
 */
export function dockerGuardRules(g: Guard, v6: boolean): string[][] {
	if (g.devices === null) return [['!', '-i', VPN_INTERFACE, ...match(g), '-j', 'DROP']];
	return [
		[...match(g), '-j', 'DROP'],
		...(v6
			? []
			: g.devices.map((a) => ['-s', `${a}/32`, '-i', VPN_INTERFACE, ...match(g), '-j', 'RETURN']))
	];
}

/** The DOCKER-USER rules this agent added, from `iptables -S DOCKER-USER`, as deletions. */
export function taggedDockerRules(listing: string): string[][] {
	return listing
		.split('\n')
		.filter((l) => l.startsWith('-A DOCKER-USER') && l.includes(`--comment ${VPN_TAG}`))
		.map((l) => ['-D', ...l.split(/\s+/).slice(1)]);
}

/**
 * One `iptables-restore --noflush` input that takes the old rules out and puts the new ones in: it
 * is committed at once or not at all, so no packet ever sees the chain without its guards and a
 * failure halfway leaves the old rules standing. null when nothing changes.
 */
export function dockerGuardScript(
	listing: string,
	guards: readonly Guard[],
	v6: boolean
): string | null {
	const lines = [
		...taggedDockerRules(listing).map((a) => a.join(' ')),
		...guardInserts(guards, v6)
	];
	return lines.length ? ['*filter', ...lines, 'COMMIT', ''].join('\n') : null;
}

/** The guards as the lines that put them at the top of DOCKER-USER, in the order they are given. */
export const guardInserts = (guards: readonly Guard[], v6: boolean): string[] =>
	guards.flatMap((g) => dockerGuardRules(g, v6).map((a) => ['-I', 'DOCKER-USER', ...a].join(' ')));

/** The stored guards; ones written before devices were known let in all of wg0. */
function parseGuards(text: string): Guard[] {
	const v = JSON.parse(text) as unknown;
	if (!Array.isArray(v)) return [];
	return (v as (Omit<Guard, 'devices'> & { devices?: string[] | null })[]).map((g) => ({
		...g,
		devices: g.devices ?? null
	}));
}

let guardTurn: Promise<unknown> = Promise.resolve();
/**
 * One guard change at a time. The first guard also starts the watch on Docker, which applies the
 * stored ones: side by side both read the chain before either wrote, so every rule stood twice, and
 * two changes taking out the same old rule would have made the second one fail.
 */
export function inGuardTurn<T>(work: () => Promise<T>): Promise<T> {
	const run = guardTurn.then(work);
	guardTurn = run.catch(() => undefined);
	return run;
}

/**
 * Sets the guards on Docker's path, in IPv4 and, where Docker filters IPv6 too, IPv6: for every
 * guarded port, not only a container's own. What a container publishes passes the host's firewall
 * by, so a port closed by its number, or the port behind a site, stayed open to everyone when a
 * container published it (audit 2026-12-23); one that starts to publish it later is closed too.
 * Container ports to guard without Docker's DOCKER-USER chain fail: they could not be closed. Any
 * other port has nothing to pass it by while the chain is missing.
 */
export const applyDockerGuards = (guards: readonly Guard[]): Promise<void> =>
	inGuardTurn(() => writeDockerGuards(guards));

async function writeDockerGuards(guards: readonly Guard[]): Promise<void> {
	const all = portGuards(guards);
	await mkdir('/var/lib/atc-server', { recursive: true });
	await writeDurable(GUARD_STATE, JSON.stringify(all));
	for (const [i, file] of GUARD_RULES.entries())
		await writeFile(
			file,
			guardInserts(all, i === 1)
				.map((line) => `${line}\n`)
				.join(''),
			{
				mode: 0o600
			}
		);
	if (all.length && (await dockerInstalled())) keepDockerGuards();
	let noChain = false;
	for (const [cmd, v6] of [
		['iptables', false],
		['ip6tables', true]
	] as const) {
		if (v6 && !(await hasIpv6())) continue;
		const list = (await hasProgram(cmd))
			? await exec(cmd, ['-w', '10', '-S', 'DOCKER-USER'], { okCodes: [0, 1] })
			: null;
		if (!list || list.code !== 0) {
			// said after IPv6 had its turn: what can be closed there is
			noChain ||= !v6;
			continue;
		}
		const script = dockerGuardScript(list.stdout, all, v6);
		if (script)
			await exec(`${cmd}-restore`, ['-w', '10', '--noflush'], { input: script, timeoutMs: 30_000 });
	}
	if (noChain && all.some((g) => g.via === 'docker'))
		throw new AgentError(
			'conflict',
			"Docker's DOCKER-USER chain is missing: published container ports cannot be closed to the VPN"
		);
}

/**
 * The stored guards, or why there are none to give: `null` when none were ever stored, `'unknown'`
 * when the record is there and cannot be read. That is not "no guards": taking it for that left
 * the ports open and stopped the watch.
 */
async function storedGuards(): Promise<Guard[] | null | 'unknown'> {
	try {
		return parseGuards(await readFile(GUARD_STATE, 'utf8'));
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		log.warn({ err }, 'the record of the VPN port guards cannot be read');
		return 'unknown';
	}
}

/** `none`: nothing to guard; `set`: the guards are in the chain; `failed`: they are wanted and are not. */
export type GuardsNow = 'none' | 'set' | 'failed';

/** The stored guards applied again; a failure is logged and tried again by whoever asked. */
const reapplyDockerGuards = (): Promise<GuardsNow> => inGuardTurn(rewriteDockerGuards);

async function rewriteDockerGuards(): Promise<GuardsNow> {
	const guards = await storedGuards();
	if (guards === 'unknown') return 'failed';
	if (!guards?.length) return 'none';
	try {
		await writeDockerGuards(guards);
		return 'set';
	} catch (err) {
		log.warn({ err }, 'VPN port guards not set on the path of Docker; trying again');
		return 'failed';
	}
}

let keeper: { stop: () => void } | null = null;

/**
 * While ports are guarded: a connection to Docker's event stream, which ends when the daemon stops.
 * Each time it opens (the agent started, Docker started or restarted) the guards are set again, so a
 * Docker or server restart never leaves a port open until the next VPN change. Guards that could not
 * be set are tried again with a growing wait until they are (audit 2026-12-23: one failure, a held
 * iptables lock, left them out until Docker's next start). Nothing is polled while Docker runs and
 * the guards stand; while it is down a reconnect is tried with backoff.
 */
export function keepDockerGuards(
	o: {
		socketPath?: string;
		apply?: () => Promise<GuardsNow>;
		backoffMs?: [number, number];
	} = {}
): { stop: () => void } {
	if (keeper && !o.apply) return keeper;
	const socketPath = o.socketPath ?? DOCKER_SOCKET;
	const apply = o.apply ?? reapplyDockerGuards;
	const [first, max] = o.backoffMs ?? [1000, 30_000];
	let wait = first;
	let retryWait = first;
	let stopped = false;
	let timer: NodeJS.Timeout | null = null;
	let retry: NodeJS.Timeout | null = null;
	let req: http.ClientRequest | null = null;
	const again = () => {
		req = null;
		if (stopped || timer) return;
		timer = setTimeout(() => {
			timer = null;
			connect();
		}, wait);
		timer.unref();
		wait = Math.min(wait * 2, max);
	};
	const settle = () => {
		void apply()
			.catch((): GuardsNow => 'failed')
			.then((now) => {
				if (stopped) return;
				if (now === 'none') return stop();
				if (now === 'set') {
					wait = first;
					retryWait = first;
					return;
				}
				// Docker need not start again for another try
				if (retry) return;
				retry = setTimeout(() => {
					retry = null;
					// between two connections the next one that opens does it
					if (req) settle();
				}, retryWait);
				retry.unref();
				retryWait = Math.min(retryWait * 2, max);
			});
	};
	const connect = () => {
		const filters = encodeURIComponent(JSON.stringify({ type: ['daemon'] }));
		req = http.request({ socketPath, path: `/events?filters=${filters}`, method: 'GET' }, (res) => {
			if (res.statusCode !== 200) {
				res.resume();
				res.on('end', again);
				return;
			}
			res.on('data', () => undefined);
			res.on('close', again);
			settle();
		});
		req.on('error', again);
		req.end();
	};
	const stop = () => {
		stopped = true;
		if (timer) clearTimeout(timer);
		if (retry) clearTimeout(retry);
		req?.destroy();
		if (handle === keeper) keeper = null;
	};
	const handle = { stop };
	if (!o.apply) keeper = handle;
	connect();
	return handle;
}

/** What install/uninstall.sh leaves to keep the guards while no agent is there. */
const GUARD_UNIT = 'atc-vpn-guards.service';
const GUARD_UNIT_FILE = `/etc/systemd/system/${GUARD_UNIT}`;
const GUARD_UNIT_DIR = '/etc/atc-vpn-guards';

/**
 * The agent is back on a server the panel was taken off: it keeps the guards itself again. The unit
 * that kept them meanwhile goes, or it would set the rules of that day at every start, beside or
 * against the ones of today.
 */
async function retireGuardUnit(): Promise<boolean> {
	if (!(await firstExisting([GUARD_UNIT_FILE]))) return false;
	await systemctl(['disable', '--now', GUARD_UNIT], [0, 1, 5]).catch(() => undefined);
	await rm(GUARD_UNIT_FILE, { force: true });
	await rm(GUARD_UNIT_DIR, { recursive: true, force: true });
	await systemctl(['daemon-reload']).catch(() => undefined);
	log.info('the VPN port guards are kept by the agent again');
	return true;
}

/**
 * At agent start, and when Docker has just been installed: the guards again, once Docker answers
 * (iptables rules do not survive a reboot). A record that cannot be read keeps the watch too.
 */
export async function restoreDockerGuards(): Promise<void> {
	const retired = await retireGuardUnit();
	const guards = await storedGuards();
	if ((guards === 'unknown' || guards?.length) && (await dockerInstalled())) keepDockerGuards();
	// nothing to guard any more: what that unit had set goes with it
	else if (retired && guards !== 'unknown')
		await applyDockerGuards([]).catch((err: unknown) =>
			log.warn({ err }, 'the rules the removed guard unit had set could not be taken out')
		);
}

type Faults = { open: Guard[]; shut: Guard[] };
/** What the chains say of the guards; one that is open in any of them is open. */
function faultsIn(
	guards: readonly Guard[],
	path: GuardPath,
	chains: readonly { listing: string; v6: boolean }[]
): Faults {
	const states = guards.map((g) => chains.map((c) => guardState(c.listing, g, path, c.v6)));
	return {
		open: guards.filter((_, i) => states[i]!.includes('open')),
		shut: guards.filter((_, i) => !states[i]!.includes('open') && states[i]!.includes('shut'))
	};
}

/**
 * The guards on Docker's path as they are in force, over IPv4 and IPv6, each by itself. `known` is
 * false when one of them could not be read; what the other says still counts. Without Docker's chain
 * nothing passes the host's firewall by, but for the ports a container publishes.
 */
async function dockerFaults(guards: readonly Guard[]): Promise<Faults & { known: boolean }> {
	/** The filter table; '' without the program, null when it cannot be read. */
	const read = async (cmd: string): Promise<string | null> =>
		(await hasProgram(cmd))
			? exec(cmd, ['-w', '5', '-S'], { timeoutMs: 10_000 }).then(
					(r) => r.stdout,
					() => null
				)
			: '';
	// Only a kernel without IPv6 has no such path; one that has it and no program to ask is not known
	// to be closed, like a table that could not be read (review 2026-12-25)
	const readV6 = async () =>
		!(await hasIpv6()) ? '' : (await hasProgram('ip6tables')) ? read('ip6tables') : null;
	const [v4, v6] = await Promise.all([read('iptables'), readV6()]);
	const chain = (table: string | null, six: boolean) =>
		table !== null && hasChain(table, 'DOCKER-USER')
			? [{ listing: rulesOnTheWay(table, 'FORWARD', 'DOCKER-USER'), v6: six }]
			: [];
	const said = faultsIn(guards, 'docker', [...chain(v4, false), ...chain(v6, true)]);
	const noChain = v4 !== null && !hasChain(v4, 'DOCKER-USER');
	const open = guards.filter((g) => said.open.includes(g) || (noChain && g.via === 'docker'));
	return {
		open,
		shut: said.shut.filter((g) => !open.includes(g)),
		known: v4 !== null && v6 !== null
	};
}

/**
 * The same in the host's own firewall. While it is off every guarded port is open there. `own`: by
 * its own rules alone, not by what stands before them.
 */
async function hostFaults(
	guards: readonly Guard[],
	own = false
): Promise<(Faults & { off: boolean }) | null> {
	const rules = await platform()
		.firewall.inputRules(own)
		.catch(() => null);
	if (!rules) return null;
	if (!rules.active) return { open: [...guards], shut: [], off: true };
	return {
		...faultsIn(guards, 'host', [
			{ listing: rules.v4, v6: false },
			...(rules.v6 === null ? [] : [{ listing: rules.v6, v6: true }])
		]),
		off: false
	};
}

/**
 * The guarded ports that are not closed as they should be right now, on either path. `known` is
 * false when the record or a table cannot be read: there may be more. Nothing is asked where none is
 * guarded.
 */
async function guardFaults(): Promise<Faults & { off: boolean; known: boolean }> {
	const guards = await storedGuards();
	if (guards === 'unknown') return { open: [], shut: [], off: false, known: false };
	if (!guards?.length) return { open: [], shut: [], off: false, known: true };
	const [docker, host] = await Promise.all([dockerFaults(guards), hostFaults(guards)]);
	const open = guards.filter((g) => docker.open.includes(g) || host?.open.includes(g));
	return {
		open,
		shut: guards.filter(
			(g) => !open.includes(g) && (docker.shut.includes(g) || host?.shut.includes(g))
		),
		off: host?.off ?? false,
		known: docker.known && host !== null
	};
}

/**
 * Packets let in by the ufw rules for `port`/udp, from `iptables -L ufw-user-input -v -n -x`
 * (columns: packets, bytes, target, protocol…, then `udp dpt:<port>`).
 */
export function portPacketCount(listing: string, port: number): number {
	let n = 0;
	for (const line of listing.split('\n')) {
		const cols = line.trim().split(/\s+/);
		if (cols[2] === 'ACCEPT' && cols[3] === 'udp' && new RegExp(`\\bdpt:${port}\\b`).test(line))
			n += Number(cols[0]) || 0;
	}
	return n;
}

async function portPackets(port: number): Promise<number | null> {
	let seen = false;
	let n = 0;
	for (const [cmd, chain] of [
		['iptables', 'ufw-user-input'],
		['ip6tables', 'ufw6-user-input']
	] as const) {
		const r = await exec(cmd, ['-L', chain, '-v', '-n', '-x'], {
			okCodes: [0, 1, 3],
			timeoutMs: 5_000
		}).catch(() => null);
		if (!r || r.code !== 0) continue;
		seen = true;
		n += portPacketCount(r.stdout, port);
	}
	return seen ? n : null;
}

defineOp('vpn.peers', async () => {
	// no interface is an answer too: `wg` ends with 1 and the VPN is off
	const r = await exec('wg', ['show', VPN_INTERFACE, 'dump'], {
		timeoutMs: 10_000,
		okCodes: [0, 1]
	});
	return r.code === 0 ? { active: true, peers: parseDump(r.stdout) } : { active: false, peers: [] };
});

defineOp('vpn.status', async () => {
	const installed = (await hasProgram('wg')) && (await hasProgram('dnsmasq'));
	const active = installed && (await linkUp());
	const dnsActive =
		(await exec('systemctl', ['is-active', DNS_UNIT], { okCodes: [0, 3, 4] })).code === 0;
	const configured =
		active || dnsActive || (await firstExisting([WG_CONF, DNS_UNIT_FILE])) !== null;
	// the guards stand with the VPN off too: a VPN-only port stays closed then, it never opens
	const faults = await guardFaults();
	const ports = (list: readonly Guard[]) => list.map((g) => ({ port: g.port, proto: g.proto }));
	const guards = {
		unguarded: ports(faults.open),
		shut: ports(faults.shut),
		firewallOff: faults.off,
		guardsKnown: faults.known
	};
	if (!active)
		return { installed, active, configured, dnsActive, port: null, peers: [], ...guards };
	const dump = (await exec('wg', ['show', VPN_INTERFACE, 'dump'], { timeoutMs: 10_000 })).stdout;
	// the first line holds the interface's private key: only its port is read
	const port = Number(dump.split('\n')[0]?.split('\t')[2]) || null;
	const packets = port ? await portPackets(port) : null;
	return {
		installed,
		active,
		configured,
		dnsActive,
		port,
		portPackets: packets,
		peers: parseDump(dump),
		...guards
	};
});

defineOp('vpn.install', async (_p, ctx) => {
	const step = jobStep(ctx);
	const { packages, vpnPackages } = platform();
	await packages.refresh(step);
	await packages.install(vpnPackages, step);
	ctx.emit('log', { line: 'WireGuard tools and dnsmasq installed' });
	return { ok: true as const };
});

/**
 * `wg syncconf` fed from the file just written, as wg-quick(8) shows. Not `/dev/stdin`: Node hands a
 * child its stdin as a socket, which `wg` cannot open (it failed with exit 1 on every device change).
 */
export const syncArgs = (iface: string): string[] => [
	'-c',
	'wg syncconf "$1" <(wg-quick strip "$1")',
	'atc-vpn',
	iface
];

/** Whether `want` shuts a port that the rules set before did not. */
export function addsGuard(
	before: readonly TaggedRule[] | null,
	want: readonly TaggedRule[]
): boolean {
	const key = (r: TaggedRule) => `${r.port}/${r.proto}`;
	const had = new Set((before ?? []).filter((r) => r.action === 'deny').map(key));
	return want.some((r) => r.action === 'deny' && !had.has(key(r)));
}

defineOp('vpn.apply', async (p) => {
	if (!(await hasProgram('wg'))) throw new AgentError('not_found', 'WireGuard is not installed');
	if (p.enabled) {
		await mkdir(WG_DIR, { recursive: true, mode: 0o700 });
		const before = await readFile(WG_CONF, 'utf8').catch(() => '');
		const next = serverConf(p);
		await writeSecretFile(WG_CONF, next, 0o600);
		if ((await linkUp()) && linkShape(before) === linkShape(next))
			// devices changed only: the link stays up for everyone else
			await exec('bash', syncArgs(VPN_INTERFACE), { timeoutMs: 15_000 });
		else {
			await systemctl(['enable', WG_UNIT]);
			await forgetStarts(WG_UNIT);
			await systemctl(['restart', WG_UNIT]);
		}
	} else await stopLink();

	if (p.enabled && p.dns.enabled) {
		// systemd-resolved's list is only there where it runs: dnsmasq refuses to start on a missing file
		const conf = dnsmasqConf({
			address: p.address,
			names: p.dns.names,
			resolvFile: await firstExisting(RESOLV_FILES)
		});
		const unit = dnsUnit();
		const changed =
			(await readFile(DNS_CONF, 'utf8').catch(() => '')) !== conf ||
			(await readFile(DNS_UNIT_FILE, 'utf8').catch(() => '')) !== unit;
		await writeSecretFile(DNS_CONF, conf, 0o644);
		await writeSecretFile(DNS_UNIT_FILE, unit, 0o644);
		await systemctl(['daemon-reload']);
		await systemctl(['enable', DNS_UNIT]);
		await forgetStarts(DNS_UNIT);
		await systemctl([changed ? 'restart' : 'start', DNS_UNIT]);
	} else await stopUnit(DNS_UNIT);

	const { firewall } = platform();
	const fw = await firewall.status();
	const rules = vpnFirewallRules(p);
	// a newly guarded port would stay open with the firewall off; taking guards away, or the ones
	// that were there before it was turned off, change nothing about that
	if (!fw.active && addsGuard(await firewall.tagged(VPN_TAG), rules))
		throw new AgentError('conflict', 'the firewall is off: VPN-only ports cannot be closed');
	await applyDockerGuards(p.guards);
	// off as well: ufw keeps the rules and a stale one would shut SSH the day it is turned on again
	if (fw.installed) await firewall.setTagged(VPN_TAG, rules);
	// Only what changed was set. A rule that was taken out by hand, or lost its place to a wider one,
	// is not a change, and ufw does not move a rule it holds: those go and are set again, at the top.
	// The other ports keep theirs meanwhile, and one that only shuts a device out keeps its drop
	if (fw.active && p.guards.length) {
		const now = await hostFaults(portGuards(p.guards), true);
		const at = (list: readonly Guard[], r: TaggedRule) =>
			list.some((g) => g.port === r.port && g.proto === r.proto);
		const sound = rules.filter(
			(r) => !now || !(at(now.open, r) || (r.action === 'allow' && at(now.shut, r)))
		);
		if (sound.length < rules.length) {
			await firewall.setTagged(VPN_TAG, sound);
			await firewall.setTagged(VPN_TAG, rules);
		}
	}
	return { ok: true as const, active: p.enabled && (await linkUp()) };
});

defineOp('vpn.remove', async () => {
	// both down before a file goes: what still runs keeps its configuration, to be stopped by
	await stopUnit(DNS_UNIT);
	await stopLink();
	await rm(DNS_UNIT_FILE, { force: true });
	await rm(DNS_CONF, { force: true });
	await rm(WG_CONF, { force: true });
	await systemctl(['daemon-reload']);
	await applyDockerGuards([]);
	keeper?.stop();
	const { firewall } = platform();
	if ((await firewall.status()).installed) await firewall.setTagged(VPN_TAG, []);
	return { ok: true as const };
});
