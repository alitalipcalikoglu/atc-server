// For tests that put the files of the system somewhere else by standing in for `node:fs/promises`:
// the same three calls, written through that stand-in (`vi.mock('…/system-file.ts', () =>
// import('…/system-file.fake.ts'))`). What the real ones add, the order on the disk, has its own
// test (system-file.test.ts).
import { chmod, chown, readFile, writeFile } from 'node:fs/promises';

export async function writeDurable(
	path: string,
	text: string | Buffer,
	{ mode = 0o644, uid, gid }: { mode?: number; uid?: number; gid?: number } = {}
): Promise<void> {
	await writeFile(path, text, { mode });
	await chmod(path, mode);
	if (uid !== undefined && gid !== undefined) await chown(path, uid, gid).catch(() => undefined);
}

export const replaceSystemFile = (path: string, text: string): Promise<void> =>
	writeFile(path, text);

export async function rewriteSystemFile(
	path: string,
	change: (old: string) => string,
	read: (path: string) => Promise<string> = (p) => readFile(p, 'utf8')
): Promise<void> {
	await writeFile(path, change(await read(path)));
}
