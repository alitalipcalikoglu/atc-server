// scripts/recover.mjs against a real panel database: what it writes must work in the panel.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	clearLocks,
	noteKeyChange,
	unlock,
	disableTwoFactor,
	findUser,
	openAccess,
	panelDoor,
	setPassword,
	sshPorts
} from '../../../../scripts/lib/recover-core.mjs';
import { getUserByUsername } from '#lib/server/auth/users.js';
import { createSession } from '#lib/server/auth/sessions.js';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import { auditLog, passkey, session, user } from '#lib/server/db/schema.js';
import {
	PASSWORD_MAX,
	PASSWORD_MIN,
	needsRehash,
	verifyHash
} from '#lib/server/security/password.js';
import {
	countSecondFactor,
	DAY_LIMIT,
	secondFactorWait
} from '#lib/server/security/second-factor-lock.js';
import { listRules, saveRule } from '#lib/server/vpn/store.js';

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
		// one that somebody else left in the account would open the panel without the new password
		const key = { id: 'k', userId: row.id, name: 'x', rpId: 'panel.example.test', publicKey: 'x' };
		db.insert(passkey)
			.values({ ...key, createdAt: now })
			.run();
		await expect(setPassword(raw, findUser(raw), 'short')).rejects.toThrow(String(PASSWORD_MIN));
		// regression: the command line took what the panel's own form refuses
		await expect(setPassword(raw, findUser(raw), 'x'.repeat(PASSWORD_MAX + 1))).rejects.toThrow(
			String(PASSWORD_MAX)
		);
		await expect(setPassword(raw, findUser(raw), 'password1234')).rejects.toThrow(/yaygın/);
		await expect(setPassword(raw, findUser(raw), 'my-Admin-secret-9')).rejects.toThrow(
			/kullanıcı adını/
		);
		expect(db.select().from(session).all()).toHaveLength(1);
		await setPassword(raw, findUser(raw), 'correct horse battery');
		expect(db.select().from(passkey).all()).toEqual([]);
		const after = getUserByUsername('admin', db)!;
		expect(await verifyHash(after.passwordHash, 'correct horse battery')).toBe(true);
		expect(needsRehash(after.passwordHash)).toBe(false);
		expect(db.select().from(session).all()).toEqual([]);
		expect(db.select().from(auditLog).all()).toMatchObject([
			{ actor: 'root', action: 'account.recover.password', target: 'admin' }
		]);
	});

	// regression: the lock of wrong two-step codes outlives a restart of the panel, so the command ends it
	it('ends the locks kept in the database, and does without the table', () => {
		const row = add('admin');
		for (let i = 0; i < DAY_LIMIT; i++) countSecondFactor(row.id, db);
		expect(secondFactorWait(row.id, db)).toBeGreaterThan(0);
		clearLocks(raw);
		expect(secondFactorWait(row.id, db)).toBe(0);
		raw.exec('drop table second_factor_lock');
		expect(() => clearLocks(raw)).not.toThrow();
	});

	// regression: these two recovery commands left no line in the audit log
	it('writes down that root ended the locks and changed the key', () => {
		unlock(raw);
		noteKeyChange(raw, 7);
		const lines = raw
			.prepare(`select actor, action, target from audit_log where action like 'account.recover.%'`)
			.all();
		expect(lines).toEqual([
			{ actor: 'root', action: 'account.recover.unlock', target: 'locks' },
			{ actor: 'root', action: 'account.recover.key', target: '7 secrets' }
		]);
	});

	it('ends sign-ins that are under way', async () => {
		add('admin');
		const version = () => getUserByUsername('admin', db)!.authVersion;
		disableTwoFactor(raw, findUser(raw));
		expect(version()).toBe(1);
		await setPassword(raw, findUser(raw), 'correct horse battery');
		expect(db.select().from(passkey).all()).toEqual([]);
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

	// regression: `sshd -T` failing ended the command half way, after the rule had left the
	// database, and the next run no longer opened the port
	it('finds the SSH ports from sshd, and from its files when sshd cannot say', () => {
		expect(sshPorts('port 22\nlistenaddress 0.0.0.0:2222\nport 22\n', '')).toEqual(['22', '2222']);
		expect(sshPorts(null, '# Port 22\nPort 2200\n  port 2201\n')).toEqual(['2200', '2201']);
		expect(sshPorts(null, 'PermitRootLogin no\n')).toEqual(['22']);
		expect(sshPorts('', '')).toEqual(['22']);
	});

	// regression: with the agent down Caddy kept its 403 and the command said "removed"
	it('looks through Caddy after opening the panel, and starts the agent when it is what is missing', async () => {
		const did: string[] = [];
		const door = (codes: (number | null)[], agent: boolean) =>
			panelDoor({
				status: () => Promise.resolve(codes.length > 1 ? codes.shift()! : codes[0]),
				agentActive: () => agent,
				restartAgent: () => void did.push('agent'),
				restartPanel: () => void did.push('panel'),
				wait: () => Promise.resolve(),
				tries: 3
			});
		expect(await door([403, 200], true)).toBe('open');
		expect(await door([403], true)).toBe('closed');
		expect(did).toEqual([]);
		// the agent was down: started, the panel loads the configuration again, the door opens
		expect(await door([403, 403, 403, 403, 302], false)).toBe('open');
		expect(did).toEqual(['agent', 'panel']);
		expect(await door([null], false)).toBe('unknown');
	});
});
