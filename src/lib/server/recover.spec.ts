// scripts/recover.mjs against a real panel database: what it writes must work in the panel.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	clearLocks,
	disableTwoFactor,
	findUser,
	openAccess,
	PASSWORD,
	setPassword
} from '../../../scripts/lib/recover-core.mjs';
import { getUserByUsername } from './auth/users.js';
import { createSession } from './auth/sessions.js';
import { createDb, runMigrations, type Db } from './db/index.js';
import { auditLog, session, user } from './db/schema.js';
import { PASSWORD_MAX, PASSWORD_MIN, needsRehash, verifyHash } from './security/password.js';
import { countSecondFactor, DAY_LIMIT, secondFactorWait } from './security/second-factor-lock.js';
import { listRules, saveRule } from './vpn/store.js';

let dir: string;
let db: Db;
let raw: Database.Database;
const now = new Date().toISOString();
const add = (username: string) =>
	db
		.insert(user)
		.values({
			username,
			passwordHash: 'x',
			totpEnabled: true,
			totpSecretEnc: 'secret',
			recoveryCodes: '["a"]',
			createdAt: now,
			updatedAt: now
		})
		.returning()
		.get();

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'atc-recover-'));
	db = createDb(join(dir, 'panel.db'));
	runMigrations(db);
	raw = new Database(join(dir, 'panel.db'));
	raw.pragma('foreign_keys = ON');
});
afterEach(() => {
	raw.close();
	rmSync(dir, { recursive: true, force: true });
});

describe('the way back into the panel', () => {
	it('sets a password the panel takes and ends the sessions', async () => {
		const row = add('admin');
		createSession(row.id, {}, db);
		expect(PASSWORD).toEqual({ min: PASSWORD_MIN, max: PASSWORD_MAX });
		await expect(setPassword(raw, findUser(raw), 'short')).rejects.toThrow('12');
		await setPassword(raw, findUser(raw), 'correct horse battery');
		const after = getUserByUsername('admin', db)!;
		expect(await verifyHash(after.passwordHash, 'correct horse battery')).toBe(true);
		expect(needsRehash(after.passwordHash)).toBe(false);
		expect(db.select().from(session).all()).toEqual([]);
		expect(db.select().from(auditLog).all()).toMatchObject([
			{ actor: 'root', action: 'account.recover.password', target: 'admin' }
		]);
	});

	// review: the lock of wrong two-step codes outlives a restart of the panel, so the command ends it
	it('ends the locks kept in the database, and does without the table', () => {
		const row = add('admin');
		for (let i = 0; i < DAY_LIMIT; i++) countSecondFactor(row.id, db);
		expect(secondFactorWait(row.id, db)).toBeGreaterThan(0);
		clearLocks(raw);
		expect(secondFactorWait(row.id, db)).toBe(0);
		raw.exec('drop table second_factor_lock');
		expect(() => clearLocks(raw)).not.toThrow();
	});

	it('ends sign-ins that are under way', async () => {
		add('admin');
		const version = () => getUserByUsername('admin', db)!.authVersion;
		disableTwoFactor(raw, findUser(raw));
		expect(version()).toBe(1);
		await setPassword(raw, findUser(raw), 'correct horse battery');
		expect(version()).toBe(2);
	});

	it('switches two-step sign-in off', () => {
		add('admin');
		disableTwoFactor(raw, findUser(raw));
		expect(getUserByUsername('admin', db)).toMatchObject({
			totpEnabled: false,
			totpSecretEnc: null,
			recoveryCodes: null
		});
	});

	it('asks which account when there are several', () => {
		expect(() => findUser(raw)).toThrow(/sihirbaz/);
		add('admin');
		add('second');
		expect(() => findUser(raw)).toThrow('admin, second');
		expect(() => findUser(raw, 'nobody')).toThrow('nobody');
		expect(findUser(raw, 'second').username).toBe('second');
	});

	it('opens the panel and SSH again and leaves the other VPN rules', () => {
		for (const kind of ['panel', 'ssh'] as const) saveRule(kind, '', null, db);
		saveRule('port', '9000/tcp', null, db);
		expect(openAccess(raw)).toEqual(['panel', 'ssh']);
		expect(listRules(db).map((r) => r.kind)).toEqual(['port']);
		expect(openAccess(raw)).toEqual([]);
	});
});
