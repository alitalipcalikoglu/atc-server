// The VPN as the pages see it (no keys): the tab's data, a device's one-time file, the dialogs.
import * as m from '#lib/paraglide/messages.js';

export const VPN_RULE_KINDS = ['site', 'app', 'panel', 'ssh', 'port'] as const;
export type VpnRuleKind = (typeof VPN_RULE_KINDS)[number];

export type VpnDeviceView = {
	id: string;
	name: string;
	address: string;
	enabled: boolean;
	/** A handshake within the last three minutes. */
	connected: boolean;
	lastHandshake: string | null;
	endpoint: string | null;
	rx: number;
	tx: number;
};

export type VpnRuleView = {
	id: string;
	kind: VpnRuleKind;
	target: string;
	/** The site's or app's name; the port for a port rule; empty for the panel and SSH. */
	name: string;
	/** Device ids let in; null = every device. */
	devices: string[] | null;
};

export type VpnSettingsView = {
	enabled: boolean;
	port: number;
	subnet: string;
	endpoint: string;
	dns: boolean;
	address: string;
	publicKey: string;
};

/** The guarded ports (`5432/tcp`) as the server has them right now. */
export type VpnGuardsView = {
	/** Reached from outside the VPN as well. */
	unguarded: string[];
	/** Closed, but to a device a rule lets in too. */
	shut: string[];
	/** False when some of it could not be read: a port may be open without being named. */
	known: boolean;
};

export type VpnView = {
	agentDown: boolean;
	installed: boolean;
	/** The server has a wg0 the panel did not make: it is left alone, and none can be set up. */
	foreign: boolean;
	active: boolean;
	dnsActive: boolean;
	settings: VpnSettingsView | null;
	/** What the setup form offers as the address devices connect to. */
	suggestedEndpoint: string;
	/** Why devices cannot reach the saved address (a Cloudflare-proxied domain…), or null. */
	endpointProblem: EndpointProblem | null;
	firewallActive: boolean;
	/** Packets let in on the VPN port since boot; null where the firewall counter is not readable. */
	portPackets: number | null;
	guards: VpnGuardsView;
	devices: VpnDeviceView[];
	rules: VpnRuleView[];
	targets: { sites: { id: string; name: string }[]; apps: { id: string; name: string }[] };
	/** The address this page is opened from is a VPN address. */
	viaVpn: boolean;
};

/** A device's configuration, shown once: the private key is in it and is not kept. */
export type VpnDeviceFile = { name: string; fileName: string; conf: string; qrSvg: string };

/** The file name WireGuard apps import as the tunnel's name. */
export const deviceFileName = (name: string): string =>
	`${
		name
			// letters with marks keep their base letter: Dizüstü → Dizustu
			.normalize('NFD')
			.replace(/\p{M}+/gu, '')
			.replace(/ı/g, 'i')
			.replace(/[^A-Za-z0-9_=+.-]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 15) || 'atc-vpn'
	}.conf`;

/** The VPN card of a site or an app. */
export type VpnAccessView = {
	kind: 'site' | 'app';
	target: string;
	name: string;
	/** The VPN is set up. */
	ready: boolean;
	firewallActive: boolean;
	devices: { id: string; name: string; address: string }[];
	/** Its own rule; null = open to everyone. */
	rule: { devices: string[] | null } | null;
	/** A site with no rule of its own, closed by the rule of the app it serves: that app's name. */
	inheritedFrom: string | null;
};

export type EndpointProblem = 'cloudflare' | 'private' | 'unresolved';

/**
 * Why enabled devices that never connected did not: nothing reaches the server's port (a firewall
 * in front of the server, or the device dials a wrong address), or packets arrive but the device
 * never completes a handshake (its configuration is old). Null when there is nothing to explain,
 * or the address itself is the known problem (its own warning says so).
 */
export type VpnDiagnosis = { kind: 'noPackets' | 'noHandshake'; names: string[] };
export function vpnDiagnosis(
	v: Pick<VpnView, 'active' | 'portPackets' | 'endpointProblem' | 'devices'>
): VpnDiagnosis | null {
	if (!v.active || v.endpointProblem || v.portPackets === null) return null;
	const names = v.devices.filter((d) => d.enabled && !d.lastHandshake).map((d) => d.name);
	if (names.length === 0) return null;
	return { kind: v.portPackets === 0 ? 'noPackets' : 'noHandshake', names };
}

/** Why devices cannot reach the VPN at an address, as a sentence (the form and the VPN tab). */
export const endpointProblemText: Record<EndpointProblem, () => string> = {
	cloudflare: m.vpn_endpoint_cloudflare,
	private: m.vpn_endpoint_private,
	unresolved: m.vpn_endpoint_unresolved
};

const PORT_TARGET = /^(\d{1,5})\/(tcp|udp)$/;
/** A port rule's target, `8080/tcp`, in its two parts; null for anything else. */
export function parsePortTarget(t: string): { port: number; proto: 'tcp' | 'udp' } | null {
	const m = PORT_TARGET.exec(t);
	const port = Number(m?.[1]);
	return m && port >= 1 && port <= 65535 ? { port, proto: m[2] as 'tcp' | 'udp' } : null;
}

export const vpnKindLabels: Record<VpnRuleKind, () => string> = {
	site: m.vpn_kind_site,
	app: m.vpn_kind_app,
	panel: m.vpn_kind_panel,
	ssh: m.vpn_kind_ssh,
	port: m.vpn_kind_port
};

/** What a rule guards, in words. */
export const vpnRuleName = (r: VpnRuleView): string =>
	r.kind === 'panel'
		? m.vpn_target_panel()
		: r.kind === 'ssh'
			? m.vpn_target_ssh()
			: m.vpn_target_named({ kind: vpnKindLabels[r.kind](), name: r.name });
