// Renaming and moving on one disk: both folders are held, so what was judged is what is worked on.
import { rename, type FileHandle } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { fsError } from '../fs-error.ts';
import { assertItself, held, pinDir } from '../pinned.ts';
import { assertMayGo, entryIn, isProtected } from '../protected-paths.ts';
import { placeNew } from './fs-write.ts';
import { defineOp } from './registry.ts';

/** The folder an entry lies in, held: what is judged there is what is worked on. */
const pinAbove = (path: string): Promise<FileHandle> =>
	pinDir(dirname(path)).catch((e) => {
		throw fsError(e, path);
	});

defineOp('fs.rename', async ({ from, to, overwrite, real }) => {
	const out = await pinAbove(from);
	const into = await pinAbove(to).catch(async (e) => {
		await out.close();
		throw e;
	});
	try {
		if (real) {
			await assertItself(out, dirname(from));
			await assertItself(into, dirname(to));
		}
		if (isProtected(to) || isProtected(await entryIn(into, to)))
			throw new AgentError('forbidden', `${to}: protected path`);
		// a rename takes a disk mounted below the folder along: it would be somewhere nobody looks
		await assertMayGo(from, out);
		const [old, name] = [held(out, basename(from)), held(into, basename(to))];
		await (overwrite ? rename(old, name) : placeNew(old, name, to)).catch((e) => {
			throw e instanceof AgentError ? e : fsError(e, from);
		});
	} finally {
		await out.close();
		await into.close();
	}
	return { ok: true as const };
});
