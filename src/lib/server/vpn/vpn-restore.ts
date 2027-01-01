// How the VPN, its devices and its rules come back from a backup of the panel's records.
import { without } from '#lib/without.js';
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import { and, eq, or } from 'drizzle-orm';
import { storedList } from '#lib/server/platform/stored-list.js';
import { wayBehind } from '#lib/server/vpn/access.js';
import { applyVpnSaid } from '#lib/server/vpn/apply.js';
import * as m from '#lib/paraglide/messages.js';
import type { Archive } from '#lib/server/backup/archive.js';
import type { DbOrTx } from '#lib/server/db/index.js';
import { vpnDevice, vpnRule, app, site } from '#lib/server/db/schema.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

/**
 * The way into the server a rule closes, by its kind or by the port it names: one that could shut
 * the admin out of a server they reach without the VPN is not restored.
 */
const wayOf = (r: { kind: string; target: string }, sshPorts: readonly number[]) =>
	r.kind === 'panel' || r.kind === 'ssh'
		? r.kind
		: r.kind === 'port'
			? wayBehind(r.target, sshPorts)
			: null;
/** What a rule is about, by the names of the backup. */
const ruleName = (r: { kind: string; target: string }, archive: Archive): string => {
	const named =
		r.kind === 'site'
			? archive.db.select({ name: site.name }).from(site).where(eq(site.id, r.target)).get()
			: r.kind === 'app'
				? archive.db.select({ name: app.name }).from(app).where(eq(app.id, r.target)).get()
				: undefined;
	return named?.name ?? r.target;
};

export const vpnPart: PanelPartOf = {
	tables: [
		{ table: vpnDevice, key: vpnDevice.id },
		{ table: vpnRule, key: vpnRule.id }
	],
	settings: ['vpn'],
	countedSettings: ['vpn'],
	copy: restoreVpn,
	sshPorts: async (a) => (await a.call('firewall.status', {})).sshPorts,
	follow: async (db, emit) => {
		const problem = await applyVpnSaid(db);
		if (problem) emit(`!! ${m.vpn_applied_warning({ problem })}`);
	}
};

/**
 * The VPN with its devices (they keep working: same server key, same pre-shared keys) and its rules
 * for sites, apps and ports. A VPN set up here keeps its address and port, devices of the backup
 * whose address is taken are left out. Rules for the panel and SSH, and for a port either is reached
 * at, are never restored: they could shut out an admin who reaches the server without the VPN.
 */
function restoreVpn(archive: Archive, t: DbOrTx, sshPorts: readonly number[]): string[] {
	const saved = getSetting('vpn', archive.db);
	if (!saved) return [];
	const lostDevices: string[] = [];
	const lostRules: string[] = [];
	const here = getSetting('vpn', t);
	if (!here) setSetting('vpn', { ...saved, privateKeyEnc: archive.secret(saved.privateKeyEnc) }, t);
	const sameKey = !here || here.publicKey === saved.publicKey;
	if (sameKey) {
		const taken = new Map(
			t
				.select()
				.from(vpnDevice)
				.all()
				.map((d) => [d.address, d.id])
		);
		for (const row of archive.db.select().from(vpnDevice).all()) {
			const owner = taken.get(row.address);
			if (owner !== undefined && owner !== row.id) {
				lostDevices.push(row.name);
				continue;
			}
			const value = { ...row, pskEnc: archive.secret(row.pskEnc) };
			t.insert(vpnDevice)
				.values(value)
				.onConflictDoUpdate({
					target: vpnDevice.id,
					// what this server saw of the device stays, like the other histories
					set: without(value, 'lastHandshakeAt', 'rxTotal', 'txTotal', 'rxSeen', 'txSeen')
				})
				.run();
		}
	} else
		// another key: a device of the backup could not connect to this server
		lostDevices.push(
			...archive.db
				.select({ name: vpnDevice.name })
				.from(vpnDevice)
				.all()
				.map((d) => d.name)
		);
	const devices = new Set(
		t
			.select({ id: vpnDevice.id })
			.from(vpnDevice)
			.all()
			.map((d) => d.id)
	);
	const sites = new Set(
		t
			.select({ id: site.id })
			.from(site)
			.all()
			.map((s) => s.id)
	);
	const apps = new Set(
		t
			.select({ id: app.id })
			.from(app)
			.all()
			.map((a) => a.id)
	);
	const saidOnly: string[] = [];
	const rules = archive.db.select().from(vpnRule).all();
	for (const row of rules.filter((r) => wayOf(r, sshPorts) === null)) {
		// which port SSH is at is not known: this could be it
		if (row.kind === 'port' && sshPorts.length === 0) {
			saidOnly.push(row.target);
			continue;
		}
		if (
			(row.kind === 'site' && !sites.has(row.target)) ||
			(row.kind === 'app' && !apps.has(row.target))
		) {
			lostRules.push(ruleName(row, archive));
			continue;
		}
		const only = row.devices
			? storedList(row.devices, () => []).filter((d) => devices.has(d))
			: null;
		if (only && only.length === 0) {
			lostRules.push(ruleName(row, archive));
			continue;
		}
		t.delete(vpnRule)
			.where(
				or(eq(vpnRule.id, row.id), and(eq(vpnRule.kind, row.kind), eq(vpnRule.target, row.target)))
			)
			.run();
		t.insert(vpnRule)
			.values({ ...row, devices: only ? JSON.stringify(only) : null })
			.run();
	}
	// the panel or SSH was behind the VPN and is open here: nothing else would say so
	const closedHere = new Set(
		t
			.select()
			.from(vpnRule)
			.all()
			.map((r) => wayOf(r, sshPorts))
	);
	const open = rules
		.map((r) => wayOf(r, sshPorts))
		.filter((way) => way !== null && !closedHere.has(way));
	return [
		...(lostDevices.length > 0
			? [
					sameKey
						? m.restore_missing_vpn_address({ names: lostDevices.join(', ') })
						: m.restore_missing_vpn_key({ names: lostDevices.join(', ') })
				]
			: []),
		...(lostRules.length > 0 ? [m.restore_missing_vpn_rules({ names: lostRules.join(', ') })] : []),
		...(saidOnly.length > 0 ? [m.restore_missing_vpn_ports({ names: saidOnly.join(', ') })] : []),
		...(open.includes('panel') ? [m.restore_missing_vpn_panel()] : []),
		...(open.includes('ssh') ? [m.restore_missing_vpn_ssh()] : [])
	];
}
