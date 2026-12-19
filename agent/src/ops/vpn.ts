// WireGuard: the wg0 interface (wg-quick), its devices, the private DNS (dnsmasq on the VPN address
// only) and the guards that keep VPN-only ports closed to everything but wg0. Keys arrive in the
// request frame and go only into root-only files or stdin: never argv, never the log. Research:
// docs/research/wireguard.md.
import { access, mkdir, readFile, rm, writeFile, chmod, rename } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { jobStep } from './stream.ts';
import { log } from '../log.ts';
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

/** The ufw rules of the VPN: its UDP port, DNS on wg0, and for each guarded host port an allow on
 * wg0 ahead of a deny for everyone else. */
export function vpnFirewallRules(p: OpParams<'vpn.apply'>): TaggedRule[] {
	const rules: TaggedRule[] = [];
	for (const g of p.guards.filter((x) => x.via === 'host'))
		rules.push(
			{ action: 'allow', port: g.port, proto: g.proto, iface: VPN_INTERFACE, first: true },
			{ action: 'deny', port: g.port, proto: g.proto, first: true }
		);
	if (p.enabled) {
		rules.push({ action: 'allow', port: p.port, proto: 'udp' });
		if (p.dns.enabled)
			rules.push({ action: 'allow', port: 53, proto: 'any', iface: VPN_INTERFACE });
	}
	return rules;
}

/** iptables arguments that drop a published container port for everything but wg0. */
export const dockerGuardArgs = (g: Guard, op: '-I' | '-D'): string[] => [
	op,
	'DOCKER-USER',
	'!',
	'-i',
	VPN_INTERFACE,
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
	VPN_TAG,
	'-j',
	'DROP'
];

/** The DOCKER-USER rules this agent added, from `iptables -S DOCKER-USER`, as deletions. */
export function taggedDockerRules(listing: string): string[][] {
	return listing
		.split('\n')
		.filter((l) => l.startsWith('-A DOCKER-USER') && l.includes(`--comment ${VPN_TAG}`))
		.map((l) => ['-D', ...l.split(/\s+/).slice(1)]);
}

/** Sets the container port guards; nothing to do where Docker (its DOCKER-USER chain) is absent. */
export async function applyDockerGuards(guards: readonly Guard[]): Promise<void> {
	const docker = guards.filter((g) => g.via === 'docker');
	await mkdir('/var/lib/atc-server', { recursive: true });
	await writeFile(GUARD_STATE, JSON.stringify(docker));
	if (!(await hasProgram('iptables'))) return;
	const list = await exec('iptables', ['-S', 'DOCKER-USER'], { okCodes: [0, 1] });
	if (list.code !== 0) return;
	for (const args of taggedDockerRules(list.stdout)) await exec('iptables', args);
	for (const g of docker) await exec('iptables', dockerGuardArgs(g, '-I'));
}

/** At agent start: the guards again (iptables rules do not survive a reboot). */
export async function restoreDockerGuards(): Promise<void> {
	const text = await readFile(GUARD_STATE, 'utf8').catch(() => null);
	if (!text) return;
	try {
		await applyDockerGuards(JSON.parse(text) as Guard[]);
	} catch (err) {
		log.warn({ err }, 'VPN container guards not restored');
	}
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
		await systemctl([changed ? 'restart' : 'start', DNS_UNIT]);
	} else await systemctl(['disable', '--now', DNS_UNIT], [0, 1, 5]);

	await applyDockerGuards(p.guards);
	const { firewall } = platform();
	const fw = await firewall.status();
	if (fw.active) await firewall.setTagged(VPN_TAG, vpnFirewallRules(p));
	else if (p.guards.some((g) => g.via === 'host'))
		throw new AgentError('conflict', 'the firewall is off: VPN-only ports cannot be closed');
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
	const { firewall } = platform();
	if ((await firewall.status()).active) await firewall.setTagged(VPN_TAG, []);
	return { ok: true as const };
});
