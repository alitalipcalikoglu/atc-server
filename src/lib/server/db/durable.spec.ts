import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => ({ paths: [] as string[], fail: false }));
vi.mock('node:fs/promises', () => ({
	open: (path: string) => {
		opened.paths.push(path);
		return Promise.resolve({
			sync: () => (opened.fail ? Promise.reject(new Error('EIO')) : Promise.resolve()),
			close: () => Promise.resolve()
		});
	}
}));

import { createDb, MIGRATIONS_FOLDER, runMigrations, type Db } from './index.js';
import { onDisk } from './durable.js';
import { setSetting } from '../settings.js';

describe('writes that survive a power cut', () => {
	let dir = '';
	let db: Db;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'atc-durable-'));
		db = createDb(join(dir, 'panel.db'));
		runMigrations(db, MIGRATIONS_FOLDER);
		opened.paths = [];
		opened.fail = false;
	});
	afterEach(() => {
		db.$client.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const wal = () => opened.paths.filter((p) => p.endsWith('panel.db-wal')).length;

	it('forces the log once per change, and not at all when nothing was written', async () => {
		await onDisk(db);
		expect(opened.paths).toEqual([join(dir, 'panel.db-wal'), dir]);
		await onDisk(db);
		expect(wal()).toBe(1);
		setSetting('app_name', `Panel ${opened.paths.length}`, db);
		await onDisk(db);
		expect(wal()).toBe(2);
	});

	it('a write during a sync is not taken for saved by that sync', async () => {
		const first = onDisk(db);
		setSetting('app_name', `Panel ${opened.paths.length}`, db);
		await Promise.all([first, onDisk(db)]);
		expect(wal()).toBe(2);
	});

	// regression: a refused sync was swallowed and the write marked as on the disk
	it('a disk that refuses fails the answer, and the next call tries again', async () => {
		opened.fail = true;
		await expect(onDisk(db)).rejects.toThrow('EIO');
		opened.fail = false;
		opened.paths = [];
		await onDisk(db);
		expect(wal()).toBe(1);
	});
});
