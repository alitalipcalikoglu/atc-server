import { beforeEach, describe, expect, it } from 'vitest';
import { audit } from '#lib/server/platform/audit.js';
import { createDb, runMigrations, type Db } from './db/index.js';
import { auditLog } from './db/schema.js';
import {
	checkSettings,
	getSetting,
	setSetting,
	settingSchemas,
	unreadableSettings
} from './settings.js';
import { setting } from './db/schema.js';
import { checkPresetFor, presetFor, retentionPresetFor } from '#lib/backups.js';

let db: Db;

beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db);
});

describe('settings service', () => {
	it('returns undefined for an unset key', () => {
		expect(getSetting('app_name', db)).toBeUndefined();
	});

	it('stores and updates a value', () => {
		setSetting('app_name', 'My Panel', db);
		expect(getSetting('app_name', db)).toBe('My Panel');
		setSetting('app_name', 'Other', db);
		expect(getSetting('app_name', db)).toBe('Other');
	});

	it('validates values with the per-key schema', () => {
		expect(() => setSetting('app_name', '   ', db)).toThrow();
		expect(() => setSetting('app_name', 'x'.repeat(41), db)).toThrow();
	});

	it('ignores a stored value that no longer matches its schema', () => {
		db.$client
			.prepare("insert into setting (key, value, updated_at) values ('app_name', '123', 'x')")
			.run();
		expect(getSetting('app_name', db)).toBeUndefined();
	});

	it('runs migrations twice without error', () => {
		expect(() => runMigrations(db)).not.toThrow();
	});
});

describe('audit service', () => {
	it('writes a row', () => {
		audit('admin', 'x.y', 'target', { a: 1 }, '127.0.0.1', db);
		audit('admin', 'x.z', undefined, undefined, undefined, db);
		const rows = db.select().from(auditLog).all();
		expect(rows).toHaveLength(2);
		expect(rows[0]).toMatchObject({
			actor: 'admin',
			action: 'x.y',
			target: 'target',
			detail: '{"a":1}',
			ip: '127.0.0.1'
		});
		expect(rows[1]).toMatchObject({ target: null, detail: null, ip: null });
	});
});

describe('backup plan defaults', () => {
	it('start on: nightly 03:00, a weekly check on Sunday 05:00 and the balanced retention', () => {
		const plan = settingSchemas.backup_plan.parse({});
		expect(plan.enabled).toBe(true);
		expect(presetFor(plan.cron)).toBe('nightly');
		expect(checkPresetFor(plan.checkCron)).toBe('weekly');
		expect(retentionPresetFor(plan.policy)).toBe('balanced');
	});
});

// audit 2026-12-23: a stored value this release could not read fell back to its default without a
// trace, and the next save of the page that showed the default wrote over it
describe('a stored setting that cannot be read', () => {
	const store = (key: string, value: string) =>
		db.insert(setting).values({ key, value, updatedAt: '2026-12-24T00:00:00.000Z' }).run();

	it('is named at the start, and the others are left alone', () => {
		setSetting('app_name', 'Fine', db);
		store('maintenance', '{"appReleases": "many"}');
		store('trusted_proxies', 'not json');
		expect(checkSettings(db)).toEqual(['maintenance', 'trusted_proxies']);
		expect(unreadableSettings(db)).toEqual(['maintenance', 'trusted_proxies']);
		expect(getSetting('maintenance', db)).toBeUndefined();
		expect(getSetting('app_name', db)).toBe('Fine');
		// nothing to say on a server where all of them read
		const clean = createDb(':memory:');
		runMigrations(clean);
		setSetting('app_name', 'Fine', clean);
		expect(checkSettings(clean)).toEqual([]);
		expect(getSetting('settings_unreadable', clean)).toBeUndefined();
	});

	it('is put aside as it was before a save writes over it, and counts as readable from then on', () => {
		store('app_name', '{"old": "shape"}');
		checkSettings(db);
		setSetting('app_name', 'New', db);
		expect(getSetting('app_name', db)).toBe('New');
		const note = getSetting('settings_unreadable', db);
		expect(note?.keys).toEqual([]);
		expect(note?.kept.app_name?.value).toBe('{"old": "shape"}');
		expect(checkSettings(db)).toEqual([]);
	});
});
