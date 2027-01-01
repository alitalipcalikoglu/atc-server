// A large file that takes minutes to write: a dump of a database, taken or read out of a backup.
import { open, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Where such a file is written until it is whole. Under its own name it would be there from the
 * first byte, and one cut short by a crash looks like one that was finished.
 */
export const partOf = (file: string): string => `${file}.part`;

/** Forces what a file holds to the disk. */
async function flush(file: string): Promise<void> {
	const f = await open(file, 'r');
	await f.sync().finally(() => f.close());
}

/**
 * Gives a whole file its name so that both are there after a power cut: what it holds is on the disk
 * before the name, and the name when this returns. A program that was downloaded and only renamed
 * could be found under its name afterwards, empty.
 */
export async function putInPlace(part: string, file: string): Promise<void> {
	await flush(part);
	await rename(part, file);
	const dir = await open(dirname(file), 'r');
	await dir.sync().finally(() => dir.close());
}
