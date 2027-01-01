// What each part of the panel's records is: the tables and settings it is kept in, how the rows of a
// backup come in, and what follows them on the server. A new part is written beside the code that
// owns its tables and is one more line here; the compiler asks for it (restore-panel.ts runs them).
import type { PanelPart } from '#lib/restore.js';
import type { Archive } from '#lib/server/backup/archive.js';
import { registerSchedules } from '#lib/server/backup/backup-schedule.js';
import type { PanelPartOf } from '#lib/server/backup/panel-part.js';
import type { DbOrTx } from '#lib/server/db/index.js';
import { dnsPart } from '#lib/server/dns/dns-restore.js';
import { registriesPart } from '#lib/server/docker/registry-restore.js';
import { gitPart } from '#lib/server/git/git-restore.js';
import { tasksPart } from '#lib/server/host/tasks-restore.js';
import { mailPart } from '#lib/server/mail/mail-restore.js';
import { notificationsPart } from '#lib/server/notify/notify-restore.js';
import { registerMaintenance } from '#lib/server/panel/maintenance.js';
import { startUpdateChecks } from '#lib/server/panel/updates.js';
import { putExport } from '#lib/server/platform/audit-export.js';
import { applyDateTimePrefs } from '#lib/server/platform/datetime-prefs.js';
import { getSetting, setSetting, type SettingKey } from '#lib/server/settings.js';
import { templatesPart } from '#lib/server/store/templates-restore.js';
import { uptimePart } from '#lib/server/uptime/uptime-restore.js';
import { vpnPart } from '#lib/server/vpn/vpn-restore.js';

/** What the owner chose; what the panel found out by itself belongs to this server. */
const OWN_SETTINGS = [
	'app_name',
	'datetime_display',
	'server_note',
	'backup_plan',
	'maintenance',
	'nightly',
	'session_days',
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
	const x = getSetting('audit_export', archive.db);
	if (x) putExport({ ...x, tokenEnc: x.tokenEnc && archive.secret(x.tokenEnc) }, db);
}

export const PARTS: Record<PanelPart, PanelPartOf> = {
	settings: {
		tables: [],
		settings: [...OWN_SETTINGS, 'audit_export', 'audit_export_turn', 'audit_export_state'],
		countedSettings: [...OWN_SETTINGS, 'audit_export'],
		copy: copySettings,
		follow: (db) => {
			registerSchedules(db);
			registerMaintenance(db);
			startUpdateChecks(db);
			applyDateTimePrefs();
		}
	},
	git: gitPart,
	registries: registriesPart,
	notifications: notificationsPart,
	uptime: uptimePart,
	tasks: tasksPart,
	vpn: vpnPart,
	dns: dnsPart,
	mail: mailPart,
	templates: templatesPart
};
