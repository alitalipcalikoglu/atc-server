import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import './fs.ts';
import { getOp } from './registry.ts';

const ctx = { id: 't', emit: () => {}, signal: new AbortController().signal };
const call = (name: 'fs.read' | 'fs.write', params: Record<string, unknown>) => {
	const op = getOp(name)!;
	return op.handler(op.params.parse(params) as never, ctx) as Promise<{ version?: string }>;
};

const dir = mkdtempSync(join(tmpdir(), 'atc-write-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// regression: two tabs saving the same file; the last one won unseen
describe('fs.write with the version that was read', () => {
	it('refuses a save over a file changed since it was read, even in the same millisecond', async () => {
		const path = join(dir, 'notes.txt');
		writeFileSync(path, 'first');
		const { version } = await call('fs.read', { path });
		// changed in place: same inode, and on a coarse clock the same time
		writeFileSync(path, 'other text');
		await expect(
			call('fs.write', { path, content: 'mine', expectedVersion: version })
		).rejects.toMatchObject({ code: 'conflict' });
		expect(readFileSync(path, 'utf8')).toBe('other text');
	});

	it('lets one of two saves of the same version through, and refuses the other', async () => {
		const path = join(dir, 'race.txt');
		writeFileSync(path, 'start');
		const { version } = await call('fs.read', { path });
		const saves = await Promise.allSettled(
			['tab one', 'tab two'].map((content) =>
				call('fs.write', { path, content, expectedVersion: version })
			)
		);
		expect(saves.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
		const won = saves.findIndex((s) => s.status === 'fulfilled');
		expect(readFileSync(path, 'utf8')).toBe(won === 0 ? 'tab one' : 'tab two');
		// the version a save returns is the one the next save compares with
		const next = (saves[won] as PromiseFulfilledResult<{ version?: string }>).value.version;
		await call('fs.write', { path, content: 'again', expectedVersion: next });
		expect(readFileSync(path, 'utf8')).toBe('again');
	});

	// regression: a file deleted since it was read was made again with the old text
	it('refuses a save over a file deleted since it was read', async () => {
		const path = join(dir, 'gone.txt');
		writeFileSync(path, 'start');
		const { version } = await call('fs.read', { path });
		unlinkSync(path);
		await expect(
			call('fs.write', { path, content: 'mine', expectedVersion: version })
		).rejects.toMatchObject({ code: 'conflict' });
		expect(existsSync(path)).toBe(false);
		// a new file, saved without a version, is still made
		await call('fs.write', { path, content: 'new' });
		expect(readFileSync(path, 'utf8')).toBe('new');
	});
});

// regression: the editor read a file in Windows-1254 as UTF-8, and a save lost its letters for good
describe('fs.read of text in another encoding', () => {
	const lossy = async (name: string, bytes: Buffer, maxBytes?: number) => {
		const path = join(dir, name);
		writeFileSync(path, bytes);
		const r = (await call('fs.read', { path, ...(maxBytes ? { maxBytes } : {}) })) as {
			lossy?: boolean;
			binary?: boolean;
		};
		return [r.binary, r.lossy];
	};
	it('says that the letters would be lost', async () => {
		expect(await lossy('old.php', Buffer.from('6261fe6cfd6b0a', 'hex'))).toEqual([false, true]);
		expect(await lossy('new.php', Buffer.from('başlık\n'))).toEqual([false, false]);
		expect(await lossy('empty.txt', Buffer.alloc(0))).toEqual([false, false]);
		expect(await lossy('image.bin', Buffer.from([0xff, 0, 0xfe]))).toEqual([true, false]);
	});
	it('takes a letter cut in two by the limit for no other encoding', async () => {
		expect(await lossy('cut.txt', Buffer.from('aş'), 2)).toEqual([false, false]);
	});
});
