import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { depotFolder } from '../../../src/lib/shared/depot-stack.ts';
import { volumeFolder } from './docker-images.ts';

/** The tests need not run as root: who runs them stands for it. */
const make = (folder: string) =>
	volumeFolder(folder, undefined, process.getuid!(), () => Promise.resolve(['/', disk]));
let disk: string;
beforeEach(() => (disk = realpathSync(tempDir('atc-volume-'))));

describe('the folder of a volume', () => {
	it('is made on the disk, and is the same one the next time', async () => {
		const folder = depotFolder(disk, 'ofis');
		expect(await make(folder)).toBe(disk);
		expect(existsSync(folder)).toBe(true);
		expect(await make(folder)).toBe(disk);
	});

	it('is not made where the disk is missing, nor behind a link', async () => {
		await expect(make(depotFolder(join(disk, 'gone'), 'ofis'))).rejects.toMatchObject({
			code: 'not_found'
		});
		expect(existsSync(join(disk, 'gone'))).toBe(false);
		mkdirSync(join(disk, 'other'));
		symlinkSync(join(disk, 'other'), join(disk, 'link'));
		await expect(make(depotFolder(join(disk, 'link'), 'ofis'))).rejects.toMatchObject({
			code: 'forbidden'
		});
		expect(existsSync(join(disk, 'other', 'atc-depot'))).toBe(false);
	});

	// regression: Docker opens the path as root at every start; a user who may write into a folder on
	// the way could have put a link to /etc in the place of the one that was looked at
	it('is not made where another user could swap a folder on the way', async () => {
		mkdirSync(join(disk, 'shared', 'sub'), { recursive: true });
		chmodSync(join(disk, 'shared'), 0o777);
		await expect(make(depotFolder(join(disk, 'shared', 'sub'), 'ofis'))).rejects.toMatchObject({
			code: 'forbidden'
		});
		const theirs = join(disk, 'atc-depot');
		mkdirSync(theirs);
		chmodSync(theirs, 0o777);
		await expect(make(depotFolder(disk, 'ofis'))).rejects.toMatchObject({ code: 'forbidden' });
		expect(existsSync(join(theirs, 'ofis'))).toBe(false);
	});

	// regression: a disk that was not mounted after a boot leaves the empty folder it is mounted at
	it('is not made while the disk it was chosen on is not mounted', async () => {
		const without = volumeFolder(depotFolder(disk, 'ofis'), disk, process.getuid!(), () =>
			Promise.resolve(['/'])
		);
		await expect(without).rejects.toMatchObject({ code: 'conflict' });
		expect(existsSync(join(disk, 'atc-depot'))).toBe(false);
	});
});
