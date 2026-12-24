// A file of the system the server does not start without (`/etc/fstab`). Written in place, a full
// disk, an error of the disk or a power cut in the middle leaves it empty or half; the server then
// comes up in emergency mode, with nobody at its console (audit 2026-12-23). So: the whole new text
// beside the file, forced to the disk, then put in its place in one step.
import { randomBytes } from 'node:crypto';
import { open, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Writes `path` whole or not at all, and so that it is still whole after a power cut: the new text
 * beside the file, forced to the disk, put in its place in one step, and the folder forced to the
 * disk too. A rename alone survives a crash of the program, not of the machine: on XFS, or on ext4
 * mounted with `noauto_da_alloc`, the new name can be on the disk before the content is, and the
 * file is then empty (audit 2026-12-23: settings, keys and certificates were written that way).
 */
export async function writeDurable(
	path: string,
	text: string | Buffer,
	{ mode = 0o644, uid, gid }: { mode?: number; uid?: number; gid?: number } = {}
): Promise<void> {
	const fresh = `${path}.atc-${randomBytes(6).toString('hex')}`;
	const out = await open(fresh, 'wx', mode);
	try {
		await out.writeFile(text);
		// the mode asked for, whatever the umask of the agent made of it
		await out.chmod(mode);
		if (uid !== undefined && gid !== undefined) await out.chown(uid, gid);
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

/** Replaces `path` with `text` whole or not at all; the mode and owner of the file are kept. */
export async function replaceSystemFile(path: string, text: string): Promise<void> {
	const old = await stat(path).catch(() => null);
	await writeDurable(
		path,
		text,
		old ? { mode: old.mode & 0o7777, uid: old.uid, gid: old.gid } : {}
	);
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
