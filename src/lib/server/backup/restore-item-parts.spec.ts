// What belongs to one backup: the parts a restore is offered.
import * as m from '#lib/paraglide/messages.js';
import { state, world, call, snap, snapshots, db, saved } from './restore-item-testing.js';
import { readdirSync } from 'node:fs';
import { manifestFile, manifestText } from '#lib/backup-manifest.js';
import { describe, expect, it, vi } from 'vitest';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { upgradeCopy } from './archive.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { getSetStatus, partsOfSet } from './backup-sets.js';
import { LISTED_TAG } from '#lib/backups.js';
import { wholeBackupOf, filesCandidate } from './restore-item.js';
import {
	forgetManifests,
	MANIFEST_READS_WAITING,
	PartsLost,
	partsOfBackup,
	sameBackup
} from './backup-parts.js';

describe('what belongs to one backup', () => {
	it('is everything of this server up to the next file snapshot', () => {
		expect(sameBackup(snapshots, 'files1').map((s) => s.id)).toEqual(['stack1']);
		expect(sameBackup(snapshots, 'files2').map((s) => s.id)).toEqual(['stack2']);
		expect(sameBackup(snapshots, 'gone')).toEqual([]);
	});
	// regression: matching by time gave a dump that ended after the next backup began to the wrong
	// backup, and took another server's snapshot saved in between; the panel's record decides now
	it('is what the panel recorded for that backup when it has the record', () => {
		const late = [...snapshots, snap('late1', '2026-12-02T03:30:00Z', ['db', 'db:x'])];
		expect(sameBackup(late, 'files1', new Set(['stack1', 'late1'])).map((s) => s.id)).toEqual([
			'stack1',
			'late1'
		]);
		expect(sameBackup(late, 'files2', new Set(['stack2'])).map((s) => s.id)).toEqual(['stack2']);
		expect(
			wholeBackupOf(
				late,
				late.find((s) => s.id === 'late1')!,
				filesCandidate(
					late,
					late.find((s) => s.id === 'late1')!,
					'files1'
				),
				new Set(['stack1', 'late1'])
			)?.id
		).toBe('files1');
	});
	// regression: a Docker volume backup had no way back from its own menu
	// regression: without the panel's records (another server, a lost panel) the parts were matched
	// by time again, and a dump saved late went to the next backup
	it('is what the backup wrote into the repository when the panel has no record', async () => {
		const files = 'aaaaaaaa00000001';
		const list = [
			snap(files, '2026-12-01T03:00:00Z', ['files']),
			snap('aaaaaaaa00000002', '2026-12-02T03:00:00Z', ['files']),
			snap('bbbbbbbb00000001', '2026-12-02T03:30:00Z', ['db', 'db:x']),
			// written before 1.45.0: one name for all, found by time
			{
				...snap('cccccccc00000001', '2026-12-02T03:31:00Z', ['manifest']),
				paths: ['/atc-backup-manifest.json']
			},
			{
				...snap('cccccccc00000002', '2026-12-02T04:00:00Z', ['manifest']),
				paths: ['/atc-backup-manifest.json']
			}
		];
		world.dumps = {
			// another backup's list comes first; the right one is found after it
			cccccccc00000001: manifestText('aaaaaaaa00000002', []),
			cccccccc00000002: manifestText(files, ['bbbbbbbb00000001'])
		};
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r1', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		const parts = await partsOfBackup(list, files, deps);
		expect([...(parts ?? [])]).toEqual(['bbbbbbbb00000001']);
		expect(sameBackup(list, files, parts).map((s) => s.id)).toEqual(['bbbbbbbb00000001']);
		// regression: read once and written down, apart from the run history retention could lose
		expect([...(partsOfSet('r1', files, db) ?? [])]).toEqual(['bbbbbbbb00000001']);
		// a backup that wrote no list falls back to the time
		world.dumps = {};
		expect(await partsOfBackup(list, 'aaaaaaaa00000002', deps)).toBeNull();
		// the lists read are not left behind
		expect(
			readdirSync(`${state.root}/data/restores`).filter((f) => f.startsWith('manifest-'))
		).toEqual([]);
	});

	// regression: a list read for the first time wrote down only the parts still there, with the outcome
	// the list gave: a backup whose database part had gone counted as whole
	it('writes a backup whose list names a part that is gone as partial, and one past a cut list not yet', async () => {
		const files = 'aaaaaaaa00000003';
		const list = [
			snap(files, '2026-12-03T03:00:00Z', ['files', LISTED_TAG]),
			{
				...snap('cccccccc00000003', '2026-12-03T03:31:00Z', ['manifest']),
				paths: [`/${manifestFile(files)}`]
			}
		];
		world.dumps = { cccccccc00000003: manifestText(files, ['bbbbbbbb00000009'], 'ok') };
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r6', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		// a list that may be cut: nothing written down, the outcome is not known
		forgetManifests();
		expect([...((await partsOfBackup(list, files, deps)) ?? [])]).toEqual([]);
		expect(partsOfSet('r6', files, db)).toBeNull();
		// the whole repository: the part is gone
		forgetManifests();
		await partsOfBackup(list, files, { ...deps, complete: true });
		expect(getSetStatus('r6', files, db)).toBe('partial');
	});

	// regression: two reads of one list (the page and retention) dumped into one file: one removed
	// the other's before it was read
	it('reads one list twice at once, each from a file of its own', async () => {
		const files = 'aaaaaaaa00000004';
		const list = [
			snap(files, '2026-12-04T03:00:00Z', ['files', LISTED_TAG]),
			snap('bbbbbbbb00000004', '2026-12-04T03:10:00Z', ['db', 'db:x']),
			{
				...snap('cccccccc00000004', '2026-12-04T03:31:00Z', ['manifest']),
				paths: [`/${manifestFile(files)}`]
			}
		];
		world.dumps = { cccccccc00000004: manifestText(files, ['bbbbbbbb00000004'], 'ok') };
		const outs: string[] = [];
		let bothDumped: () => void = () => undefined;
		const dumped = new Promise<void>((go) => (bothDumped = go));
		const restic = {
			call: async (op: string, params: unknown, opts?: unknown) => {
				const r = await call(op, params, opts);
				if (op === 'restic.dump') {
					outs.push((params as { outFile: string }).outFile);
					if (outs.length === 2) bothDumped();
					// each waits for the other to be dumped before it is read
					await dumped;
				}
				return r;
			}
		} as AgentLike;
		forgetManifests();
		const deps = {
			db,
			restic,
			a: { call } as AgentLike,
			repo: { id: 'r7', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		const [one, two] = await Promise.all([
			partsOfBackup(list, files, deps),
			partsOfBackup(list, files, { ...deps, complete: true })
		]);
		expect([...(one ?? [])]).toEqual(['bbbbbbbb00000004']);
		expect([...(two ?? [])]).toEqual(['bbbbbbbb00000004']);
		expect(new Set(outs).size).toBe(2);
	});

	// regression: a backup of a server that names its lists, whose own list is gone, had its parts
	// guessed from the times: another backup's database could be restored with it
	it('guesses no parts for a backup whose named list is missing', async () => {
		forgetManifests();
		const files = 'abababab00000002';
		const list = [
			snap('abababab00000001', '2026-12-04T00:00:00Z', ['files']),
			{
				...snap('acacacac00000001', '2026-12-04T00:10:00Z', ['manifest']),
				paths: [`/${manifestFile('abababab00000001')}`]
			},
			snap(files, '2026-12-05T00:00:00Z', ['files']),
			snap('bbbbbbbb0000000a', '2026-12-05T00:30:00Z', ['db', 'db:y'])
		];
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r8', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		await expect(partsOfBackup(list, files, deps)).rejects.toThrow(m.restore_error_parts_lost());
	});

	// regression: once the lists before it were let go, a backup whose own list was lost had its parts
	// guessed from the times again; its file snapshot says it has a list
	it('guesses no parts for a backup marked as listed, whatever is left of older lists', async () => {
		forgetManifests();
		const files = 'adadadad00000001';
		const list = [
			snap(files, '2026-12-06T00:00:00Z', ['files', LISTED_TAG]),
			snap('bbbbbbbb0000000b', '2026-12-06T00:30:00Z', ['db', 'db:y'])
		];
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r7', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		await expect(partsOfBackup(list, files, deps)).rejects.toBeInstanceOf(PartsLost);
	});

	// regression: the snapshots page read the list of every backup at once
	it('reads at most two lists out of the repository at once', async () => {
		forgetManifests();
		const ids = Array.from({ length: 5 }, (_, i) => `a0a0a0a00000000${i}`);
		const list = ids.flatMap((files, i) => [
			snap(files, `2026-12-0${i + 1}T00:00:00Z`, ['files']),
			{
				...snap(`a1a1a1a10000000${i}`, `2026-12-0${i + 1}T00:10:00Z`, ['manifest']),
				paths: [`/${manifestFile(files)}`]
			}
		]);
		world.dumps = Object.fromEntries(
			ids.map((f, i) => [`a1a1a1a10000000${i}`, manifestText(f, [])])
		);
		let open = 0;
		let most = 0;
		let release: () => void = () => undefined;
		const gate = new Promise<void>((go) => (release = go));
		const restic = {
			call: async (op: string, params: unknown, opts?: unknown) => {
				if (op !== 'restic.dump') return call(op, params, opts);
				most = Math.max(most, ++open);
				await gate;
				open--;
				return call(op, params, opts);
			}
		} as AgentLike;
		const deps = {
			db,
			restic,
			a: { call } as AgentLike,
			repo: { id: 'r6', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		const all = Promise.all(ids.map((f) => partsOfBackup(list, f, deps)));
		await vi.waitFor(() => expect(open).toBe(2));
		release();
		expect((await all).map((p) => p?.size)).toEqual([0, 0, 0, 0, 0]);
		expect(most).toBe(2);
	});

	// regression: the reads waiting had no bound, and one nobody waited for any more stayed in line
	it('lets a few reads wait, refuses more, and drops one whose asker gave up', async () => {
		forgetManifests();
		const n = MANIFEST_READS_WAITING + 4;
		const ids = Array.from({ length: n }, (_, i) => `b0b0b0b0${String(i).padStart(8, '0')}`);
		const list = ids.flatMap((files, i) => [
			snap(files, `2026-11-01T00:${String(i).padStart(2, '0')}:00Z`, ['files']),
			{
				...snap(
					`b1b1b1b1${String(i).padStart(8, '0')}`,
					`2026-11-01T01:${String(i).padStart(2, '0')}:00Z`,
					['manifest']
				),
				paths: [`/${manifestFile(files)}`]
			}
		]);
		world.dumps = Object.fromEntries(
			ids.map((f, i) => [`b1b1b1b1${String(i).padStart(8, '0')}`, manifestText(f, [], 'warning')])
		);
		let release: () => void = () => undefined;
		const gate = new Promise<void>((go) => (release = go));
		const restic = {
			call: async (op: string, params: unknown, opts?: unknown) => {
				if (op === 'restic.dump') await gate;
				return call(op, params, opts);
			}
		} as AgentLike;
		const repo = { id: 'r5', spec: { kind: 'local' as const, path: '/r', password: '' } };
		const deps = { db, restic, a: { call } as AgentLike, repo };
		const gaveUp = new AbortController();
		const running = [0, 1].map((i) => partsOfBackup(list, ids[i], deps));
		const leaving = partsOfBackup(list, ids[2], { ...deps, signal: gaveUp.signal });
		const waiting = ids
			.slice(3, 3 + MANIFEST_READS_WAITING - 1)
			.map((f) => partsOfBackup(list, f, deps));
		gaveUp.abort();
		await expect(leaving).rejects.toThrow();
		const one = partsOfBackup(list, ids[3 + MANIFEST_READS_WAITING - 1], deps);
		await expect(partsOfBackup(list, ids[n - 1], deps)).rejects.toThrow('waiting');
		release();
		await Promise.all([...running, ...waiting, one]);
		// regression: the outcome the list names is written down with its parts
		expect(getSetStatus('r5', ids[0], db)).toBe('warning');
	});

	// regression: only the first three lists after the file snapshot were read, and a list that could
	// not be read was remembered as missing for as long as the panel ran
	it('finds the list named after the file snapshot among many, and asks again after a failure', async () => {
		forgetManifests();
		const files = 'dddddddd00000001';
		const lists = Array.from({ length: 6 }, (_, i) => ({
			...snap(`eeeeeeee0000000${i}`, `2026-12-03T0${i}:00:00Z`, ['manifest']),
			paths: [`/${manifestFile(i === 5 ? files : `ffffffff0000000${i}`)}`]
		}));
		const list = [
			snap(files, '2026-12-03T00:00:00Z', ['files']),
			snap('bbbbbbbb00000009', '2026-12-03T00:30:00Z', ['db', 'db:y']),
			...lists
		];
		const deps = {
			db,
			restic: { call } as AgentLike,
			a: { call } as AgentLike,
			repo: { id: 'r9', spec: { kind: 'local' as const, path: '/r', password: '' } }
		};
		const dumped: string[] = [];
		world.seen = (op, params) => {
			if (op === 'restic.dump') dumped.push((params as { snapshot: string }).snapshot);
		};
		world.dumps = {};
		// regression: a named list that could not be read was replaced by a guess from the times
		await expect(partsOfBackup(list, files, deps)).rejects.toThrow(m.restore_error_parts_lost());
		world.dumps = { eeeeeeee00000005: manifestText(files, ['bbbbbbbb00000009']) };
		expect([...((await partsOfBackup(list, files, deps)) ?? [])]).toEqual(['bbbbbbbb00000009']);
		// straight to its own list, twice: the failed read was not remembered
		expect(dumped).toEqual(['eeeeeeee00000005', 'eeeeeeee00000005']);
		world.seen = null;
	});

	it('finds the file snapshot a Docker snapshot is put back through', () => {
		const whole = (all: ResticSnapshot[], s: ResticSnapshot) =>
			wholeBackupOf(all, s, filesCandidate(all, s, null), null);
		const of = (id: string) =>
			whole(
				snapshots,
				snapshots.find((s) => s.id === id)!
			)?.id ?? null;
		expect(of('stack1')).toBe('files1');
		expect(of('stack2')).toBe('files2');
		// a newer copy of the same data in the same backup is the one a restore would take
		const first = snapshots.find((s) => s.id === 'stack2')!;
		const later = {
			...first,
			id: 'again',
			time: new Date(Date.parse(first.time) + 1000).toISOString()
		};
		expect(whole([later, ...snapshots], first)).toBeNull();
		expect(whole([later, ...snapshots], later)?.id).toBe('files2');
		// without a file snapshot of this server there is nothing to open
		expect(whole([first], first)).toBeNull();
		// regression: the list offered a copy through a backup whose own list does not hold it; the
		// restore would have put back another one
		expect(
			wholeBackupOf(snapshots, first, filesCandidate(snapshots, first, null), new Set(['x']))
		).toBeNull();
	});
	it('refuses a backup of a newer panel', () => {
		saved.$client
			.prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)')
			.run('future', 9_999_999_999_999);
		expect(() => upgradeCopy(saved)).toThrow();
	});
});
