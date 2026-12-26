import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const points = vi.hoisted((): string[] => []);
vi.mock('../mounts.ts', async (original) => ({
	...(await original<Record<string, unknown>>()),
	mountPoints: () => Promise.resolve(['/', ...points])
}));
const { callOp } = await import('./op-call.ts');
await import('./fs.ts');
const { transfer } = await import('./transfer.ts');

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fs-rename-')));
afterEach(() => {
	points.length = 0;
	rmSync(dir, { recursive: true, force: true });
});

// audit 2026-12-26: a rename took a disk mounted below the folder along to the new name
it('moves no folder a disk is mounted in', async () => {
	mkdirSync(join(dir, 'app/files'), { recursive: true });
	points.push(join(dir, 'app/files'));
	const move = () =>
		callOp('fs.rename', { from: join(dir, 'app'), to: join(dir, 'old'), overwrite: false });
	await expect(move()).rejects.toMatchObject({ code: 'forbidden' });
	expect(existsSync(join(dir, 'app/files'))).toBe(true);
	points.length = 0;
	await move();
	expect(existsSync(join(dir, 'old/files'))).toBe(true);
});

// quality review 2026-12-26: the refusals compared the path as written. Through a link a delete
// found no disk in its way and emptied the one that was mounted there
it('sees the disk behind a link on the way, and still deletes a link as a link', async () => {
	mkdirSync(join(dir, 'mnt/remote/films'), { recursive: true });
	symlinkSync(join(dir, 'mnt'), join(dir, 'media'));
	points.push(join(dir, 'mnt/remote/films'));
	const through = join(dir, 'media/remote');
	const refused = { code: 'forbidden' };
	await expect(callOp('fs.delete', { paths: [through], recursive: true })).rejects.toMatchObject(
		refused
	);
	await expect(
		callOp('fs.rename', { from: through, to: join(dir, 'x'), overwrite: false })
	).rejects.toMatchObject(refused);
	await expect(transfer(through, join(dir, 'x'), true)).rejects.toMatchObject(refused);
	expect(existsSync(join(dir, 'mnt/remote/films'))).toBe(true);

	await callOp('fs.delete', { paths: [join(dir, 'media')], recursive: true });
	expect(lstatSync(join(dir, 'media'), { throwIfNoEntry: false })).toBeUndefined();
	expect(existsSync(join(dir, 'mnt/remote/films'))).toBe(true);
});

it('sees a protected folder behind a link, and refuses before anything is deleted', async () => {
	mkdirSync(join(dir, 'first'), { recursive: true });
	symlinkSync('/', join(dir, 'top'));
	await expect(
		callOp('fs.delete', { paths: [join(dir, 'first'), join(dir, 'top/etc')], recursive: true })
	).rejects.toMatchObject({ code: 'forbidden' });
	expect(existsSync(join(dir, 'first'))).toBe(true);
});
