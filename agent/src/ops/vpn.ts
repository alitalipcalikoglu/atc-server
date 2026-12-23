// WireGuard: the wg0 interface (wg-quick), its devices, the private DNS (dnsmasq on the VPN address
// only) and the guards that keep VPN-only ports closed to everything but the devices let in. Keys arrive in the
// request frame and go only into root-only files or stdin: never argv, never the log. Research:
// docs/research/wireguard.md.
import http from 'node:http';
import { access, mkdir, readFile, rm, writeFile, chmod, rename } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { forgetStarts } from '../os/units.ts';
import { jobStep } from './stream.ts';
import { log } from '../log.ts';
import { DOCKER_SOCKET } from './docker.ts';
import type { TaggedRule } from '../os/types.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import type { OpParams } from '../../../src/lib/shared/agent/ops.ts';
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
/** The container ports to drop outside wg0, kept so the agent sets them again after a reboot. */
const GUARD_STATE = '/var/lib/atc-server/vpn-guards.json';
/** The comment on every firewall rule the VPN owns. */
export const VPN_TAG = 'atc-vpn';

type Guard = OpParams<'vpn.apply'>['guards'][number];

async function writeSecretFile(path: string, content: string, mode: number): Promise<void> {
	const tmp = `${path}.tmp`;
	await writeFile(tmp, content, { mode });
	await chmod(tmp, mode);
	await rename(tmp, path);
}

const systemctl = (args: string[], okCodes: number[] = [0]) =>
	exec('systemctl', args, { timeoutMs: 60_000, okCodes });

async function linkUp(): Promise<boolean> {
	return (await exec('ip', ['link', 'show', VPN_INTERFACE], { okCodes: [0, 1] })).code === 0;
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

/** The ufw rules of the VPN: its UDP port, DNS on wg0, and for each guarded port (a published
 * container port too: docker-proxy serves it through the host's own input, over IPv6 above all) an
 * allow per device let in, or for all of wg0, ahead of a deny for everyone else. */
export function vpnFirewallRules(p: OpParams<'vpn.apply'>): TaggedRule[] {
	const rules: TaggedRule[] = [];
	const seen = new Set<string>();
	for (const g of p.guards) {
		const key = `${g.port}/${g.proto}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const same = p.guards.filter((x) => x.port === g.port && x.proto === g.proto);
		const devices = same.some((x) => x.devices === null)
			? null
			: [...new Set(same.flatMap((x) => x.devices ?? []))].sort();
		const base = { port: g.port, proto: g.proto, iface: VPN_INTERFACE, first: true } as const;
		if (devices === null) rules.push({ action: 'allow', ...base });
		else for (const from of devices) rules.push({ action: 'allow', ...base, from });
		rules.push({ action: 'deny', port: g.port, proto: g.proto, first: true });
	}
	if (p.enabled) {
		rules.push({ action: 'allow', port: p.port, proto: 'udp' });
		if (p.dns.enabled)
			rules.push({ action: 'allow', port: 53, proto: 'any', iface: VPN_INTERFACE });
	}
	return rules;
}

const match = (g: Guard): string[] => [
	'-p',
	g.proto,
	'-m',
	'conntrack',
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
 * The DOCKER-USER rules of one published container port, in the order they are inserted at the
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
		...guards.flatMap((g) =>
			dockerGuardRules(g, v6).map((a) => ['-I', 'DOCKER-USER', ...a].join(' '))
		)
	];
	return lines.length ? ['*filter', ...lines, 'COMMIT', ''].join('\n') : null;
}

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
 * Sets the container port guards in IPv4 and, where Docker filters IPv6 too, IPv6. Container ports
 * to guard without Docker's DOCKER-USER chain fail: they could not be closed. Without any, a missing
 * chain has nothing to hold.
 */
export const applyDockerGuards = (guards: readonly Guard[]): Promise<void> =>
	inGuardTurn(() => writeDockerGuards(guards));

async function writeDockerGuards(guards: readonly Guard[]): Promise<void> {
	const docker = guards.filter((g) => g.via === 'docker');
	await mkdir('/var/lib/atc-server', { recursive: true });
	await writeFile(GUARD_STATE, JSON.stringify(docker));
	if (docker.length) keepDockerGuards();
	for (const [cmd, v6] of [
		['iptables', false],
		['ip6tables', true]
	] as const) {
		const list = (await hasProgram(cmd))
			? await exec(cmd, ['-w', '10', '-S', 'DOCKER-USER'], { okCodes: [0, 1] })
			: null;
		if (!list || list.code !== 0) {
			if (!v6 && docker.length)
				throw new AgentError(
					'conflict',
					"Docker's DOCKER-USER chain is missing: published container ports cannot be closed to the VPN"
				);
			continue;
		}
		const script = dockerGuardScript(list.stdout, docker, v6);
		if (script)
			await exec(`${cmd}-restore`, ['-w', '10', '--noflush'], { input: script, timeoutMs: 30_000 });
	}
}

/** The stored guards applied again; a failure is logged, the next Docker start tries again. */
const reapplyDockerGuards = (): Promise<boolean> => inGuardTurn(rewriteDockerGuards);

async function rewriteDockerGuards(): Promise<boolean> {
	const text = await readFile(GUARD_STATE, 'utf8').catch(() => null);
	if (!text) return false;
	try {
		const guards = parseGuards(text);
		if (!guards.length) return false;
		await writeDockerGuards(guards);
		return true;
	} catch (err) {
		log.warn({ err }, 'VPN container guards not set');
		return true;
	}
}

let keeper: { stop: () => void } | null = null;

/**
 * While container ports are guarded: a connection to Docker's event stream, which ends when the
 * daemon stops. Each time it opens (the agent started, Docker started or restarted) the guards are
 * set again, so a Docker or server restart never leaves a port open until the next VPN change.
 * Nothing is polled while Docker runs; while it is down a reconnect is tried with backoff.
 */
export function keepDockerGuards(
	o: {
		socketPath?: string;
		apply?: () => Promise<boolean>;
		backoffMs?: [number, number];
	} = {}
): { stop: () => void } {
	if (keeper && !o.apply) return keeper;
	const socketPath = o.socketPath ?? DOCKER_SOCKET;
	const apply = o.apply ?? reapplyDockerGuards;
	const [first, max] = o.backoffMs ?? [1000, 30_000];
	let wait = first;
	let stopped = false;
	let timer: NodeJS.Timeout | null = null;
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
			void apply().then((wanted) => {
				if (!wanted) stop();
				else wait = first;
			});
		});
		req.on('error', again);
		req.end();
	};
	const stop = () => {
		stopped = true;
		if (timer) clearTimeout(timer);
		req?.destroy();
		if (handle === keeper) keeper = null;
	};
	const handle = { stop };
	if (!o.apply) keeper = handle;
	connect();
	return handle;
}

/** At agent start: the guards again, once Docker answers (iptables rules do not survive a reboot). */
export async function restoreDockerGuards(): Promise<void> {
	const text = await readFile(GUARD_STATE, 'utf8').catch(() => null);
	if (text && parseGuards(text).length) keepDockerGuards();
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

defineOp('vpn.status', async () => {
	const installed = (await hasProgram('wg')) && (await hasProgram('dnsmasq'));
	const active = installed && (await linkUp());
	const dnsActive =
		(await exec('systemctl', ['is-active', DNS_UNIT], { okCodes: [0, 3, 4] })).code === 0;
	const configured =
		active || dnsActive || (await firstExisting([WG_CONF, DNS_UNIT_FILE])) !== null;
	if (!active) return { installed, active, configured, dnsActive, port: null, peers: [] };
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
		peers: parseDump(dump)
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
	} else await systemctl(['disable', '--now', WG_UNIT], [0, 1, 5]);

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
	} else await systemctl(['disable', '--now', DNS_UNIT], [0, 1, 5]);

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
	return { ok: true as const, active: p.enabled && (await linkUp()) };
});

defineOp('vpn.remove', async () => {
	await systemctl(['disable', '--now', DNS_UNIT], [0, 1, 5]);
	await systemctl(['disable', '--now', WG_UNIT], [0, 1, 5]);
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
