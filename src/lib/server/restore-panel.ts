// The panel's own records out of an opened backup: settings, GitHub accounts, notification channels,
// uptime checks, scheduled tasks, the VPN, the DNS provider and own store templates. Users,
// passwords, sessions and API keys are never touched, so nobody can lock themselves out and no
// revoked key works again. History (samples, runs, logs) stays the one of this server.
import { and, eq, or } from 'drizzle-orm';
import type { PanelPart } from '#lib/restore.js';
import type { Archive } from '#lib/server/archive.js';
import { registerSchedules } from '#lib/server/backups.js';
import { applyDateTimePrefs } from '#lib/server/datetime-prefs.js';
import type { Db } from '#lib/server/db/index.js';
import {
	app,
	dnsCert,
	gitAccount,
	notificationChannel,
	pushSubscription,
	site,
	storeTemplate,
	task,
	uptimeCheck,
	vpnDevice,
	vpnRule
} from '#lib/server/db/schema.js';
import { syncChecks } from '#lib/server/uptime.js';
import { syncTasks } from '#lib/server/tasks.js';
import { applyVpn } from '#lib/server/vpn/apply.js';
import { applyCaddy } from '#lib/server/sites.js';
import { wantedWildcards } from '#lib/server/dns/wildcard.js';
import type { RestoreContext } from '#lib/server/restore-context.js';
import { getSetting, setSetting, type SettingKey } from '#lib/server/settings.js';

/** What the owner chose; what the panel found out by itself belongs to this server. */
const OWN_SETTINGS = [
	'app_name',
	'datetime_display',
	'server_note',
	'backup_plan',
	'maintenance',
	'notify_rules',
	'update_source'
] as const satisfies readonly SettingKey[];

const TABLES = {
	git: gitAccount,
	notifications: notificationChannel,
	uptime: uptimeCheck,
	tasks: task,
	vpn: vpnDevice,
	dns: dnsCert,
	templates: storeTemplate
} as const;

/** Rules that could shut the admin out of a server they reach without the VPN are not restored. */
const SAFE_RULE = (r: { kind: string }) => r.kind !== 'panel' && r.kind !== 'ssh';

export function panelPartSize(part: PanelPart, db: Db): number {
	if (part === 'settings')
		return OWN_SETTINGS.filter((k) => getSetting(k, db) !== undefined).length;
	const setUp =
		part === 'vpn' ? getSetting('vpn', db) : part === 'dns' ? getSetting('dns_provider', db) : null;
	const rows = db.select().from(TABLES[part]).all().length;
	return rows + (setUp ? 1 : 0);
}

function copySettings(archive: Archive, db: Db): void {
	const copy = <K extends SettingKey>(key: K) => {
		const value = getSetting(key, archive.db);
		if (value !== undefined) setSetting(key, value, db);
	};
	for (const key of OWN_SETTINGS) copy(key);
	const source = getSetting('update_source', archive.db);
	if (source?.tokenEnc)
		setSetting('update_source', { ...source, tokenEnc: archive.secret(source.tokenEnc) }, db);
}

/** Records of the same id are replaced, the others stay. All or nothing. */
export async function restorePanelPart(ctx: RestoreContext, part: PanelPart): Promise<void> {
	const { archive, db } = ctx;
	db.transaction((tx) => {
		const t = tx as unknown as Db;
		if (part === 'settings') copySettings(archive, t);
		else if (part === 'git')
			for (const row of archive.db.select().from(gitAccount).all()) {
				t.delete(gitAccount).where(eq(gitAccount.id, row.id)).run();
				t.insert(gitAccount)
					.values({ ...row, tokenEnc: archive.secret(row.tokenEnc) })
					.run();
			}
		else if (part === 'notifications') {
			for (const row of archive.db.select().from(notificationChannel).all()) {
				t.delete(notificationChannel).where(eq(notificationChannel.id, row.id)).run();
				t.insert(notificationChannel)
					.values({ ...row, configEnc: archive.secret(row.configEnc) })
					.run();
			}
			// browsers are subscribed to one key pair: both come along or neither does
			const keys = getSetting('vapid_keys_enc', archive.db);
			if (keys && !getSetting('vapid_keys_enc', t)) {
				setSetting('vapid_keys_enc', archive.secret(keys), t);
				for (const row of archive.db.select().from(pushSubscription).all())
					t.insert(pushSubscription).values(row).onConflictDoNothing().run();
			}
		} else if (part === 'uptime')
			// the state starts over: what the old server saw says nothing about this one
			for (const row of archive.db.select().from(uptimeCheck).all()) {
				t.delete(uptimeCheck).where(eq(uptimeCheck.id, row.id)).run();
				t.insert(uptimeCheck)
					.values({ ...row, state: 'unknown', failures: 0, since: null })
					.run();
			}
		else if (part === 'tasks') {
			// a task of an app this server does not have would run in a folder that is not there
			const apps = new Set(
				t
					.select({ id: app.id })
					.from(app)
					.all()
					.map((a) => a.id)
			);
			for (const row of archive.db.select().from(task).all()) {
				if (row.appId && !apps.has(row.appId)) continue;
				t.delete(task).where(eq(task.id, row.id)).run();
				t.insert(task)
					.values({ ...row, collectedUntil: null })
					.run();
			}
		} else if (part === 'vpn') restoreVpn(archive, t);
		else if (part === 'dns') {
			const provider = getSetting('dns_provider', archive.db);
			if (provider)
				setSetting('dns_provider', { ...provider, tokenEnc: archive.secret(provider.tokenEnc) }, t);
			// a certificate no site here serves would be dropped at the next Caddy config anyway
			const wanted = new Set(wantedWildcards(t));
			for (const row of archive.db.select().from(dnsCert).all()) {
				if (!wanted.has(row.name)) continue;
				t.delete(dnsCert).where(eq(dnsCert.name, row.name)).run();
				t.insert(dnsCert)
					.values({ ...row, keyEnc: row.keyEnc ? archive.secret(row.keyEnc) : null })
					.run();
			}
		} else
			for (const row of archive.db.select().from(storeTemplate).all()) {
				t.delete(storeTemplate).where(eq(storeTemplate.id, row.id)).run();
				t.insert(storeTemplate).values(row).run();
			}
	});
	// what the records stand for on the server follows them
	if (part === 'settings') {
		registerSchedules(db);
		applyDateTimePrefs();
	} else if (part === 'uptime') syncChecks(db);
	else if (part === 'tasks') await syncTasks(db);
	else if (part === 'vpn') await applyVpn(db);
	else if (part === 'dns') await applyCaddy(db);
}

/**
 * The VPN with its devices (they keep working: same server key, same pre-shared keys) and its rules
 * for sites, apps and ports. A VPN set up here keeps its address and port, devices of the backup
 * whose address is taken are left out. Rules for the panel and SSH are never restored: they could
 * shut out an admin who reaches the server without the VPN.
 */
function restoreVpn(archive: RestoreContext['archive'], t: Db): void {
	const saved = getSetting('vpn', archive.db);
	if (!saved) return;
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
			if (owner !== undefined && owner !== row.id) continue;
			t.delete(vpnDevice).where(eq(vpnDevice.id, row.id)).run();
			t.insert(vpnDevice)
				.values({ ...row, pskEnc: archive.secret(row.pskEnc) })
				.run();
		}
	}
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
	for (const row of archive.db.select().from(vpnRule).all().filter(SAFE_RULE)) {
		if (row.kind === 'site' && !sites.has(row.target)) continue;
		if (row.kind === 'app' && !apps.has(row.target)) continue;
		const only = row.devices
			? (JSON.parse(row.devices) as string[]).filter((d) => devices.has(d))
			: null;
		if (only && only.length === 0) continue;
		t.delete(vpnRule)
			.where(
				or(eq(vpnRule.id, row.id), and(eq(vpnRule.kind, row.kind), eq(vpnRule.target, row.target)))
			)
			.run();
		t.insert(vpnRule)
			.values({ ...row, devices: only ? JSON.stringify(only) : null })
			.run();
	}
}
