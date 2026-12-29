// WireGuard: the wg0 interface (wg-quick), its devices, the private DNS (dnsmasq on the VPN address
// only) and the guards that keep VPN-only ports closed to everything but the devices let in. Keys arrive in the
// request frame and go only into root-only files or stdin: never argv, never the log. Research:
// docs/research/wireguard.md.
import { mkdir, readFile, rm } from 'node:fs/promises';
import type { OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import {
	dnsmasqConf,
	parseDump,
	RESOLV_FILES,
	SERVER_CONF_MARK,
	serverConf,
	VPN_INTERFACE
} from '../../../src/lib/shared/vpn.ts';
import { exec } from '../exec.ts';
import { hasProgram } from '../os/files.ts';
import { platform } from '../os/index.ts';
import { writeDurable } from '../os/system-file.ts';
import type { TaggedRule } from '../os/types.ts';
import { forgetStarts } from '../os/units.ts';
import { defineOp } from './registry.ts';
import { jobStep } from './stream.ts';
import {
	applyDockerGuards,
	firstExisting,
	type Guard,
	guardFaults,
	hostFaults,
	keeper,
	portGuards,
	systemctl,
	VPN_TAG
} from './vpn-guards.ts';

const WG_DIR = '/etc/wireguard';
const WG_CONF = `${WG_DIR}/${VPN_INTERFACE}.conf`;
const WG_UNIT = `wg-quick@${VPN_INTERFACE}`;
const DNS_UNIT = 'atc-vpn-dns';
const DNS_CONF = '/etc/atc-server/vpn-dns.conf';
const DNS_UNIT_FILE = `/etc/systemd/system/${DNS_UNIT}.service`;

async function writeSecretFile(path: string, content: string, mode: number): Promise<void> {
	await writeDurable(path, content, { mode });
}

async function linkUp(): Promise<boolean> {
	return (await exec('ip', ['link', 'show', VPN_INTERFACE], { okCodes: [0, 1] })).code === 0;
}

/**
 * A wg0 the panel did not make: a configuration without its mark, or an interface with none. It is
 * the administrator's own tunnel, maybe the only way to this server: never stopped, never written
 * over. The panel took whatever it found under this name for the rest of a setup cut short, and at
 * every start deleted it with its private key.
 */
async function foreignLink(): Promise<boolean> {
	const conf = await readFile(WG_CONF, 'utf8').catch((e: NodeJS.ErrnoException) => {
		if (e.code === 'ENOENT') return null;
		throw e;
	});
	return conf === null ? linkUp() : !conf.startsWith(SERVER_CONF_MARK);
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
	const foreign = await foreignLink();
	const active = installed && !foreign && (await linkUp());
	const dnsActive =
		(await exec('systemctl', ['is-active', DNS_UNIT], { okCodes: [0, 3, 4] })).code === 0;
	const configured =
		active ||
		dnsActive ||
		(await firstExisting(foreign ? [DNS_UNIT_FILE] : [WG_CONF, DNS_UNIT_FILE])) !== null;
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
		return { installed, active, configured, foreign, dnsActive, port: null, peers: [], ...guards };
	const dump = (await exec('wg', ['show', VPN_INTERFACE, 'dump'], { timeoutMs: 10_000 })).stdout;
	// the first line holds the interface's private key: only its port is read
	const port = Number(dump.split('\n')[0]?.split('\t')[2]) || null;
	const packets = port ? await platform().firewall.packets(port) : null;
	return {
		installed,
		active,
		configured,
		foreign,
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
	const foreign = await foreignLink();
	if (p.enabled && foreign)
		throw new AgentError('conflict', `${VPN_INTERFACE} was not made by the panel`, {
			reason: 'vpn_foreign'
		});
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
	} else if (!foreign) await stopLink();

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
	const foreign = await foreignLink();
	await stopUnit(DNS_UNIT);
	if (!foreign) await stopLink();
	await rm(DNS_UNIT_FILE, { force: true });
	await rm(DNS_CONF, { force: true });
	if (!foreign) await rm(WG_CONF, { force: true });
	await systemctl(['daemon-reload']);
	await applyDockerGuards([]);
	keeper?.stop();
	const { firewall } = platform();
	if ((await firewall.status()).installed) await firewall.setTagged(VPN_TAG, []);
	return { ok: true as const };
});
