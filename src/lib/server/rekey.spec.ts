// scripts/recover.mjs new-key against a real panel database and the panel's own encryption.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { changeKey, keyChangePending } from '../../../scripts/lib/rekey-core.mjs';
import { parseEnvFile } from '../../../scripts/lib/env.mjs';
import { decryptSecret, encryptSecret } from './crypto.js';
import { createDb, runMigrations } from './db/index.js';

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
