import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parseEnviron, tailLines } from './pm2.ts';

test('the log of a start leaves out what was there before it', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'atc-pm2-'));
	const file = join(dir, 'err.log');
	const old = 'old error\n';
	await writeFile(file, `${old}new 1\nnew 2\nnew 3\n`);
	expect(await tailLines(file, 2)).toEqual(['new 2', 'new 3']);
	expect(await tailLines(file, 10, old.length)).toEqual(['new 1', 'new 2', 'new 3']);
	expect(await tailLines(file, 2, old.length)).toEqual(['new 2', 'new 3']);
	// nothing new, and a log that was rotated meanwhile
	expect(await tailLines(file, 10, old.length + 18)).toEqual([]);
	expect(await tailLines(file, 10, 999)).toEqual(['old error', 'new 1', 'new 2', 'new 3']);
	await rm(dir, { recursive: true });
});

test('a process environment block becomes KEY=value entries', () => {
	const block = Buffer.from('PATH=/usr/bin\0EMPTY=\0A=b=c\0garbage\0\0');
	expect(parseEnviron(block)).toEqual(['PATH=/usr/bin', 'EMPTY=', 'A=b=c']);
});
