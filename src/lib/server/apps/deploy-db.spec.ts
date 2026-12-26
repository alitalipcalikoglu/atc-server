import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { recipeStep, type AppRow } from '#lib/server/apps/apps.js';
import { changesDatabase, databaseSteps, parseDbChange, saveDatabases } from './deploy-db.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';

const scripts = (o: Record<string, string>) => new Map(Object.entries(o));

describe('steps that change a database', () => {
	it('knows the tools by the command that applies changes', () => {
		for (const c of [
			'npx prisma migrate deploy',
			'npx prisma db push',
			'pnpm drizzle-kit migrate',
			'knex --env production migrate:latest',
			'npx sequelize-cli db:migrate',
			'npx typeorm migration:run -d dist/data.js',
			'node-pg-migrate up'
		])
			expect(changesDatabase(c, scripts({})), c).toBe(true);
		for (const c of [
			'npx prisma generate',
			'npx drizzle-kit generate',
			'npm ci',
			'npm run build',
			'npx prisma migrate status'
		])
			expect(changesDatabase(c, scripts({ build: 'vite build' })), c).toBe(false);
	});

	it('looks into the scripts a command runs, and stops at a circle', () => {
		const s = scripts({
			build: 'npm run prepare-db && vite build',
			'prepare-db': 'prisma migrate deploy',
			postinstall: 'prisma db push',
			loop: 'npm run loop'
		});
		expect(changesDatabase('npm run build', s)).toBe(true);
		expect(changesDatabase('npm ci', s)).toBe(true);
		expect(changesDatabase('npm run loop', s)).toBe(false);
	});

	it('names the steps, the start script included, and leaves out those switched off', () => {
		const step = (name: string, command: string, enabled = true) =>
			recipeStep.parse({ name, command, timeoutMs: 1000, enabled });
		const list = [
			{ name: 'start', command: 'prisma migrate deploy && node .' },
			{ name: 'build', command: 'vite build' }
		];
		expect(databaseSteps([step('build', 'npm run build')], list, true)).toEqual(['start']);
		expect(databaseSteps([step('migrate', 'npm run x')], list, false)).toEqual(['migrate']);
		expect(databaseSteps([step('migrate', 'npm run x', false)], list, false)).toEqual([]);
	});

	it('reads back what it stored and nothing else', () => {
		const c = { steps: ['a'], dumps: [], files: [], folder: null };
		expect(parseDbChange(JSON.stringify(c))).toEqual(c);
		expect(parseDbChange('{')).toBeNull();
		expect(parseDbChange(null)).toBeNull();
	});
});

describe('saveDatabases', () => {
	it('copies a SQLite file in use whole and keeps the newest sets', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'atc-save-'));
		const db = createDb(':memory:');
		runMigrations(db);
		mkdirSync(join(dir, 'shared/data'), { recursive: true });
		writeFileSync(join(dir, 'shared/data/notes.db'), 'not a database');
		for (const n of [1, 2, 3, 4, 5])
			mkdirSync(join(dir, `shared/.before-deploy/2026010${n}`), { recursive: true });
		const live = new DatabaseSync(join(dir, 'shared/data/app.db'));
		try {
			live.exec('PRAGMA journal_mode=WAL; CREATE TABLE t (n); INSERT INTO t VALUES (42)');
			// runs the step the agent would run, as this account
			const agent: AgentLike = {
				call: vi.fn((_op: string, p: never, o: { onEvent: (e: string, d: unknown) => void }) => {
					const { steps } = p as { steps: { cmd: string; args: string[] }[] };
					const out = execFileSync(steps[0].cmd, steps[0].args, { encoding: 'utf8' });
					for (const line of out.split('\n').filter(Boolean))
						o.onEvent('log', { stream: 'out', line });
					return Promise.resolve({ ok: true });
				}) as never
			};
			const row = { dir, user: 'app-x', envEnc: encryptSecret('{}') } as unknown as AppRow;
			const saved = await saveDatabases(row, {
				agent,
				db,
				release: '20260109',
				emit: () => undefined
			});
			expect(saved.files).toEqual(['data/app.db']);
			expect(saved.folder).toBe(`${dir}/shared/.before-deploy/20260109`);
			const copy = new DatabaseSync(join(saved.folder!, 'data/app.db'), { readOnly: true });
			expect(copy.prepare('SELECT n FROM t').get()).toEqual({ n: 42 });
			copy.close();
			expect(readdirSync(join(dir, 'shared/.before-deploy')).sort()).toEqual([
				'20260102',
				'20260103',
				'20260104',
				'20260105',
				'20260109'
			]);
		} finally {
			live.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('fails when the copy failed, so the deploy stops before it changes anything', async () => {
		const db = createDb(':memory:');
		runMigrations(db);
		const agent: AgentLike = { call: vi.fn(() => Promise.resolve({ ok: false })) as never };
		await expect(
			saveDatabases(
				{ dir: '/srv/apps/x', user: 'x', envEnc: encryptSecret('{}') } as unknown as AppRow,
				{
					agent,
					db,
					release: 'r',
					emit: () => undefined
				}
			)
		).rejects.toThrow(/could not be copied/);
	});
});
