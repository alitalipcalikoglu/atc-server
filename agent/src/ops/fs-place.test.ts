import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import './fs.ts';
import './fs-upload.ts';
import { placeNew } from './fs-write.ts';
import { callOp } from './op-call.ts';

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'atc-place-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const noLinks = () => Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' }));

// audit 2026-12-23: whether the name is free was asked when an upload began and the file was
// renamed over it when it ended, minutes or hours later; a file that got the name in between was
// replaced though nobody had agreed to overwrite anything
describe('a file put under a name nobody agreed to overwrite', () => {
	it('gets the name when it is free and leaves no second name behind', async () => {
		writeFileSync(join(dir, 'new'), 'new');
		await placeNew(join(dir, 'new'), join(dir, 'a.txt'));
		expect(readdirSync(dir)).toEqual(['a.txt']);
		expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('new');
	});

	it('is refused when the name was taken meanwhile, and what took it stays', async () => {
		writeFileSync(join(dir, 'new'), 'new');
		writeFileSync(join(dir, 'a.txt'), 'theirs');
		await expect(placeNew(join(dir, 'new'), join(dir, 'a.txt'))).rejects.toMatchObject({
			code: 'conflict'
		});
		expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('theirs');
		// the same on a disk without second names, and for a folder
		await expect(
			placeNew(join(dir, 'new'), join(dir, 'a.txt'), undefined, { link: noLinks })
		).rejects.toMatchObject({ code: 'conflict' });
		expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('theirs');
		await placeNew(join(dir, 'new'), join(dir, 'b.txt'), undefined, { link: noLinks });
		expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('new');
		mkdirSync(join(dir, 'folder'));
		await placeNew(join(dir, 'folder'), join(dir, 'moved'));
		expect(existsSync(join(dir, 'moved'))).toBe(true);
	});

	it('ends an upload with the question, not over the file that came in between', async () => {
		const path = join(dir, 'big.bin');
		const { uploadId } = await callOp('fs.uploadBegin', { path, size: 3 });
		await callOp('fs.uploadChunk', { uploadId, data: Buffer.from('abc').toString('base64') });
		// another upload, or an app, makes the file while this one is on its way
		writeFileSync(path, 'theirs');
		await expect(callOp('fs.uploadEnd', { uploadId })).rejects.toMatchObject({ code: 'conflict' });
		expect(readFileSync(path, 'utf8')).toBe('theirs');
		expect(readdirSync(dir)).toEqual(['big.bin']);
		// agreed to: replaced
		const again = await callOp('fs.uploadBegin', { path, size: 3, overwrite: true });
		await callOp('fs.uploadChunk', {
			uploadId: again.uploadId,
			data: Buffer.from('abc').toString('base64')
		});
		await callOp('fs.uploadEnd', { uploadId: again.uploadId });
		expect(readFileSync(path, 'utf8')).toBe('abc');
	});

	it('renames and writes a new file the same way', async () => {
		writeFileSync(join(dir, 'a'), 'a');
		writeFileSync(join(dir, 'b'), 'b');
		await expect(
			callOp('fs.rename', { from: join(dir, 'a'), to: join(dir, 'b'), overwrite: false })
		).rejects.toMatchObject({ code: 'conflict' });
		expect(readFileSync(join(dir, 'b'), 'utf8')).toBe('b');
		await callOp('fs.rename', { from: join(dir, 'a'), to: join(dir, 'c'), overwrite: false });
		expect(readFileSync(join(dir, 'c'), 'utf8')).toBe('a');
		await expect(
			callOp('fs.write', { path: join(dir, 'c'), content: 'x', encoding: 'utf8', createOnly: true })
		).rejects.toMatchObject({ code: 'conflict' });
		await callOp('fs.write', {
			path: join(dir, 'd'),
			content: 'x',
			encoding: 'utf8',
			createOnly: true
		});
		expect(readFileSync(join(dir, 'd'), 'utf8')).toBe('x');
		expect(readdirSync(dir).sort()).toEqual(['b', 'c', 'd']);
	});
});
