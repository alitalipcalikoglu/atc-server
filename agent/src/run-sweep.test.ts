import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sweepRunFolders } from './run-sweep.ts';

let dir = '';
const START = Date.parse('2026-12-24T10:00:00Z');
/** A folder as an agent makes it, with a file in it; `old`: made before this agent started. */
function left(name: string, old: boolean, file = 'password'): string {
	const path = join(dir, name);
	mkdirSync(path, { recursive: true, mode: 0o700 });
	writeFileSync(join(path, file), 'secret', { mode: 0o600 });
	const at = new Date(START + (old ? -60_000 : 60_000));
	utimesSync(path, at, at);
	return path;
}
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'atc-run-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// audit 2026-12-23: an agent ended in the middle of a backup left the repository's password in a
// folder that nothing removed until the server restarted
describe('what an ended agent left in its run folder', () => {
	it('is removed: the folders of backups and of disk trials, with their secrets', async () => {
		const gone = [
			left('restic-0123456789ab', true),
			left('disk-0123456789ab', true, 'rclone.conf'),
			left('disk-old-0123456789ab', true, 'key')
		];
		const removed = await sweepRunFolders({
			dir,
			before: START,
			mounted: () => Promise.resolve([])
		});
		expect(removed.sort()).toEqual([
			'disk-0123456789ab',
			'disk-old-0123456789ab',
			'restic-0123456789ab'
		]);
		for (const path of gone) expect(existsSync(path)).toBe(false);
	});

	it('leaves alone what this agent made, and everything that is not such a folder', async () => {
		const kept = [
			// work that began after this agent started
			left('restic-aaaaaaaaaaaa', false),
			left('disk-bbbbbbbbbbbb', false),
			// other things that live there
			left('env', true, '1001'),
			left('restic-cache', true),
			left('disk-old-short', true),
			left('restic-0123456789abcdef', true)
		];
		writeFileSync(join(dir, 'restic-init-0123456789abcdef.lock'), '');
		writeFileSync(join(dir, 'restic-cccccccccccc'), 'a file of that name');
		writeFileSync(join(dir, 'worker-mark'), 'x');
		expect(
			await sweepRunFolders({ dir, before: START, mounted: () => Promise.resolve([]) })
		).toEqual([]);
		for (const path of kept) expect(existsSync(join(path))).toBe(true);
		expect(existsSync(join(dir, 'restic-init-0123456789abcdef.lock'))).toBe(true);
		expect(existsSync(join(dir, 'restic-cccccccccccc'))).toBe(true);
	});

	// the trial of a disk mounts it inside its folder: removing the folder would empty the disk
	it('takes a disk off that is still mounted in a folder, and never removes through one', async () => {
		const comesOff = left('disk-111111111111', true);
		const stays = left('disk-222222222222', true);
		mkdirSync(join(stays, 'mnt'));
		writeFileSync(join(stays, 'mnt', 'a file on the remote disk'), 'x');
		// making `mnt` touched the folder: it is an old one again (the test passed only while the
		// clock was before START)
		utimesSync(stays, new Date(START - 60_000), new Date(START - 60_000));
		const mounts = new Set([join(comesOff, 'mnt'), join(stays, 'mnt'), '/mnt/disk-111111111111']);
		const unmount = vi.fn((path: string) => {
			// one of them does not come off (the server at its other end is gone)
			if (path.startsWith(comesOff)) mounts.delete(path);
			return Promise.resolve();
		});
		const removed = await sweepRunFolders({
			dir,
			before: START,
			mounted: () => Promise.resolve([...mounts]),
			unmount
		});
		expect(removed).toEqual(['disk-111111111111']);
		expect(unmount.mock.calls.map((c) => c[0]).sort()).toEqual([
			join(comesOff, 'mnt'),
			join(stays, 'mnt')
		]);
		expect(existsSync(join(stays, 'mnt', 'a file on the remote disk'))).toBe(true);
		expect(existsSync(join(stays, 'password'))).toBe(true);
	});

	it('goes on after a folder it cannot look at, and with no run folder at all', async () => {
		left('restic-333333333333', true);
		const removed = await sweepRunFolders({
			dir,
			before: START,
			mounted: () => Promise.reject(new Error('no /proc'))
		});
		expect(removed).toEqual([]);
		expect(await sweepRunFolders({ dir: join(dir, 'none'), before: START })).toEqual([]);
	});
});
