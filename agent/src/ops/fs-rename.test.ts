import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync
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

// regression: a rename took a disk mounted below the folder along to the new name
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

// regression: the refusals compared the path as written. Through a link a delete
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

// regression: a folder that is not empty was refused after the files before it were gone, and a
// failure on the way said nothing of what had been deleted
it('refuses before the first one goes, and says what went when some could not', async () => {
	const at = (name: string) => join(dir, name);
	mkdirSync(at('full/sub'), { recursive: true });
	mkdirSync(at('empty'));
	writeFileSync(at('a'), '');
	await expect(
		callOp('fs.delete', { paths: [at('a'), at('full')], recursive: false })
	).rejects.toMatchObject({
		code: 'conflict',
		message: expect.stringContaining('not empty') as string
	});
	expect(existsSync(at('a'))).toBe(true);

	await expect(
		callOp('fs.delete', { paths: [at('a'), at('gone'), at('empty')], recursive: false })
	).rejects.toMatchObject({
		code: 'not_found',
		detail: {
			partly: {
				deleted: [at('a'), at('empty')],
				left: [{ path: at('gone'), why: expect.stringContaining('not found') as string }],
				counts: { deleted: 2, left: 1 }
			}
		}
	});
	expect(existsSync(at('a')) || existsSync(at('empty'))).toBe(false);
	// one alone fails as it did
	const alone = await callOp('fs.delete', { paths: [at('gone')], recursive: true }).catch(
		(e: { detail?: unknown }) => e
	);
	expect(alone).toMatchObject({ code: 'not_found' });
	expect((alone as { detail?: unknown }).detail).toBeUndefined();
});
