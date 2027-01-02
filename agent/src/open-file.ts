// Opens a file to read it, in one step with the look at what it is.
import { constants } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { fsError } from './fs-error.ts';

/**
 * A file open to be read. What it is, is asked of the open file: asked of the path before, it could
 * be another one by the time it was opened. Not waiting: a pipe nobody writes to held the call.
 * `flags`: more of them, `O_NOFOLLOW` in a folder somebody else writes to.
 */
export async function openFile(path: string, flags = 0): Promise<FileHandle> {
	const fh = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | flags).catch((e) => {
		throw fsError(e, path);
	});
	if ((await fh.stat()).isFile()) return fh;
	await fh.close();
	throw new AgentError('bad_request', `${path}: not a regular file`);
}
