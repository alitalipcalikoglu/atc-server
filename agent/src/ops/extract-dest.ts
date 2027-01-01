// Where an archive is opened: a folder of the administrator's choice, or a new one beside what an app
// may write to.
import { mkdir, type FileHandle } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { fsError } from '../fs-error.ts';
import { giveMode, makeDirIn, pinDir, pinOwn } from '../pinned.ts';

/**
 * The destination, opened. With `below` it is a folder of somebody who may write beside it (an app's
 * releases), and a name that is there already is refused: root followed a link the app had put under
 * the name of its next release, and opened the archive in a folder of the system.
 */
export async function openDest({
	dest,
	below
}: {
	dest: string;
	below?: string;
}): Promise<FileHandle> {
	if (!below) {
		await mkdir(dest, { recursive: true });
		// the destination is looked up once, as it was written; below it nothing is followed
		return pinDir(dest).catch((e: unknown) => {
			throw fsError(e, dest);
		});
	}
	const above = await pinOwn(below, dirname(dest));
	try {
		const made = await makeDirIn(above, basename(dest));
		await giveMode(made, 0o755);
		return made;
	} catch (e) {
		throw fsError(e, dest);
	} finally {
		await above.close();
	}
}
