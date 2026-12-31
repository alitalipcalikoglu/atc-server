// Files that are there, whole, after a power cut: written beside their place, forced to the disk,
// renamed over it, and the folder that names them forced to the disk too.
import {
	closeSync,
	fchmodSync,
	fchownSync,
	fsyncSync,
	openSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { dirname } from 'node:path';

/** Tests watch what was made durable through this; nothing else uses it.
 * @type {((path: string) => void) | null} */
let syncWatch = null;
/** @param {((path: string) => void) | null} fn */
export const watchSyncs = (fn) => {
	syncWatch = fn;
};

/** fsync of a file or a directory: a rename or a new entry only lasts once its directory is synced.
 * @param {string} path */
export const flush = (path, flags = 'r') => {
	const fd = openSync(path, flags);
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	syncWatch?.(path);
};

/** @param {string} from @param {string} to */
export function renameDurable(from, to) {
	renameSync(from, to);
	flush(dirname(to));
}

/** Removes a file so that it stays removed.
 * @param {string} path */
export function removeDurable(path) {
	rmSync(path, { force: true });
	flush(dirname(path));
}

/** Writes a small file: at every moment it is the old one or the new one, whole.
 * @param {string} path @param {string} content
 * @param {{ mode?: number, uid?: number, gid?: number }} [o] */
export function writeDurable(path, content, { mode = 0o600, uid, gid } = {}) {
	const tmp = `${path}.tmp`;
	rmSync(tmp, { force: true });
	const fd = openSync(tmp, 'wx', 0o600);
	try {
		writeFileSync(fd, content);
		if (uid !== undefined && gid !== undefined) fchownSync(fd, uid, gid);
		// (after the owner: a change of it may take bits away)
		fchmodSync(fd, mode);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	syncWatch?.(path);
	renameDurable(tmp, path);
}
