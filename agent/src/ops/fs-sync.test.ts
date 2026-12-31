import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { callOp } from './op-call.ts';
import './fs.ts';

const dir = tempDir('fs-sync-');

// regression: every error of a path counted as "not there", so with a disk that failed nothing was
// written out, and the restore was called finished
it('skips a path that is not there and fails on any other answer', async () => {
	writeFileSync(join(dir, 'file'), 'x');
	const paths = [join(dir, 'moved', 'away'), join(dir, 'file', 'below'), dir];
	expect(await callOp('fs.sync', { paths })).toEqual({ ok: true });
	symlinkSync('loop', join(dir, 'loop'));
	await expect(callOp('fs.sync', { paths: [dir, join(dir, 'loop')] })).rejects.toMatchObject({
		code: 'exec_failed'
	});
});
