// The panel's own records out of an opened backup: settings, GitHub accounts, notification channels,
// uptime checks, scheduled tasks, the VPN, the DNS provider and own store templates. Users,
// passwords, sessions and API keys are never touched, so nobody can lock themselves out and no
// revoked key works again. History (samples, runs, logs) stays the one of this server: records are
// written over in place, never deleted and made again (that would delete their history with them).
import { errMessage } from '#lib/server/platform/error-text.js';
import { storedList } from '#lib/server/platform/stored-list.js';
import { startUpdateChecks } from '#lib/server/panel/updates.js';
import { registerMaintenance } from '#lib/server/panel/maintenance.js';
import { and, eq, inArray, notInArray, or } from 'drizzle-orm';
import { PANEL_PARTS, type PanelPart } from '#lib/restore.js';
import type { Archive } from '#lib/server/backup/archive.js';
import { registerSchedules } from '#lib/server/backup/backups.js';
import { applyDateTimePrefs } from '#lib/server/platform/datetime-prefs.js';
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
	setting,
	site,
	storeTemplate,
	task,
	uptimeCheck,
	vpnDevice,
	vpnRule
} from '#lib/server/db/schema.js';
import { syncChecks } from '#lib/server/uptime/uptime.js';
import {
	changedSince,
	mergeBack,
	rowHashes,
	type Hashes
} from '#lib/server/platform/undo-merge.js';
import { syncTasks } from '#lib/server/host/tasks.js';
import { applyVpnSaid } from '#lib/server/vpn/apply.js';
import { log } from '#lib/server/log.js';
import * as m from '#lib/paraglide/messages.js';
import { followMailRows } from '#lib/server/mail/edit.js';
import { applyCaddy } from '#lib/server/sites/sites.js';
import { syncRegistries } from '#lib/server/docker/registry-accounts.js';
import { wantedWildcards } from '#lib/server/dns/wildcard.js';
import type { RestoreContext } from '#lib/server/backup/restore-context.js';
import { deleteSetting, getSetting, setSetting, type SettingKey } from '#lib/server/settings.js';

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

const TABLES = {
	git: gitAccount,
	registries: registryAccount,
	notifications: notificationChannel,
	uptime: uptimeCheck,
	tasks: task,
	vpn: vpnDevice,
	dns: dnsCert,
	mail: mailDomain,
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
	const own =
		part === 'dns'
			? db.select().from(uploadedCert).all().length + (getSetting('trusted_proxies', db) ? 1 : 0)
			: 0;
	return rows + own + (setUp ? 1 : 0);
}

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

/** Settings each part writes; they are set aside with its rows (raw, as stored). */
const PART_SETTINGS: Record<PanelPart, readonly SettingKey[]> = {
	settings: OWN_SETTINGS,
	git: [],
	registries: [],
	notifications: ['vapid_keys_enc', 'heartbeat_url_enc'],
	uptime: [],
	tasks: [],
	vpn: ['vpn'],
	dns: ['dns_provider', 'trusted_proxies'],
	mail: ['mail', 'mail_boxes_left'],
	templates: []
};
/** Tables each part writes beside its own. */
const EXTRA_TABLES: Partial<Record<PanelPart, readonly Table[]>> = {
	notifications: [pushSubscription],
	dns: [uploadedCert],
	// after the domains they belong to
	mail: [mailAccount, mailAlias],
	vpn: [vpnRule]
};
type Table =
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
const keyOf = (t: Table) =>
	t === dnsCert
		? dnsCert.name
		: t === registryAccount
			? registryAccount.host
			: t === uploadedCert
				? uploadedCert.fingerprint
				: t === mailDomain
					? mailDomain.domain
					: t === mailAccount
						? mailAccount.address
						: t === mailAlias
							? mailAlias.source
							: (t as typeof task).id;
const isPanelPart = (part: string): part is PanelPart =>
	(PANEL_PARTS as readonly string[]).includes(part);
const tablesOf = (part: PanelPart): Table[] =>
	part === 'settings' ? [] : [TABLES[part], ...(EXTRA_TABLES[part] ?? [])];

/** What a part is about to change, as it is now: its rows and settings. */
type PartSnapshot = {
	tables: { table: Table; rows: Record<string, unknown>[] }[];
	settings: (typeof setting.$inferSelect)[];
	keys: readonly string[];
};
function snapshotPart(part: PanelPart, db: DbOrTx): PartSnapshot {
	const keys = PART_SETTINGS[part];
	return {
		tables: tablesOf(part).map((table) => ({
			table,
			rows: db.select().from(table).all()
		})),
		settings: keys.length
			? db
					.select()
					.from(setting)
					.where(inArray(setting.key, [...keys]))
					.all()
			: [],
		keys
	};
}
/**
 * Puts the rows and settings back as they were. Rows the restore added go; the others are written
 * over in place (never deleted and inserted again), so what hangs on them (history) stays.
 */
function putBack(snap: PartSnapshot, db: Db): void {
	db.transaction((tx) => {
		const t = tx;
		for (const { table, rows } of snap.tables) {
			const key = keyOf(table);
			const ids = rows.map((r) => r[key.name] as string);
			t.delete(table)
				.where(ids.length ? notInArray(key, ids) : undefined)
				.run();
			for (const row of rows)
				t.insert(table)
					.values(row as never)
					.onConflictDoUpdate({ target: key, set: row })
					.run();
		}
		if (snap.keys.length) {
			t.delete(setting)
				.where(inArray(setting.key, [...snap.keys]))
				.run();
			for (const row of snap.settings) t.insert(setting).values(row).run();
		}
	});
}

/**
 * The journal's step: the rows and settings of a part as they were before (`tables` in the part's
 * order), put back, and the server made to follow them. Run by a failed restore and, from the
 * journal, by the start after a restore the panel's end cut short.
 */
export async function putPartBack(
	part: string,
	tables: readonly Record<string, unknown>[][],
	settings: readonly Record<string, unknown>[],
	db: Db
): Promise<void> {
	if (!isPanelPart(part)) throw new Error(`${part}: not a part of the panel`);
	putBack(
		{
			tables: tablesOf(part).map((table, i) => ({ table, rows: tables[i] ?? [] })),
			settings: settings as PartSnapshot['settings'],
			keys: PART_SETTINGS[part]
		},
		db
	);
	await applyPart(part, db);
}

/** What the records stand for on the server follows them; `emit` hears what did not. */
async function applyPart(
	part: PanelPart,
	db: Db,
	emit: (line: string) => void = (line) => log.warn({ part }, line)
): Promise<void> {
	if (part === 'settings') {
		registerSchedules(db);
		registerMaintenance(db);
		startUpdateChecks(db);
		applyDateTimePrefs();
	} else if (part === 'uptime') syncChecks(db);
	else if (part === 'tasks') await syncTasks(db);
	else if (part === 'vpn') {
		const problem = await applyVpnSaid(db);
		if (problem) emit(`!! ${m.vpn_applied_warning({ problem })}`);
	} else if (part === 'dns') await applyCaddy(db);
	else if (part === 'registries') await syncRegistries(db);
	else if (part === 'mail') {
		await followMailRows(db);
		// the names Caddy answers for the domains
		await applyCaddy(db).catch((e: unknown) => emit(`!! Caddy: ${errMessage(e)}`));
	}
}

/**
 * Records of the same id are written over in place, the others stay: history that hangs on a
 * record (uptime samples, task runs, deliveries of a channel) is kept. All or nothing: when the
 * server cannot follow (the VPN, Caddy or systemd refuse the new state), the records are put back
 * as they were and the old state is applied again.
 */
export async function restorePanelPart(ctx: RestoreContext, part: PanelPart): Promise<void> {
	const { archive, db } = ctx;
	db.transaction((tx) => {
		const t = tx;
		const before = snapshotPart(part, t);
		if (part === 'settings') copySettings(archive, t);
		else if (part === 'git')
			for (const row of archive.db.select().from(gitAccount).all()) {
				const value = { ...row, tokenEnc: archive.secret(row.tokenEnc) };
				t.insert(gitAccount)
					.values(value)
					.onConflictDoUpdate({ target: gitAccount.id, set: value })
					.run();
			}
		else if (part === 'registries')
			for (const row of archive.db.select().from(registryAccount).all()) {
				const value = { ...row, passwordEnc: archive.secret(row.passwordEnc) };
				t.insert(registryAccount)
					.values(value)
					.onConflictDoUpdate({ target: registryAccount.host, set: value })
					.run();
			}
		else if (part === 'notifications') {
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
		} else if (part === 'uptime')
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
				// the runs collected here stay, and so does how far they were collected
				t.insert(task)
					.values({ ...row, collectedUntil: null })
					.onConflictDoUpdate({ target: task.id, set: without(row, 'collectedUntil') })
					.run();
			}
		} else if (part === 'vpn') restoreVpn(archive, t);
		else if (part === 'mail') restoreMail(archive, t, false);
		else if (part === 'dns') {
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
		} else
			for (const row of archive.db.select().from(storeTemplate).all())
				t.insert(storeTemplate)
					.values(row)
					.onConflictDoUpdate({ target: storeTemplate.id, set: row })
					.run();
		// a failure from here on (here or in a later step) puts these records back and the server
		// with them. Written in the same transaction as the records: after a power cut both are there
		// or neither is
		writeUndo(ctx, part, before, t);
	});
	await ctx.undo.saved();
	await applyPart(part, db, ctx.emit);
}

const writeUndo = (ctx: RestoreContext, part: PanelPart, before: PartSnapshot, t: DbOrTx): void => {
	const { rows, changed } = written(before, snapshotPart(part, t));
	ctx.undo.write(`records of ${part}`, { op: 'panel', part, rows, changed });
};

/** The rows and settings a restore wrote, each with what it was before (null: it added it). */
type Written = {
	table: number;
	key: string;
	before: Record<string, unknown> | null;
	wrote?: Hashes | null;
};
function written(
	before: PartSnapshot,
	after: PartSnapshot
): {
	rows: Written[];
	changed: { key: string; before: Record<string, unknown> | null; wrote: Hashes | null }[];
} {
	const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
	const rows = before.tables.flatMap(({ table, rows: old }, i) => {
		const key = keyOf(table).name;
		const was = new Map(old.map((r) => [String(r[key]), r]));
		const now = new Map(after.tables[i].rows.map((r) => [String(r[key]), r]));
		return [
			...[...now].flatMap(([k, r]) => {
				const prev = was.get(k);
				return prev && same(prev, r)
					? []
					: [{ table: i, key: k, before: prev ?? null, wrote: rowHashes(r) }];
			}),
			...[...was].flatMap(([k, r]) =>
				now.has(k) ? [] : [{ table: i, key: k, before: r, wrote: null }]
			)
		];
	});
	const was = new Map(before.settings.map((r) => [r.key, r]));
	const now = new Map(after.settings.map((r) => [r.key, r]));
	const changed = [...new Set([...was.keys(), ...now.keys()])].flatMap((k) =>
		same(was.get(k), now.get(k))
			? []
			: [
					{
						key: k,
						before: was.get(k) ?? null,
						wrote: now.has(k) ? rowHashes(now.get(k)!) : null
					}
				]
	);
	return { rows, changed };
}

/**
 * The journal's step: the rows and settings a restore of a part wrote put back as they were (one
 * it added goes), and the server made to follow them. Records nobody restored (another admin's,
 * added meanwhile) are left as they are.
 */
export async function putRowsBack(
	part: string,
	rows: readonly Written[],
	changed: readonly {
		key: string;
		before: Record<string, unknown> | null;
		wrote?: Hashes | null;
	}[],
	db: Db
): Promise<string[]> {
	if (!isPanelPart(part)) throw new Error(`${part}: not a part of the panel`);
	const tables = tablesOf(part);
	const kept = db.transaction((tx) => {
		const t = tx;
		const kept: string[] = [];
		// what the restore added goes last, and what hangs on a record before the record
		const inTurn = [
			...rows.filter((r) => r.before),
			...rows.filter((r) => !r.before).sort((a, b) => b.table - a.table)
		];
		for (const r of inTurn) {
			const table = tables[r.table];
			if (!table) continue;
			const key = keyOf(table);
			// review: a column another admin changed since the restore keeps the newer value, and a
			// record the restore added stays when it was changed since
			const there = t.select().from(table).where(eq(key, r.key)).get() as
				Record<string, unknown> | undefined;
			if (!r.before) {
				const changed = there && r.wrote ? changedSince(there, r.wrote) : [];
				if (changed.length || (table === mailDomain && usedDomain(r.key, t))) kept.push(r.key);
				else t.delete(table).where(eq(key, r.key)).run();
				continue;
			}
			const back = mergeBack(r.before, there, r.wrote);
			kept.push(...back.kept.map((c) => `${r.key}.${c}`));
			// written over in place, never deleted and made again: what hangs on a record (task runs,
			// uptime samples) would go with it
			t.insert(table)
				.values(back.row as never)
				.onConflictDoUpdate({ target: key, set: back.row })
				.run();
		}
		for (const c of changed) {
			const there = t.select().from(setting).where(eq(setting.key, c.key)).get();
			if (!c.before) {
				if (there && c.wrote && changedSince(there, c.wrote).length) kept.push(c.key);
				else t.delete(setting).where(eq(setting.key, c.key)).run();
				continue;
			}
			const back = mergeBack(c.before, there, c.wrote);
			kept.push(...back.kept.map((col) => `${c.key}.${col}`));
			t.insert(setting)
				.values(back.row as typeof setting.$inferInsert)
				.onConflictDoUpdate({ target: setting.key, set: back.row })
				.run();
		}
		return kept;
	});
	await applyPart(part, db);
	return kept;
}

const usedDomain = (domain: string, t: DbOrTx): boolean =>
	[mailAccount, mailAlias].some((x) => t.select().from(x).where(eq(x.domain, domain)).get());

/**
 * The domains, mailboxes and aliases of the mail server. `server`: the stack with the mail comes
 * back, so its setting does too and the records are those of the backup, no more: a mailbox made
 * since has no mail in the volume that was put back (review 2026-12-26: it stayed). Without it the
 * records of the backup are added to those here, and wait for a new set-up when there is none.
 */
function restoreMail(archive: RestoreContext['archive'], t: DbOrTx, server: boolean): void {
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

/** With the stack of the mail server: what the panel knows of it. The caller awaits `undo.saved()`. */
export function putMailRecords(ctx: RestoreContext): void {
	ctx.db.transaction((t) => {
		const before = snapshotPart('mail', t);
		restoreMail(ctx.archive, t, true);
		writeUndo(ctx, 'mail', before, t);
	});
}

/**
 * The VPN with its devices (they keep working: same server key, same pre-shared keys) and its rules
 * for sites, apps and ports. A VPN set up here keeps its address and port, devices of the backup
 * whose address is taken are left out. Rules for the panel and SSH are never restored: they could
 * shut out an admin who reaches the server without the VPN.
 */
function restoreVpn(archive: RestoreContext['archive'], t: DbOrTx): void {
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
