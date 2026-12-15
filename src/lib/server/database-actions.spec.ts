import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createDb, runMigrations } from './db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	audits: [] as string[]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/audit.js', () => ({
	audit: (_actor: string, action: string) => state.audits.push(action)
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('./db/index.js')>()),
	getDb: () => state.db
}));

import {
	controlAction,
	createDatabaseAction,
	deleteDatabaseAction,
	deleteDumpAction,
	dumpAction,
	restoreAction
} from './database-actions.js';
import { getDatabase, listDatabases, listDumps } from './databases.js';
import { listContainers } from './docker.js';
import { getJob, resetJobs } from './jobs.js';

function event(fields: Record<string, string>) {
	return {
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/databases'),
		request: new Request('http://x/databases', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		getClientAddress: () => '127.0.0.1'
	} as unknown as RequestEvent;
}
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('database actions', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		const db = createDb(':memory:');
		runMigrations(db);
		state.db = db;
		state.audits.length = 0;
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
		resetJobs();
	});

	it('validates the form and reports field errors', async () => {
		const r = await createDatabaseAction(
			event({ name: '', engine: 'oracle', dbName: 'Bad Name', version: 'x;y' })
		);
		expect(r).toMatchObject({ ok: false });
		const errors = (r as { fieldErrors: Record<string, string> }).fieldErrors;
		expect(Object.keys(errors).sort()).toEqual(['dbName', 'engine', 'name', 'version']);
		expect(listDatabases()).toHaveLength(0);
	});

	it('creates a database, provisions its container and returns the password once', async () => {
		const r = await createDatabaseAction(
			event({ name: 'Shop Action', engine: 'postgres', expose: 'true' })
		);
		expect(r).toMatchObject({ ok: true, id: 'shop-action' });
		const info = (r as unknown as { info: { password: string; urlHost: string } }).info;
		expect(info.password.length).toBeGreaterThan(20);
		expect(info.urlHost).toContain('127.0.0.1:5000');
		await settle();
		expect((await listContainers()).some((c) => c.name === 'atc-db-shop-action')).toBe(true);
		expect(state.audits).toContain('databases.create');
	});

	it('dumps, restores, deletes the dump and the database', async () => {
		await createDatabaseAction(event({ name: 'Flow', engine: 'mariadb', expose: 'false' }));
		await settle();
		expect(await controlAction(event({ id: 'flow', action: 'restart' }))).toMatchObject({
			ok: true,
			kind: 'restart'
		});
		expect(await dumpAction(event({ id: 'flow' }))).toMatchObject({ ok: true });
		await settle();
		const [dump] = listDumps('flow');
		expect(dump).toMatchObject({ status: 'ok', size: 1234 });
		expect(await restoreAction(event({ id: 'flow', dumpId: String(dump.id) }))).toMatchObject({
			ok: true
		});
		await settle();
		expect(await restoreAction(event({ id: 'flow', dumpId: '999' }))).toMatchObject({ ok: false });
		expect(await deleteDumpAction(event({ id: 'flow', dumpId: String(dump.id) }))).toMatchObject({
			ok: true
		});
		expect(listDumps('flow')).toHaveLength(0);
		expect(await deleteDatabaseAction(event({ id: 'flow' }))).toMatchObject({ ok: true });
		expect(getDatabase('flow')).toBeUndefined();
		expect((await listContainers()).some((c) => c.name === 'atc-db-flow')).toBe(false);
	});

	it('restores key-value engines as a job too (file swap plus container recreations)', async () => {
		await createDatabaseAction(event({ name: 'Cache', engine: 'valkey', expose: 'false' }));
		await settle();
		await dumpAction(event({ id: 'cache' }));
		await settle();
		const [dump] = listDumps('cache');
		const r = await restoreAction(event({ id: 'cache', dumpId: String(dump.id) }));
		expect(r).toMatchObject({ ok: true });
		await settle();
		const jobId = r.ok && typeof r.jobId === 'string' ? r.jobId : '';
		const lines = (getJob(jobId)?.lines ?? []).join('\n');
		expect(lines).toContain('disable appendonly');
		expect(lines).toContain('re-enable appendonly');
		expect(lines).toContain('== done');
	});
});
