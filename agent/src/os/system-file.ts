// A file of the system the server does not start without (`/etc/fstab`). Written in place, a full
// disk, an error of the disk or a power cut in the middle leaves it empty or half; the server then
// comes up in emergency mode, with nobody at its console (audit 2026-12-23). So: the whole new text
// beside the file, forced to the disk, then put in its place in one step.
import { randomBytes } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Replaces `path` with `text` whole or not at all; the mode and owner of the file are kept. */
export async function replaceSystemFile(path: string, text: string): Promise<void> {
	const old = await open(path, 'r').then(
		async (f) => {
			try {
				return await f.stat();
			} finally {
				await f.close();
			}
		},
		() => null
	);
	const fresh = `${path}.atc-${randomBytes(6).toString('hex')}`;
	const out = await open(fresh, 'wx', old ? old.mode & 0o7777 : 0o644);
	try {
		await out.writeFile(text);
		if (old) await out.chown(old.uid, old.gid);
		await out.sync();
		await out.close();
		await rename(fresh, path);
	} catch (e) {
		await out.close().catch(() => undefined);
		await rm(fresh, { force: true });
		throw e;
	}
	// the new name of the file is on the disk too
	const dir = await open(dirname(path), 'r');
	await dir.sync().finally(() => dir.close());
}

/**
 * Rewrites `path` from what it holds now. A file that cannot be read is not taken for an empty one:
 * every line of it would be lost with the write.
 */
export async function rewriteSystemFile(
	path: string,
	change: (old: string) => string,
	read: (path: string) => Promise<string>
): Promise<void> {
	const before = await read(path);
	await replaceSystemFile(path, change(before));
}
