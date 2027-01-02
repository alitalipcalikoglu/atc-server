// What a part of the panel's records has to say to be brought back from a backup. Each part is
// written beside the code that owns its tables (`*-restore.ts`); restore-panel-parts.ts lists them.
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { Archive } from '#lib/server/backup/archive.js';
import type { Db, DbOrTx } from '#lib/server/db/index.js';
import type {
	gitAccount,
	registryAccount,
	notificationChannel,
	uptimeCheck,
	task,
	vpnDevice,
	vpnRule,
	dnsAccount,
	dnsCert,
	mailDomain,
	mailAccount,
	mailAlias,
	uploadedCert,
	storeTemplate,
	pushSubscription
} from '#lib/server/db/schema.js';
import type { SettingKey } from '#lib/server/settings.js';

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
		| typeof dnsAccount
		| typeof dnsCert
		| typeof mailDomain
		| typeof mailAccount
		| typeof mailAlias
		| typeof uploadedCert
		| typeof storeTemplate
		| typeof pushSubscription;
	key: SQLiteColumn;
};
export type PanelPartOf = {
	/** In this order: a restore cut short is taken back by the place of a table in it. */
	tables: readonly PartTable[];
	/** The settings the part writes; they are set aside with its rows (raw, as stored). */
	settings: readonly SettingKey[];
	/** The settings the page counts beside the rows of `counted` (else of the first table). */
	countedSettings?: readonly SettingKey[];
	/** How many of the tables the page counts; one when left out. */
	counted?: number;
	/**
	 * Writes the rows and settings of the backup over those here. Returns what of the backup it left
	 * out, as sentences: the restore ends with a warning that says so.
	 */
	copy: (archive: Archive, t: DbOrTx, sshPorts: readonly number[]) => readonly string[] | void;
	/** The ports SSH listens on here, for a part whose `copy` has to know them; asked before it. */
	sshPorts?: (a: AgentLike) => Promise<readonly number[]>;
	/** Makes the server follow the records; `emit` hears what did not. */
	follow?: (db: Db, emit: (line: string) => void) => unknown;
};
