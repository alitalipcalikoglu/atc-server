// scripts/recover.mjs new-key against a real panel database and the panel's own encryption.
import {
	copyFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
	changeKey,
	countSecrets,
	finishKeyChange,
	keyChangePending,
	resealCopies,
	secretsOpened
} from '../../../../scripts/lib/rekey-core.mjs';
import { savedBackupCron, secretsWithoutKey } from '../../../../scripts/lib/setup-core.mjs';
import { parseEnvFile } from '../../../../scripts/lib/env.mjs';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';

const OLD = Buffer.alloc(32, 1).toString('base64');
let dir: string;
let raw: Database.Database;
let env: string;
const read = (key: string) =>
	(raw.prepare('select value from setting where key = ?').get(key) as { value: string }).value;
const put = (key: string, value: string) =>
	raw
		.prepare('insert into setting (key, value, updated_at) values (?, ?, ?)')
		.run(key, value, new Date().toISOString());
const keyNow = () => parseEnvFile(readFileSync(env, 'utf8')).APP_KEY!;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'atc-rekey-'));
	runMigrations(createDb(join(dir, 'panel.db')));
	raw = new Database(join(dir, 'panel.db'));
	env = join(dir, 'panel.env');
	writeFileSync(env, `# kept\nPORT=3900\nAPP_KEY=${OLD}\nORIGIN="https://x.example"\n`, {
		mode: 0o640
	});
	put('plain', JSON.stringify(encryptSecret('s3cret-ü', OLD)));
	put('nested', JSON.stringify({ a: [encryptSecret('', OLD), encryptSecret('two', OLD)], b: 1 }));
	put('foreign', JSON.stringify(encryptSecret('x', Buffer.alloc(32, 9).toString('base64'))));
	put('text', JSON.stringify('v1:not a secret'));
});
afterEach(() => {
	raw.close();
	rmSync(dir, { recursive: true, force: true });
});

const opens = () => {
	const key = keyNow();
	expect(decryptSecret(JSON.parse(read('plain')) as string, key)).toBe('s3cret-ü');
	const nested = JSON.parse(read('nested')) as { a: string[]; b: number };
	expect(nested.a.map((s) => decryptSecret(s, key))).toEqual(['', 'two']);
	expect(nested.b).toBe(1);
};

it('every secret opens with the new key, the rest of both files stays', () => {
	const foreign = read('foreign');
	const r = changeKey(raw, env);
	expect(r).toEqual({ changed: 3, unreadable: ['setting.value'], finished: false });
	expect(keyNow()).not.toBe(OLD);
	opens();
	expect(read('foreign')).toBe(foreign);
	expect(read('text')).toBe('"v1:not a secret"');
	expect(readFileSync(env, 'utf8')).toMatch(/^# kept\nPORT=3900\nAPP_KEY=.+\nORIGIN="https:/);
	expect(statSync(env).mode & 0o777).toBe(0o640);
	expect(existsSync(`${env}.new-key`)).toBe(false);
});

it('a run cut after the database is finished by the next one', () => {
	expect(() =>
		changeKey(raw, env, {
			beforeSwitch: () => {
				throw new Error('power cut');
			}
		})
	).toThrow('power cut');
	expect(keyNow()).toBe(OLD);
	// regression: recover started the panel again with the old key; it now sees the half-done change
	expect(keyChangePending(env)).toBe(true);
	expect(changeKey(raw, env)).toMatchObject({ changed: 3, finished: true });
	expect(keyChangePending(env)).toBe(false);
	opens();
});

it('a run cut before the database starts over', () => {
	writeFileSync(`${env}.new-key`, `APP_KEY=${Buffer.alloc(32, 5).toString('base64')}\n`);
	expect(changeKey(raw, env).finished).toBe(false);
	opens();
});

it('without a usable key nothing changes', () => {
	writeFileSync(env, 'PORT=3900\n');
	expect(() => changeKey(raw, env)).toThrow('APP_KEY');
	expect(decryptSecret(JSON.parse(read('plain')) as string, OLD)).toBe('s3cret-ü');
});

// audit 2026-12-23: the panel started with the old key over a database of the new one
it('the start of the panel ends a change that was cut after the database', () => {
	expect(finishKeyChange(raw, env)).toEqual({ pending: false, finished: false, byNext: 0 });
	expect(() =>
		changeKey(raw, env, {
			beforeSwitch: () => {
				throw new Error('power cut');
			}
		})
	).toThrow('power cut');
	expect(finishKeyChange(raw, env)).toEqual({ pending: true, finished: true, byNext: 3 });
	expect(keyNow()).not.toBe(OLD);
	expect(keyChangePending(env)).toBe(false);
	opens();
});

it('the start of the panel drops a change that never reached the database', () => {
	writeFileSync(`${env}.new-key`, `APP_KEY=${Buffer.alloc(32, 5).toString('base64')}\n`);
	expect(finishKeyChange(raw, env)).toEqual({ pending: true, finished: false, byNext: 0 });
	expect(keyNow()).toBe(OLD);
	expect(keyChangePending(env)).toBe(false);
	opens();
});

// audit 2026-12-23: the copies of the database alone kept the old key; the newest of them was what
// `restore --latest` took, and the panel came back healthy with no secret it could open
it('the copies of the database follow the key', () => {
	const copy = join(dir, 'pre-update-1.db');
	raw.pragma('wal_checkpoint(TRUNCATE)');
	copyFileSync(join(dir, 'panel.db'), copy);
	const before = new Database(copy, { readonly: true });
	expect(secretsOpened(before, OLD)).toEqual({ total: 4, opened: 3 });
	before.close();
	writeFileSync(join(dir, 'broken.db'), 'not a database');
	changeKey(raw, env);
	const key = keyNow();

	expect(resealCopies(Database, [copy, join(dir, 'broken.db')], OLD, key)).toEqual({
		done: [copy],
		failed: [join(dir, 'broken.db')]
	});
	const again = new Database(copy, { readonly: true });
	expect(secretsOpened(again, OLD)).toEqual({ total: 4, opened: 0 });
	expect(secretsOpened(again, key)).toEqual({ total: 4, opened: 3 });
	again.close();
	// a second run finds nothing of the old key left
	expect(resealCopies(Database, [copy], OLD, key).done).toEqual([]);
});

// audit 2026-12-23: a setup that found no APP_KEY wrote a new one over a database full of secrets
it('the setup sees the secrets a new key would lose and the saved backup time', () => {
	raw.pragma('wal_checkpoint(TRUNCATE)');
	expect(countSecrets(raw)).toBe(4);
	expect(secretsWithoutKey(Database, join(dir, 'panel.db'))).toBe(4);
	expect(secretsWithoutKey(Database, join(dir, 'none.db'))).toBe(0);
	writeFileSync(join(dir, 'broken.db'), 'not a database');
	expect(secretsWithoutKey(Database, join(dir, 'broken.db'))).toBe(0);

	expect(savedBackupCron(Database, join(dir, 'panel.db'))).toBeNull();
	put('backup_plan', JSON.stringify({ cron: '30 4 * * *', keep: 7 }));
	raw.pragma('wal_checkpoint(TRUNCATE)');
	expect(savedBackupCron(Database, join(dir, 'panel.db'))).toBe('30 4 * * *');
	expect(savedBackupCron(Database, join(dir, 'none.db'))).toBeNull();
});
