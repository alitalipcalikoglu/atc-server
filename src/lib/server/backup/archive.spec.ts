import { mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as m from '#lib/paraglide/messages.js';
import { closeArchive, useArchive } from './archive-use.js';

const dataDir = await vi.hoisted(async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	return fs.mkdtempSync(`${os.tmpdir()}/archive-`);
});
vi.mock('#lib/server/config.js', async (orig) => {
	const real = await orig<typeof import('#lib/server/config.js')>();
	return { ...real, config: { ...real.config, DATA_DIR: dataDir } };
});
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call: vi.fn() } }));
const { sweepViews, VIEW_KEPT_MS, withArchive } = await import('./archive.js');
const { createDb, runMigrations } = await import('#lib/server/db/index.js');
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

// review (whole-project analysis): a copy of the panel database made to look into a backup stayed
// for as long as the backup did, and one cut short was taken for a whole one
describe('sweepViews', () => {
	it('drops copies older than a week and those cut short, and keeps the rest', () => {
		const dir = join(dataDir, 'restore-view');
		mkdirSync(dir);
		const now = Date.now();
		const file = (name: string, ageMs: number) => {
			writeFileSync(join(dir, name), 'x');
			const at = new Date(now - ageMs);
			utimesSync(join(dir, name), at, at);
		};
		file('1.db', 60_000);
		file('1.db-wal', 60_000);
		file('2.db', VIEW_KEPT_MS + 60_000);
		file('3.db.part', 60_000);
		expect(sweepViews(now)).toBe(2);
		expect(readdirSync(dir).sort()).toEqual(['1.db', '1.db-wal']);

		// regression: a restore that ran into the night lost the copy it was reading
		file('4.db', VIEW_KEPT_MS + 60_000);
		file('4.db-wal', VIEW_KEPT_MS + 60_000);
		const one = useArchive(4);
		const two = useArchive(4);
		one();
		one();
		expect(sweepViews(now)).toBe(0);
		two();
		expect(sweepViews(now)).toBe(2);
	});

	it('counts whoever works with an opened backup, also when the work fails', async () => {
		const run = { id: 7, log: '/restores/x' } as never;
		const { archiveInUse } = await import('./archive-use.js');
		const view = createDb(join(dataDir, 'restore-view', '7.db'));
		runMigrations(view);
		view.$client.close();
		const a = { call: () => Promise.reject(new Error('no key file')) } as never;
		await withArchive(run, () => expect(archiveInUse(7)).toBe(true), a);
		expect(archiveInUse(7)).toBe(false);
		await expect(withArchive(run, () => Promise.reject(new Error('stop')), a)).rejects.toThrow(
			'stop'
		);
		expect(archiveInUse(7)).toBe(false);
	});

	// regression: a backup opened before an update of the panel could not be read after it
	it('makes the copy again when it has the schema of an older panel, or cannot be read', async () => {
		const run = { id: 8, log: '/restores/y' } as never;
		const view = join(dataDir, 'restore-view', '8.db');
		const old = createDb(view);
		runMigrations(old);
		old.$client.exec(
			'delete from __drizzle_migrations where created_at = (select max(created_at) from __drizzle_migrations)'
		);
		old.$client.close();
		let copies = 0;
		const a = {
			call: (op: string, p: { to: string }) => {
				if (op === 'fs.transfer') {
					copies++;
					const fresh = createDb(p.to);
					runMigrations(fresh);
					fresh.$client.close();
				}
				return op === 'fs.read' ? Promise.reject(new Error('no key')) : Promise.resolve({});
			}
		} as never;
		await withArchive(run, () => undefined, a);
		await withArchive(run, () => undefined, a);
		expect(copies).toBe(1);
		for (const f of ['-wal', '-shm']) rmSync(`${view}${f}`, { force: true });
		writeFileSync(view, 'not a database');
		await withArchive(run, () => undefined, a);
		expect(copies).toBe(2);
	});

	it('lets a deletion wait for the last reader, not for ever', async () => {
		const gone = vi.fn(() => Promise.resolve('gone'));
		const done = useArchive(5);
		await expect(closeArchive(5, 10, gone)).rejects.toThrow(m.backup_error_restore_in_use());
		expect(gone).not.toHaveBeenCalled();
		const removed = closeArchive(5, 5000, gone);
		done();
		expect(await removed).toBe('gone');
	});

	// regression: a reader that came between the last look and the end of the deletion lost its folder
	it('lets nobody in from the first look to the end of a deletion', async () => {
		let finish = (): void => {};
		const first = useArchive(6);
		const removed = closeArchive(6, 5000, () => new Promise<void>((r) => (finish = r)));
		const refused = m.backup_error_restore_closing();
		expect(() => useArchive(6)).toThrow(refused);
		first();
		await new Promise((r) => setTimeout(r, 5));
		expect(() => useArchive(6)).toThrow(refused);
		await expect(closeArchive(6, 10, () => Promise.resolve())).rejects.toThrow(refused);
		finish();
		await removed;
		useArchive(6)();
		// also after a deletion that failed
		await expect(closeArchive(6, 10, () => Promise.reject(new Error('disk')))).rejects.toThrow(
			'disk'
		);
		useArchive(6)();
	});
});
