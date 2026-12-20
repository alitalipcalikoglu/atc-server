// The `maintenance` setting with its defaults; kept apart from maintenance.ts so the modules it
// prunes (backups, login) can read the limits without an import cycle.
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, settingSchemas, type SettingValue } from '#lib/server/settings.js';

export type MaintenanceSettings = SettingValue<'maintenance'>;
export const DEFAULT_MAINTENANCE: MaintenanceSettings = settingSchemas.maintenance.parse({});

export const getMaintenance = (db: Db = getDb()): MaintenanceSettings =>
	getSetting('maintenance', db) ?? DEFAULT_MAINTENANCE;

/** When the panel's own daily jobs run. */
export type NightlyTimes = SettingValue<'nightly'>;
export const DEFAULT_NIGHTLY: NightlyTimes = settingSchemas.nightly.parse({});
export const getNightly = (db: Db = getDb()): NightlyTimes =>
	getSetting('nightly', db) ?? DEFAULT_NIGHTLY;
