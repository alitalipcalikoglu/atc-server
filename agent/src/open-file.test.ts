// regression: the file that was looked at and the one that was read could be two, and a pipe nobody
// writes to held the call for good
import { execFileSync } from 'node:child_process';
import { mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openFile } from './open-file.ts';

let dir = '';
beforeAll(async () => void (dir = await mkdtemp(join(tmpdir(), 'open-file-'))));
afterAll(() => rm(dir, { recursive: true, force: true }));

it('reads the file it looked at, also when another one takes its name', async () => {
	await writeFile(join(dir, 'a'), 'first');
	await writeFile(join(dir, 'b'), 'second');
	const fh = await openFile(join(dir, 'a'));
	await rename(join(dir, 'b'), join(dir, 'a'));
	expect(await fh.readFile('utf8')).toBe('first');
	await fh.close();
});

it('takes no folder and no pipe, and waits for neither', async () => {
	execFileSync('mkfifo', [join(dir, 'pipe')]);
	await symlink('/dev/zero', join(dir, 'zero'));
	for (const name of ['pipe', 'zero', '.'])
		await expect(openFile(join(dir, name))).rejects.toMatchObject({ code: 'bad_request' });
	await expect(openFile(join(dir, 'none'))).rejects.toMatchObject({ code: 'not_found' });
});
