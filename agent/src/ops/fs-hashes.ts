// Many small files compared in one question: a page asked for the content of each by itself.
import { createHash } from 'node:crypto';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { openFile } from '../open-file.ts';
import { defineOp } from './registry.ts';

defineOp('fs.hashes', async ({ paths, maxBytes }) => ({
	hashes: await mapLimit(paths, 16, async (path) => {
		const fh = await openFile(path).catch(() => null);
		if (!fh) return null;
		try {
			const { size } = await fh.stat();
			if (size > maxBytes) return null;
			return createHash('sha256')
				.update(await fh.readFile())
				.digest('hex');
		} catch {
			return null;
		} finally {
			await fh.close();
		}
	})
}));
