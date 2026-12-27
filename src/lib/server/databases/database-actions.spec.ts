import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	audits: [] as string[]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string) => state.audits.push(action)
}));
vi.mock('#lib/server/agent/client.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	agent: (await import('#lib/server/agent/stand-ins-testing.js')).standInAgent
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));

import {
	controlAction,
	createDatabaseAction,
	deleteDatabaseAction,
	deleteDumpAction,
	dumpAction,
	passwordAction,
	restoreAction,
	updateDatabaseAction,
	upgradeAction
} from './database-actions.js';
import {
	claimDatabase,
	DatabaseBusyError,
	databaseJob,
	withDatabase
} from '#lib/server/databases/holds.js';
import { getDatabase, listDatabases } from '#lib/server/databases/rows.js';
import { listDumps } from '#lib/server/databases/dumps.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { follow, getJob, resetJobs } from '#lib/server/platform/jobs.js';
import { jobsEnded } from '#lib/server/platform/jobs-testing.js';
import * as m from '#lib/paraglide/messages.js';
import { testDb } from '#lib/server/db/db-testing.js';

/** Whether anybody holds the database: then nobody gets it alone. */
function databaseBusy(id: string): boolean {
	try {
		claimDatabase(id, 'alone')();
		return false;
	} catch {
		return true;
	}
}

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

describe('database actions', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		const db = testDb();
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
		await jobsEnded();
		expect((await listContainers()).some((c) => c.name === 'atc-db-shop-action')).toBe(true);
		expect(state.audits).toContain('databases.create');
	});

	it('dumps, restores, deletes the dump and the database', async () => {
		await createDatabaseAction(event({ name: 'Flow', engine: 'mariadb', expose: 'false' }));
		await jobsEnded();
		expect(await controlAction(event({ id: 'flow', action: 'restart' }))).toMatchObject({
			ok: true,
			kind: 'restart'
		});
		expect(await dumpAction(event({ id: 'flow' }))).toMatchObject({ ok: true });
		await jobsEnded();
		const [dump] = listDumps('flow');
		expect(dump).toMatchObject({ status: 'ok', size: 1234 });
		expect(await restoreAction(event({ id: 'flow', dumpId: String(dump.id) }))).toMatchObject({
			ok: true
		});
		await jobsEnded();
		expect(await restoreAction(event({ id: 'flow', dumpId: '999' }))).toMatchObject({ ok: false });
		expect(await deleteDumpAction(event({ id: 'flow', dumpId: String(dump.id) }))).toMatchObject({
			ok: true
		});
		// what was there before the load was saved by itself, and stays
		expect(listDumps('flow').map((d) => d.path)).toEqual([
			expect.stringMatching(/\/load-[^/]+$/) as string
		]);
		expect(await deleteDatabaseAction(event({ id: 'flow' }))).toMatchObject({ ok: true });
		expect(getDatabase('flow')).toBeUndefined();
		expect((await listContainers()).some((c) => c.name === 'atc-db-flow')).toBe(false);
	});

	it('restores key-value engines as a job too (file swap plus container recreations)', async () => {
		await createDatabaseAction(event({ name: 'Cache', engine: 'valkey', expose: 'false' }));
		await jobsEnded();
		await dumpAction(event({ id: 'cache' }));
		await jobsEnded();
		const [dump] = listDumps('cache');
		const r = await restoreAction(event({ id: 'cache', dumpId: String(dump.id) }));
		expect(r).toMatchObject({ ok: true });
		await jobsEnded();
		const jobId = r.ok && typeof r.jobId === 'string' ? r.jobId : '';
		const lines = (getJob(jobId)?.lines ?? []).join('\n');
		expect(lines).toContain('disable appendonly');
		expect(lines).toContain('re-enable appendonly');
		expect(lines).toContain('== done');
	});

	// regression: the kinds of the jobs differ, so a change of port recreated the container
	// under a running restore, and a database with a job under way could be removed
	it('while a restore holds the database, nothing else touches it', async () => {
		await createDatabaseAction(event({ name: 'Held', engine: 'postgres', expose: 'false' }));
		await jobsEnded();
		await dumpAction(event({ id: 'held' }));
		await jobsEnded();
		const [dump] = listDumps('held');
		const before = JSON.stringify(await listContainers(true));
		const busy = { ok: false, error: m.db_error_busy() };
		const all = {
			stop: () => controlAction(event({ id: 'held', action: 'stop' })),
			restart: () => controlAction(event({ id: 'held', action: 'restart' })),
			settings: () => updateDatabaseAction(event({ id: 'held', name: 'Held', expose: 'true' })),
			password: () => passwordAction(event({ id: 'held' })),
			upgrade: () => upgradeAction(event({ id: 'held' })),
			restore: () => restoreAction(event({ id: 'held', dumpId: String(dump.id) })),
			dump: () => dumpAction(event({ id: 'held' })),
			remove: () => deleteDatabaseAction(event({ id: 'held' }))
		};
		// what holds it alone (a restore, an update, a new password, a removal)
		let release = claimDatabase('held', 'alone');
		expect(databaseBusy('held')).toBe(true);
		for (const [name, act] of Object.entries(all)) expect(await act(), name).toMatchObject(busy);
		release();
		// a dump only reads: everything that changes the database waits for it too
		release = claimDatabase('held', 'shared');
		for (const [name, act] of Object.entries(all))
			if (name !== 'dump') expect(await act(), name).toMatchObject(busy);
		release();
		release();
		expect(databaseBusy('held')).toBe(false);
		// nothing was stopped, made again or removed meanwhile
		expect(JSON.stringify(await listContainers(true))).toBe(before);
		expect(getDatabase('held')).toBeDefined();
		expect(listDumps('held')).toHaveLength(1);
		// another database is not held up
		await createDatabaseAction(event({ name: 'Other', engine: 'postgres', expose: 'false' }));
		await jobsEnded();
		release = claimDatabase('held', 'alone');
		expect(await controlAction(event({ id: 'other', action: 'restart' }))).toMatchObject({
			ok: true
		});
		release();
		// and once it is free the work runs
		expect(await all.restore()).toMatchObject({ ok: true });
		await jobsEnded();
		expect(await all.password()).toMatchObject({ ok: true });
		await jobsEnded();
		expect(await all.remove()).toMatchObject({ ok: true });
	});

	it('holds are counted, a job inside a job shares its hold, and a failed job lets go', async () => {
		const a = claimDatabase('x', 'shared');
		const b = claimDatabase('x', 'shared');
		expect(() => claimDatabase('x', 'alone')).toThrow(DatabaseBusyError);
		a();
		a();
		expect(() => claimDatabase('x', 'alone')).toThrow(DatabaseBusyError);
		b();
		claimDatabase('x', 'alone')();
		expect(databaseBusy('x')).toBe(false);

		const seen: string[] = [];
		const outer = databaseJob('x', 'alone', 'test.outer:x', async (emit) => {
			// the dump an update takes first: part of the work that holds the database
			await follow(
				databaseJob('x', 'shared', 'test.inner:x', () => {
					seen.push('inner');
					return Promise.resolve(null);
				}),
				emit
			);
			// still held by the outer job after the inner one ended
			seen.push(String(databaseBusy('x')));
			await withDatabase('x', () => Promise.resolve(seen.push('step')));
			throw new Error('fails');
		});
		expect(() => databaseJob('x', 'shared', 'test.other:x', () => Promise.resolve(null))).toThrow(
			DatabaseBusyError
		);
		await jobsEnded();
		expect(getJob(outer.id)?.status).toBe('failed');
		expect(seen).toEqual(['inner', 'true', 'step']);
		expect(databaseBusy('x')).toBe(false);
	});
});
