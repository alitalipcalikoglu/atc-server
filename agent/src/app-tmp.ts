// A temporary folder of its own for every app. /tmp is open to all: what one app left there
// (an upload, a report, a key) the others could read. Nothing tells a program to keep it closed, so
// each app gets TMPDIR in its own folder, which only its account enters. What is not used for ten
// days goes, as in /tmp.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { APPS_DIR } from '../../src/lib/shared/paths.ts';

export const TMP_CONF = '/etc/tmpfiles.d/atc-apps.conf';
export const tmpConf = (root = APPS_DIR): string =>
	`# Written by ATC Server at every start; changes are overwritten.\ne ${root}/*/tmp - - - 10d\n`;

/** The temporary folder of the app that lives at or above `path`; null outside the apps. */
export function appTmp(path: string, root = APPS_DIR): string | null {
	const id = path.startsWith(`${root}/`) ? path.slice(root.length + 1).split('/')[0] : '';
	return id && id !== '..' && id !== '.' ? join(root, id, 'tmp') : null;
}

/** TMPDIR for a program of the account `uid`, when its app has the folder (app-dir.ts makes it). */
export async function tmpEnv(
	path: string,
	uid: number,
	root = APPS_DIR
): Promise<Record<string, string>> {
	const dir = appTmp(path, root);
	const s = dir && (await lstat(dir).catch(() => null));
	return dir && s && s.isDirectory() && s.uid === uid ? { TMPDIR: dir } : {};
}
