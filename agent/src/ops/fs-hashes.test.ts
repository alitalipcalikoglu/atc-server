// regression: the store page read every compose file by itself, one question for each app
import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import './fs-hashes.ts';
import { callOp } from './op-call.ts';

it('answers for many files at once, and null for what it does not read', async () => {
	const dir = tempDir('hashes-');
	await writeFile(join(dir, 'a'), 'services: {}\n');
	await writeFile(join(dir, 'big'), 'x'.repeat(100));
	const paths = ['a', 'none', 'big', '.'].map((x) => join(dir, x));
	const { hashes } = await callOp('fs.hashes', { paths, maxBytes: 50 });
	const own = createHash('sha256').update('services: {}\n').digest('hex');
	expect(hashes).toEqual([own, null, null, null]);
});
