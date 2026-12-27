import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { callOp } from './op-call.ts';
import './fs.ts';

const dir = mkdtempSync(join(tmpdir(), 'fs-sync-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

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
