// What each part of the panel's records is: the tables and settings it is kept in, how the rows of a
// backup come in, and what follows them on the server. A new part is one more entry here; the
// compiler asks for all of it (restore-panel.ts runs them).
import { errMessage } from '#lib/shared/error-message.js';
import { and, eq, notInArray, or } from 'drizzle-orm';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { PanelPart } from '#lib/restore.js';
import type { Archive } from '#lib/server/backup/archive.js';
import { registerSchedules } from '#lib/server/backup/backups.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import type { Db, DbOrTx } from '#lib/server/db/index.js';
import {
	app,
	dnsCert,
	gitAccount,
	mailAccount,
	mailAlias,
	mailDomain,
	notificationChannel,
	pushSubscription,
	registryAccount,
	uploadedCert,
	site,
	storeTemplate,
	task,
	uptimeCheck,
	vpnDevice,
	vpnRule
} from '#lib/server/db/schema.js';
import { wantedWildcards } from '#lib/server/dns/wildcard.js';
import { syncRegistries } from '#lib/server/docker/registry-accounts.js';
import { syncTasks } from '#lib/server/host/tasks.js';
import { followMailRows } from '#lib/server/mail/edit.js';
import { registerMaintenance } from '#lib/server/panel/maintenance.js';
import { startUpdateChecks } from '#lib/server/panel/updates.js';
import { applyDateTimePrefs } from '#lib/server/platform/datetime-prefs.js';
import { deleteSetting, getSetting, setSetting, type SettingKey } from '#lib/server/settings.js';
import { storedList } from '#lib/server/platform/stored-list.js';
import { syncChecks } from '#lib/server/uptime/checks.js';
import { applyVpnSaid } from '#lib/server/vpn/apply.js';
import * as m from '#lib/paraglide/messages.js';

/** A table of a part and the column its rows are known by. */
export type PartTable = {
	table:
		| typeof gitAccount
		| typeof registryAccount
		| typeof notificationChannel
		| typeof uptimeCheck
		| typeof task
		| typeof vpnDevice
		| typeof vpnRule
		| typeof dnsCert
		| typeof mailDomain
		| typeof mailAccount
		| typeof mailAlias
		| typeof uploadedCert
		| typeof storeTemplate
		| typeof pushSubscription;
	key: SQLiteColumn;
};
type Part = {
	/** In this order: a restore cut short is taken back by the place of a table in it. */
	tables: readonly PartTable[];
	/** The settings the part writes; they are set aside with its rows (raw, as stored). */
	settings: readonly SettingKey[];
	/** The settings the page counts beside the rows of `counted` (else of the first table). */
	countedSettings?: readonly SettingKey[];
	/** How many of the tables the page counts; one when left out. */
	counted?: number;
	/** Writes the rows and settings of the backup over those here. */
	copy: (archive: Archive, t: DbOrTx) => void;
	/** Makes the server follow the records; `emit` hears what did not. */
	follow?: (db: Db, emit: (line: string) => void) => unknown;
};

/** What the owner chose; what the panel found out by itself belongs to this server. */
const OWN_SETTINGS = [
	'app_name',
	'datetime_display',
	'server_note',
	'backup_plan',
	'maintenance',
	'nightly',
	'session_max',
	'notify_rules',
	'update_source'
] as const satisfies readonly SettingKey[];

function copySettings(archive: Archive, db: DbOrTx): void {
	const copy = <K extends SettingKey>(key: K) => {
		const value = getSetting(key, archive.db);
		if (value !== undefined) setSetting(key, value, db);
	};
	for (const key of OWN_SETTINGS) copy(key);
	const source = getSetting('update_source', archive.db);
	if (source?.tokenEnc)
		setSetting('update_source', { ...source, tokenEnc: archive.secret(source.tokenEnc) }, db);
}

/** The row without the columns that belong to this server (its state, how far it was read). */
function without<T extends object, K extends keyof T>(row: T, ...keys: K[]): Omit<T, K> {
	const out = { ...row };
	for (const k of keys) delete out[k];
	return out;
}

/** Rules that could shut the admin out of a server they reach without the VPN are not restored. */
const SAFE_RULE = (r: { kind: string }) => r.kind !== 'panel' && r.kind !== 'ssh';

export const PARTS: Record<PanelPart, Part> = {
	settings: {
		tables: [],
		settings: OWN_SETTINGS,
		countedSettings: OWN_SETTINGS,
		copy: copySettings,
		follow: (db) => {
			registerSchedules(db);
			registerMaintenance(db);
			startUpdateChecks(db);
			applyDateTimePrefs();
		}
	},
	git: {
		tables: [{ table: gitAccount, key: gitAccount.id }],
		settings: [],
		copy: (archive, t) => {
			for (const row of archive.db.select().from(gitAccount).all()) {
				const value = { ...row, tokenEnc: archive.secret(row.tokenEnc) };
				t.insert(gitAccount)
					.values(value)
					.onConflictDoUpdate({ target: gitAccount.id, set: value })
					.run();
			}
		}
	},
	registries: {
		tables: [{ table: registryAccount, key: registryAccount.host }],
		settings: [],
		copy: (archive, t) => {
			for (const row of archive.db.select().from(registryAccount).all()) {
				const value = { ...row, passwordEnc: archive.secret(row.passwordEnc) };
				t.insert(registryAccount)
					.values(value)
					.onConflictDoUpdate({ target: registryAccount.host, set: value })
					.run();
			}
		},
		follow: (db) => syncRegistries(db)
	},
	notifications: {
		tables: [
			{ table: notificationChannel, key: notificationChannel.id },
			{ table: pushSubscription, key: pushSubscription.id }
		],
		settings: ['vapid_keys_enc', 'heartbeat_url_enc'],
		copy: (archive, t) => {
			for (const row of archive.db.select().from(notificationChannel).all()) {
				// how the channel did here (last delivery, last error) is this server's
				const value = {
					...without(row, 'lastOkAt', 'lastError'),
					configEnc: archive.secret(row.configEnc)
				};
				t.insert(notificationChannel)
					.values({ ...value, lastOkAt: null, lastError: null })
					.onConflictDoUpdate({ target: notificationChannel.id, set: value })
					.run();
			}
			// the outside watcher's address: this server's own stays
			const beat = getSetting('heartbeat_url_enc', archive.db);
			if (beat && !getSetting('heartbeat_url_enc', t))
				setSetting('heartbeat_url_enc', archive.secret(beat), t);
			// browsers are subscribed to one key pair: both come along or neither does
			const keys = getSetting('vapid_keys_enc', archive.db);
			if (keys && !getSetting('vapid_keys_enc', t)) {
				setSetting('vapid_keys_enc', archive.secret(keys), t);
				for (const row of archive.db.select().from(pushSubscription).all())
					t.insert(pushSubscription).values(row).onConflictDoNothing().run();
			}
		}
	},
	uptime: {
		tables: [{ table: uptimeCheck, key: uptimeCheck.id }],
		settings: [],
		copy: (archive, t) => {
			for (const row of archive.db.select().from(uptimeCheck).all()) {
				// a check this server has keeps its state and history; a new one starts over: what the
				// old server saw says nothing about this one
				t.insert(uptimeCheck)
					.values({
						...row,
						state: 'unknown',
						failures: 0,
						since: null,
						measuredAt: null,
						delayMs: null
					})
					.onConflictDoUpdate({
						target: uptimeCheck.id,
						// what the check found here stays: the time of the last measurement from the backup
						// made everything measured since then a stretch without data
						set: without(
							row,
							'state',
							'failures',
							'since',
							'lastAt',
							'lastStatus',
							'lastMs',
							'lastError',
							'measuredAt',
							'delayMs'
						)
					})
					.run();
			}
		},
		follow: (db) => syncChecks(db)
	},
	tasks: {
		tables: [{ table: task, key: task.id }],
		settings: [],
		copy: (archive, t) => {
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
				// the runs collected here stay, and so does how far they were collected
				t.insert(task)
					.values({ ...row, collectedUntil: null })
					.onConflictDoUpdate({ target: task.id, set: without(row, 'collectedUntil') })
					.run();
			}
		},
		follow: (db) => syncTasks(db)
	},
	vpn: {
		tables: [
			{ table: vpnDevice, key: vpnDevice.id },
			{ table: vpnRule, key: vpnRule.id }
		],
		settings: ['vpn'],
		countedSettings: ['vpn'],
		copy: restoreVpn,
		follow: async (db, emit) => {
			const problem = await applyVpnSaid(db);
			if (problem) emit(`!! ${m.vpn_applied_warning({ problem })}`);
		}
	},
	dns: {
		tables: [
			{ table: dnsCert, key: dnsCert.name },
			{ table: uploadedCert, key: uploadedCert.fingerprint }
		],
		settings: ['dns_provider', 'trusted_proxies'],
		counted: 2,
		countedSettings: ['dns_provider', 'trusted_proxies'],
		copy: (archive, t) => {
			const provider = getSetting('dns_provider', archive.db);
			if (provider)
				setSetting('dns_provider', { ...provider, tokenEnc: archive.secret(provider.tokenEnc) }, t);
			const proxies = getSetting('trusted_proxies', archive.db);
			if (proxies) setSetting('trusted_proxies', proxies, t);
			for (const row of archive.db.select().from(uploadedCert).all()) {
				const value = { ...row, keyEnc: archive.secret(row.keyEnc) };
				t.insert(uploadedCert)
					.values(value)
					.onConflictDoUpdate({ target: uploadedCert.fingerprint, set: value })
					.run();
			}
			// a certificate no site here serves would be dropped at the next Caddy config anyway
			const wanted = new Set(wantedWildcards(t));
			for (const row of archive.db.select().from(dnsCert).all()) {
				if (!wanted.has(row.name)) continue;
				const value = { ...row, keyEnc: row.keyEnc ? archive.secret(row.keyEnc) : null };
				t.insert(dnsCert)
					.values(value)
					.onConflictDoUpdate({ target: dnsCert.name, set: value })
					.run();
			}
		},
		follow: (db) => applyCaddy(db)
	},
	mail: {
		tables: [
			{ table: mailDomain, key: mailDomain.domain },
			// after the domains they belong to
			{ table: mailAccount, key: mailAccount.address },
			{ table: mailAlias, key: mailAlias.source }
		],
		settings: ['mail', 'mail_boxes_left'],
		copy: (archive, t) => restoreMail(archive, t, false),
		follow: async (db, emit) => {
			await followMailRows(db);
			// the names Caddy answers for the domains
			await applyCaddy(db).catch((e: unknown) => emit(`!! Caddy: ${errMessage(e)}`));
		}
	},
	templates: {
		tables: [{ table: storeTemplate, key: storeTemplate.id }],
		settings: [],
		copy: (archive, t) => {
			for (const row of archive.db.select().from(storeTemplate).all())
				t.insert(storeTemplate)
					.values(row)
					.onConflictDoUpdate({ target: storeTemplate.id, set: row })
					.run();
		}
	}
};

/**
 * The domains, mailboxes and aliases of the mail server. `server`: the stack with the mail comes
 * back, so its setting does too and the records are those of the backup, no more: a mailbox made
 * since has no mail in the volume that was put back (before: it stayed). Without it the
 * records of the backup are added to those here, and wait for a new set-up when there is none.
 */
export function restoreMail(archive: Archive, t: DbOrTx, server: boolean): void {
	if (server) {
		const domains = archive.db.select({ d: mailDomain.domain }).from(mailDomain).all();
		t.delete(mailAlias).run();
		t.delete(mailAccount).run();
		t.delete(mailDomain)
			.where(
				notInArray(
					mailDomain.domain,
					domains.map((r) => r.d)
				)
			)
			.run();
		// what is still to be deleted is what was so at the backup: that mail is in the volume again
		const mine = archive.db.select({ a: mailAccount.address }).from(mailAccount).all();
		const left = (getSetting('mail_boxes_left', archive.db) ?? []).filter(
			(address) => !mine.some((r) => r.a === address)
		);
		if (left.length) setSetting('mail_boxes_left', left, t);
		else deleteSetting('mail_boxes_left', t);
	}
	for (const row of archive.db.select().from(mailDomain).all()) {
		const here = t.select().from(mailDomain).where(eq(mailDomain.domain, row.domain)).get();
		// the DNS record of the domain says the key this server signs with: that one stays
		const dkimKeyEnc =
			here?.dkimKeyEnc ?? (row.dkimKeyEnc === null ? null : archive.secret(row.dkimKeyEnc));
		const value = { ...row, dkimKeyEnc };
		t.insert(mailDomain)
			.values(value)
			.onConflictDoUpdate({ target: mailDomain.domain, set: value })
			.run();
	}
	for (const row of archive.db.select().from(mailAccount).all()) {
		// an address is a mailbox or an alias
		t.delete(mailAlias).where(eq(mailAlias.source, row.address)).run();
		t.insert(mailAccount)
			.values(row)
			.onConflictDoUpdate({ target: mailAccount.address, set: row })
			.run();
	}
	for (const row of archive.db.select().from(mailAlias).all()) {
		if (t.select().from(mailAccount).where(eq(mailAccount.address, row.source)).get()) continue;
		t.insert(mailAlias)
			.values(row)
			.onConflictDoUpdate({ target: mailAlias.source, set: row })
			.run();
	}
	const saved = getSetting('mail', archive.db);
	const here = getSetting('mail', t);
	if (!saved || !(server || here)) return;
	const relay = saved.relay
		? { ...saved.relay, passwordEnc: archive.secret(saved.relay.passwordEnc) }
		: null;
	if (server)
		setSetting('mail', { hostname: saved.hostname, enabled: saved.enabled, cert: null, relay }, t);
	// The records alone are added to those here, as the page says: what the backup does not have is
	// left as it is, the sending service too. Without it a server that may not send by itself would
	// stop sending because a mailbox was brought back
	else if (here && relay) setSetting('mail', { ...here, relay }, t);
}

/**
 * The VPN with its devices (they keep working: same server key, same pre-shared keys) and its rules
 * for sites, apps and ports. A VPN set up here keeps its address and port, devices of the backup
 * whose address is taken are left out. Rules for the panel and SSH are never restored: they could
 * shut out an admin who reaches the server without the VPN.
 */
function restoreVpn(archive: Archive, t: DbOrTx): void {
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
			? storedList(row.devices, () => []).filter((d) => devices.has(d))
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
