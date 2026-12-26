import { beforeEach, describe, expect, it } from 'vitest';
import {
	closeInterruptedRuns,
	closeRun,
	getRun,
	lastBackup,
	lastRun,
	openRun,
	partsLog,
	partsWindow,
	STOPPED,
	type BackupPart
} from './backup-runs.js';
import { backupHooks } from './backup-selection.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';

const open = () => {
	const db = createDb(':memory:');
	runMigrations(db);
	return db;
};
let db = open();
beforeEach(() => void (db = open()));
const at = (minute: number) => new Date(Date.UTC(2026, 0, 2, 3, minute));

describe('the record of a backup run', () => {
	const run = (kind: string, minute: number, repo = 'main') =>
		openRun(db, repo, kind, 'manual', at(minute));

	it('is open until it is closed, and a hook that breaks does not lose the end', () => {
		const heard: string[] = [];
		const broken = () => {
			throw new Error('a hook');
		};
		const hears = (r: { status: string }) => void heard.push(r.status);
		backupHooks.finished.push(broken, hears);
		try {
			const it = run('files', 1);
			expect(getRun(it.id, db)).toMatchObject({ status: 'running', finishedAt: null });
			closeRun(db, it, { status: 'ok', bytes: 5 }, at(2));
			expect(getRun(it.id, db)).toMatchObject({
				status: 'ok',
				bytes: 5,
				finishedAt: at(2).toISOString()
			});
			expect(heard).toEqual(['ok']);
		} finally {
			backupHooks.finished.splice(-2);
		}
	});

	it('that a restart of the panel cut is closed as failed, a finished one stays', () => {
		const done = closeRun(db, run('files', 1), { status: 'ok' }, at(2));
		const cut = run('files', 3);
		expect(closeInterruptedRuns(db, at(4))).toBe(1);
		expect(getRun(cut.id, db)).toMatchObject({ status: 'failed', finishedAt: at(4).toISOString() });
		expect(getRun(done.id, db)?.status).toBe('ok');
	});

	it('that somebody stopped says nothing about the state of the backups', () => {
		const good = closeRun(db, run('backup', 1), { status: 'ok' }, at(2));
		closeRun(db, run('backup', 3), { status: 'failed', error: STOPPED }, at(4));
		expect(lastRun('backup', db)?.id).toBe(good.id);
		expect(lastBackup(db, 'main')?.id).toBe(good.id);
		expect(lastBackup(db, 'other')).toBeUndefined();
	});
});

describe('the parts of a backup', () => {
	const part = (
		label: string,
		from: number,
		to: number,
		more: Partial<BackupPart> = {}
	): BackupPart => ({
		label,
		status: 'ok',
		startedAt: at(from).toISOString(),
		finishedAt: at(to).toISOString(),
		...more
	});

	it('are listed with the time between the first and the last of them', () => {
		const parts = [part('files', 5, 9), part('shop', 1, 20, { inconsistent: true })];
		expect(partsWindow(parts)).toEqual({ from: at(1).toISOString(), to: at(20).toISOString() });
		const lines = partsLog(parts, 'kept: 7', 'down for 3 s').split('\n');
		expect(lines).toHaveLength(5);
		expect(lines[1]).toContain('may be inconsistent');
		expect(lines.slice(-2)).toEqual(['down for 3 s', 'kept: 7']);
		expect(partsWindow([])).toBeNull();
		expect(partsLog([], 'kept: 7')).toBe('kept: 7');
	});
});
