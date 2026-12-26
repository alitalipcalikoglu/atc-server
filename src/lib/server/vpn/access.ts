// Who may reach what: the VPN addresses each rule lets in, the sites Caddy closes to everyone
// else, the names the private DNS answers, and the ports closed to all but the devices let in. Pure over the rows
// it is given, so the Caddy generator and the tests share it.
import type { OpParams } from '#lib/shared/agent/ops.js';
import type { VpnDeviceRow, VpnRuleRow, VpnSettings } from './store.js';
import { ruleDevices } from './store.js';

export type Guard = OpParams<'vpn.apply'>['guards'][number];

/**
 * The device addresses a rule lets in. With the VPN off nobody matches: a VPN-only service stays
 * closed, it never opens to the internet.
 */
export function allowedAddresses(
	rule: Pick<VpnRuleRow, 'devices'>,
	devices: readonly VpnDeviceRow[],
	vpn: Pick<VpnSettings, 'enabled'> | undefined
): string[] {
	if (!vpn?.enabled) return [];
	const ids = ruleDevices(rule);
	return devices
		.filter((d) => d.enabled && (ids === null || ids.includes(d.id)))
		.map((d) => d.address);
}

/** A change to the VPN, as far as it decides which devices are let in. */
export type VpnChange =
	/** No device connects any more: the VPN goes off, or moves to a port the devices do not know. */
	| { all: true }
	/** One device goes, is switched off, or gets new keys its user does not have yet. */
	| { device: string };

/**
 * The ways into the server that a change leaves nobody: the panel and SSH when they are open to
 * VPN devices only and no allowed device would be left. One that had none before is not listed.
 */
export function strandedBy(
	change: VpnChange,
	o: {
		rules: readonly VpnRuleRow[];
		devices: readonly VpnDeviceRow[];
		vpn: Pick<VpnSettings, 'enabled'> | undefined;
	}
): ('panel' | 'ssh')[] {
	const left = 'all' in change ? [] : o.devices.filter((d) => d.id !== change.device);
	return (['panel', 'ssh'] as const).filter((kind) =>
		o.rules.some(
			(r) =>
				r.kind === kind &&
				allowedAddresses(r, o.devices, o.vpn).length > 0 &&
				allowedAddresses(r, left, o.vpn).length === 0
		)
	);
}

type SiteLike = { id: string; kind: string; appId: string | null };

/** The rule that closes a site: its own, else the one of the app it serves. */
export function siteRule(site: SiteLike, rules: readonly VpnRuleRow[]): VpnRuleRow | undefined {
	return (
		rules.find((r) => r.kind === 'site' && r.target === site.id) ??
		(site.kind === 'app' && site.appId
			? rules.find((r) => r.kind === 'app' && r.target === site.appId)
			: undefined)
	);
}

/** Whether a rule closes the port of the app: one for it, or one for a site that shows it. */
export const appGuarded = (
	appId: string,
	sites: readonly SiteLike[],
	rules: readonly VpnRuleRow[]
): boolean =>
	rules.some((r) => r.kind === 'app' && r.target === appId) ||
	sites.some((s) => s.kind === 'app' && s.appId === appId && siteRule(s, rules) !== undefined);

/** A port rule's target: `8080/tcp`. */
export const PORT_TARGET = /^(\d{1,5})\/(tcp|udp)$/;
export function parsePortTarget(t: string): { port: number; proto: 'tcp' | 'udp' } | null {
	const m = PORT_TARGET.exec(t);
	const port = Number(m?.[1]);
	return m && port >= 1 && port <= 65535 ? { port, proto: m[2] as 'tcp' | 'udp' } : null;
}

/**
 * The ports to close to everyone but the devices a rule lets in. An app's port, the port behind a
 * proxy site on this server, the published ports of a container site, SSH and any port rule; the
 * same port only once, letting in the devices of every rule that guards it. A rule for every device
 * lets in all of wg0 (`devices: null`); with the VPN off a rule lets nobody in.
 */
export function vpnGuards(o: {
	rules: readonly VpnRuleRow[];
	devices: readonly VpnDeviceRow[];
	vpn: Pick<VpnSettings, 'enabled'> | undefined;
	sites: readonly (SiteLike & { upstream: string | null; container: string | null })[];
	apps: readonly { id: string; port: number }[];
	containers: readonly { name: string; ports: readonly { host: number | null; proto: string }[] }[];
	/** Every port sshd listens on. */
	sshPorts: readonly number[];
}): Guard[] {
	const out = new Map<string, Guard>();
	const add = (port: number, proto: 'tcp' | 'udp', via: Guard['via'], rule: VpnRuleRow) => {
		const key = `${via}:${port}/${proto}`;
		const lets: string[] | null =
			o.vpn?.enabled && ruleDevices(rule) === null
				? null
				: allowedAddresses(rule, o.devices, o.vpn);
		const had = out.get(key);
		const devices =
			lets === null || (had && had.devices === null)
				? null
				: [...new Set([...(had?.devices ?? []), ...lets])].sort();
		out.set(key, { port, proto, via, devices });
	};
	// an app has two while a deploy tries its new release beside the live one
	const appPorts = (id: string) => o.apps.flatMap((a) => (a.id === id && a.port ? [a.port] : []));
	for (const r of o.rules) {
		if (r.kind === 'app') {
			for (const p of appPorts(r.target)) add(p, 'tcp', 'host', r);
		} else if (r.kind === 'ssh') {
			for (const p of o.sshPorts) add(p, 'tcp', 'host', r);
		} else if (r.kind === 'port') {
			const p = parsePortTarget(r.target);
			if (p) add(p.port, p.proto, 'host', r);
		}
	}
	for (const s of o.sites) {
		const rule = siteRule(s, o.rules);
		if (!rule) continue;
		if (s.kind === 'app' && s.appId) {
			for (const p of appPorts(s.appId)) add(p, 'tcp', 'host', rule);
		} else if (s.kind === 'proxy' && s.upstream) {
			const m = /^(?:https:\/\/)?(127\.0\.0\.1|localhost):(\d+)$/.exec(s.upstream);
			if (m) add(Number(m[2]), 'tcp', 'host', rule);
		} else if (s.kind === 'container' && s.container) {
			const c = o.containers.find((x) => x.name === s.container);
			for (const p of c?.ports ?? [])
				if (p.host) add(p.host, p.proto === 'udp' ? 'udp' : 'tcp', 'docker', rule);
		}
	}
	return [...out.values()];
}

/** The names the private DNS points at the server's VPN address: every VPN-only site's. */
export function vpnNames(
	sites: readonly (SiteLike & { domains: readonly string[]; enabled: boolean })[],
	rules: readonly VpnRuleRow[],
	panelDomain: string | null
): string[] {
	const names = new Set<string>();
	for (const s of sites)
		if (s.enabled && siteRule(s, rules))
			for (const d of s.domains) names.add(d.replace(/^\*\./, ''));
	if (panelDomain && rules.some((r) => r.kind === 'panel')) names.add(panelDomain);
	return [...names].sort();
}
