// Form actions of Server › VPN (and the VPN cards of the site and app pages, which post here).
// Every one needs sudo mode and lands in the audit log without keys; a device's file goes back to
// the browser once and is not kept.
import { endpointProblem } from './endpoint.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app } from '#lib/server/db/schema.js';
import { bool, parseForm } from '#lib/server/platform/forms.js';
import { handOver, startJob, type Job } from '#lib/server/platform/jobs.js';
import { qrSvg } from '#lib/server/platform/qr.js';
import { firewallStatus } from '#lib/server/security/security.js';
import { applyCaddy, caddyLater } from '#lib/server/caddy/load.js';
import { getSite } from '#lib/server/sites/sites.js';
import { panelSite } from '#lib/server/sites/names.js';
import { eq } from 'drizzle-orm';
import { clientConf, parseSubnet, VPN_CONNECTED_SECONDS } from '#lib/shared/vpn.js';
import {
	deviceFileName,
	endpointProblemText,
	parsePortTarget,
	VPN_RULE_KINDS,
	type VpnDeviceFile
} from '#lib/vpn.js';
import * as m from '#lib/paraglide/messages.js';
import { allowedAddresses, strandedBy, wayBehind, type VpnChange } from './access.js';
import { agent } from '#lib/server/agent/client.js';
import { removeVpn, startVpnApply } from './apply.js';
import {
	addDevice,
	changeDevice,
	changeRule,
	changeSettings,
	forgetVpn,
	getDevice,
	getVpn,
	listDevices,
	listRules,
	removeDevice,
	removeRule,
	renewDevice,
	saveRule,
	serverAddress,
	setDeviceEnabled,
	setupVpn,
	updateVpn,
	type VpnDeviceRow,
	type VpnSettings
} from './store.js';

const AREA = 'vpn';
export const VPN_INSTALL_JOB = 'vpn.install';

const port = z.coerce.number().int().min(1).max(65535);
/** Where devices reach the server: a hostname, an IPv4 or an IPv6 address. */
const endpoint = z
	.string()
	.trim()
	.toLowerCase()
	.regex(/^(([a-z0-9-]{1,63}\.)*[a-z0-9-]{1,63}|[0-9a-f:]{2,39})$/)
	.max(253);
const deviceName = z
	.string()
	.trim()
	.regex(/^[\p{L}\p{N} ._-]{1,40}$/u);
const id = z.string().uuid();

/** Why devices could not reach the server at `host`, as the form's message; null when they can. */
async function endpointError(host: string): Promise<string | null> {
	const problem = await endpointProblem(host);
	return problem === null ? null : endpointProblemText[problem]();
}

/** Why a change must wait: it would leave no device the panel or SSH lets in. Null when it may go. */
async function strandedError(change: VpnChange): Promise<string | null> {
	const fw = await firewallStatus().catch(() => null);
	const left = strandedBy(change, {
		rules: listRules(),
		devices: listDevices(),
		vpn: getVpn(),
		sshPorts: fw?.sshPorts ?? []
	});
	if (left.length === 2) return m.vpn_error_strands_both();
	if (left.length === 0) return null;
	return m.vpn_error_strands({ what: left[0] === 'panel' ? m.vpn_kind_panel() : m.vpn_kind_ssh() });
}

/**
 * The VPN, its devices and every guard on the server, then Caddy (which closes VPN-only sites), as a
 * job: a quick one answers in the request, a slow one goes on in the job window. `undo` puts the
 * change back when it fails. A `warning` says what the server does not have in place after it.
 */
async function applyAll(
	db: Db,
	undo: () => void
): Promise<{ jobId?: string; inTray?: true; warning?: string }> {
	const job = startVpnApply(db, {
		then: () => applyCaddy(db, panelSite(), { vpn: false }),
		undo
	});
	const followed = await handOver(job);
	const { warning } = (job.result ?? {}) as { warning?: string };
	return { ...followed, ...(warning ? { warning } : {}) };
}

async function deviceFile(
	d: VpnDeviceRow,
	privateKey: string,
	psk: string,
	vpn: VpnSettings
): Promise<VpnDeviceFile> {
	const conf = clientConf({
		privateKey,
		address: d.address,
		subnet: vpn.subnet,
		dns: vpn.dns ? serverAddress(vpn) : null,
		serverPublicKey: vpn.publicKey,
		presharedKey: psk,
		endpoint: vpn.endpoint,
		port: vpn.port
	});
	return { name: d.name, fileName: deviceFileName(d.name), conf, qrSvg: await qrSvg(conf) };
}

export function installVpn(): Job {
	return startJob(
		VPN_INSTALL_JOB,
		async (emit) => {
			await agent.call(
				'vpn.install',
				{},
				{
					timeoutMs: 900_000,
					onEvent: (_e, data) => emit(String((data as { line?: string }).line ?? ''))
				}
			);
			return { ok: true };
		},
		{ exclusive: true }
	);
}

export function vpnInstallAction(event: RequestEvent): Outcome {
	requireSudo(event);
	return startAudited(
		event,
		AREA,
		'install',
		'wireguard',
		installVpn,
		m.vpn_error_install_running()
	);
}

export async function vpnSetupAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z.object({ port, subnet: z.string().trim(), endpoint, dns: bool }).strict()
	);
	if (!p.data) return invalid('vpnSetup', m.error_form_invalid(), p.fieldErrors);
	const input = p.data;
	if (!parseSubnet(input.subnet))
		return invalid('vpnSetup', m.vpn_error_subnet(), { subnet: m.vpn_error_subnet() });
	const unreachable = await endpointError(input.endpoint);
	if (unreachable) return invalid('vpnSetup', unreachable, { endpoint: unreachable });
	if (getVpn()) return invalid('vpnSetup', m.vpn_error_exists());
	const status = await agent.call('vpn.status', {}).catch(() => null);
	if (!status?.installed) return invalid('vpnSetup', m.vpn_error_not_installed());
	if (status.foreign) return invalid('vpnSetup', m.vpn_error_foreign());
	return guarded(
		event,
		AREA,
		'setup',
		'wg0',
		async () => {
			setupVpn(input);
			// nothing half set up stays behind: the form can be sent again
			return applyAll(getDb(), forgetVpn);
		},
		{ port: input.port, subnet: input.subnet, endpoint: input.endpoint, dns: input.dns }
	);
}

export async function vpnSettingsAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ port, endpoint, dns: bool }).strict());
	if (!p.data) return invalid('vpnSettings', m.error_form_invalid(), p.fieldErrors);
	const now = getVpn();
	if (!now) return invalid('vpnSettings', m.vpn_error_missing());
	const patch = p.data;
	// the files the devices hold name the old port: none of them connects after it moved
	const stranded = patch.port === now.port ? null : await strandedError({ all: true });
	if (stranded) return invalid('vpnSettings', stranded, { port: stranded });
	const unreachable = await endpointError(patch.endpoint);
	if (unreachable) return invalid('vpnSettings', unreachable, { endpoint: unreachable });
	return guarded(
		event,
		AREA,
		'settings',
		'wg0',
		async () => {
			const undo = changeSettings(['port', 'endpoint', 'dns'], () => updateVpn(patch));
			return applyAll(getDb(), undo);
		},
		patch
	);
}

export async function vpnEnabledAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ enabled: bool }).strict());
	if (!p.data) return invalid('vpnEnabled', m.error_form_invalid());
	if (!getVpn()) return invalid('vpnEnabled', m.vpn_error_missing());
	const { enabled } = p.data;
	const stranded = enabled ? null : await strandedError({ all: true });
	if (stranded) return invalid('vpnEnabled', stranded);
	return guarded(event, AREA, enabled ? 'enable' : 'disable', 'wg0', async () => {
		const undo = changeSettings(['enabled'], () => updateVpn({ enabled }));
		return { ...(await applyAll(getDb(), undo)), enabled };
	});
}

export async function vpnRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({}).strict());
	if (!p.data) return invalid('vpnRemove', m.error_form_invalid());
	if (!getVpn()) return invalid('vpnRemove', m.vpn_error_missing());
	return guarded(event, AREA, 'remove', 'wg0', async () => {
		await removeVpn();
		// it is gone, whatever Caddy says: the sites it closed are opened as soon as Caddy takes it
		await applyCaddy(getDb(), panelSite(), { vpn: false }).catch((err: unknown) => caddyLater(err));
	});
}

export async function vpnDeviceAddAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ name: deviceName }).strict());
	if (!p.data)
		return invalid('vpnDeviceAdd', m.vpn_error_device_name(), { name: m.vpn_error_device_name() });
	const vpn = getVpn();
	if (!vpn) return invalid('vpnDeviceAdd', m.vpn_error_missing());
	const name = p.data.name;
	if (listDevices().some((d) => d.name === name))
		return invalid('vpnDeviceAdd', m.vpn_error_device_taken(), {
			name: m.vpn_error_device_taken()
		});
	return guarded(event, AREA, 'device.add', name, async () => {
		// set inside the change: a box, so the type is not narrowed to its first value
		const box: { made: ReturnType<typeof addDevice> } = { made: null };
		const undo = changeDevice(
			() => box.made?.device.id ?? '',
			() => (box.made = addDevice(name, vpn))
		);
		const { made } = box;
		if (!made) throw new Error(m.vpn_error_full());
		const followed = await applyAll(getDb(), undo);
		return { ...followed, file: await deviceFile(made.device, made.privateKey, made.psk, vpn) };
	});
}

export async function vpnDeviceRenewAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ id }).strict());
	const vpn = getVpn();
	const d = p.data && getDevice(p.data.id);
	if (!vpn || !d) return invalid('vpnDeviceRenew', m.vpn_error_device_gone());
	const stranded = await strandedError({ device: d.id });
	if (stranded) return invalid('vpnDeviceRenew', stranded);
	return guarded(event, AREA, 'device.renew', d.name, async () => {
		// set inside the change: a box, so the type is not narrowed to its first value
		const box: { made: ReturnType<typeof renewDevice> } = { made: null };
		const undo = changeDevice(
			() => d.id,
			() => (box.made = renewDevice(d.id))
		);
		const { made } = box;
		if (!made) throw new Error(m.vpn_error_device_gone());
		const followed = await applyAll(getDb(), undo);
		return { ...followed, file: await deviceFile(made.device, made.privateKey, made.psk, vpn) };
	});
}

export async function vpnDeviceEnabledAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ id, enabled: bool }).strict());
	const d = p.data && getDevice(p.data.id);
	if (!p.data || !d) return invalid('vpnDeviceEnabled', m.vpn_error_device_gone());
	const { enabled } = p.data;
	const stranded = enabled ? null : await strandedError({ device: d.id });
	if (stranded) return invalid('vpnDeviceEnabled', stranded);
	return guarded(event, AREA, enabled ? 'device.enable' : 'device.disable', d.name, async () => {
		const undo = changeDevice(
			() => d.id,
			() => setDeviceEnabled(d.id, enabled)
		);
		return { ...(await applyAll(getDb(), undo)), enabled, name: d.name };
	});
}

export async function vpnDeviceRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, z.object({ id }).strict());
	const d = p.data && getDevice(p.data.id);
	if (!d) return invalid('vpnDeviceRemove', m.vpn_error_device_gone());
	const stranded = await strandedError({ device: d.id });
	if (stranded) return invalid('vpnDeviceRemove', stranded);
	return guarded(event, AREA, 'device.remove', d.name, async () => {
		const undo = changeDevice(
			() => d.id,
			() => removeDevice(d.id)
		);
		return { ...(await applyAll(getDb(), undo)), name: d.name };
	});
}

const ruleForm = z
	.object({
		kind: z.enum(VPN_RULE_KINDS),
		target: z.string().trim().max(64).default(''),
		/** A new port rule names its port and protocol; the target is made from them. */
		port: z.string().trim().max(5).optional(),
		proto: z.enum(['tcp', 'udp']).optional(),
		/** `all`, or the chosen device ids separated by commas. */
		devices: z.string().max(10_000)
	})
	.strict();

/** The rule's target exists; returns the field error otherwise. */
function targetProblem(
	kind: (typeof VPN_RULE_KINDS)[number],
	target: string,
	db: Db
): string | null {
	if (kind === 'site') return getSite(target, db) ? null : m.vpn_error_target();
	if (kind === 'app')
		return db.select({ id: app.id }).from(app).where(eq(app.id, target)).get()
			? null
			: m.vpn_error_target();
	if (kind === 'port') return parsePortTarget(target) ? null : m.vpn_error_port();
	return target === '' ? null : m.vpn_error_target();
}

export async function vpnRuleSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(event.request, ruleForm);
	if (!p.data) return invalid('vpnRuleSave', m.error_form_invalid(), p.fieldErrors);
	const db = getDb();
	const vpn = getVpn(db);
	if (!vpn) return invalid('vpnRuleSave', m.vpn_error_missing());
	const { kind } = p.data;
	const target =
		kind === 'port' && p.data.port ? `${p.data.port}/${p.data.proto ?? 'tcp'}` : p.data.target;
	const problem = targetProblem(kind, target, db);
	if (problem) return invalid('vpnRuleSave', problem, { target: problem });
	const known = new Set(listDevices(db).map((d) => d.id));
	const devices =
		p.data.devices === 'all' ? null : p.data.devices.split(',').filter((x) => known.has(x));
	if (devices !== null && devices.length === 0)
		return invalid('vpnRuleSave', m.vpn_error_no_devices(), { devices: m.vpn_error_no_devices() });
	// a VPN-only port is closed by the firewall: with it off the service would stay open
	const fw = await firewallStatus().catch(() => null);
	if (!fw?.active) return invalid('vpnRuleSave', m.vpn_error_firewall());
	// Such a port is a way into the server: its own kind of rule looks whether the one who saves it
	// is let in, and closes the panel alone, not every site
	const way = kind === 'port' ? wayBehind(target, fw.sshPorts) : null;
	if (way) {
		const port = target.split('/')[0];
		const said = way === 'ssh' ? m.vpn_error_port_ssh({ port }) : m.vpn_error_port_web({ port });
		return invalid('vpnRuleSave', said, { port: said });
	}
	if (kind === 'panel' || kind === 'ssh') {
		const allowed = allowedAddresses(
			{ devices: devices && JSON.stringify(devices) },
			listDevices(db),
			vpn
		);
		const here = allowed.includes(event.getClientAddress());
		const status = kind === 'ssh' ? await agent.call('vpn.status', {}).catch(() => null) : null;
		const now = Math.floor(Date.now() / 1000);
		const keys = new Set(
			listDevices(db)
				.filter((d) => allowed.includes(d.address))
				.map((d) => d.publicKey)
		);
		const connected = (status?.peers ?? []).some(
			(x) =>
				keys.has(x.publicKey) &&
				x.latestHandshake > 0 &&
				now - x.latestHandshake < VPN_CONNECTED_SECONDS
		);
		// the change must not lock out the one making it
		if (kind === 'panel' && !here) return invalid('vpnRuleSave', m.vpn_error_lockout_panel());
		if (kind === 'ssh' && !here && !connected)
			return invalid('vpnRuleSave', m.vpn_error_lockout_ssh());
	}
	return guarded(
		event,
		AREA,
		'rule.save',
		`${kind}:${target}`,
		async () => {
			const undo = changeRule(kind, target, () => saveRule(kind, target, devices, db), db);
			return { ...(await applyAll(db, undo)), kind, target };
		},
		{ devices: devices ?? 'all' }
	);
}

export async function vpnRuleRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const p = await parseForm(
		event.request,
		z
			.object({ kind: z.enum(VPN_RULE_KINDS), target: z.string().trim().max(64).default('') })
			.strict()
	);
	if (!p.data) return invalid('vpnRuleRemove', m.error_form_invalid());
	const { kind, target } = p.data;
	return guarded(event, AREA, 'rule.remove', `${kind}:${target}`, async () => {
		const undo = changeRule(kind, target, () => removeRule(kind, target));
		return { ...(await applyAll(getDb(), undo)), kind, target };
	});
}

/** Every VPN action, for the Server page's `actions`. */
export const vpnActions = {
	vpnInstall: vpnInstallAction,
	vpnSetup: vpnSetupAction,
	vpnSettings: vpnSettingsAction,
	vpnEnabled: vpnEnabledAction,
	vpnRemove: vpnRemoveAction,
	vpnDeviceAdd: vpnDeviceAddAction,
	vpnDeviceRenew: vpnDeviceRenewAction,
	vpnDeviceEnabled: vpnDeviceEnabledAction,
	vpnDeviceRemove: vpnDeviceRemoveAction,
	vpnRuleSave: vpnRuleSaveAction,
	vpnRuleRemove: vpnRuleRemoveAction
};
