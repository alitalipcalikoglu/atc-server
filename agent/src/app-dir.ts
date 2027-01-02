// The folder of a hosted app, kept so that the app cannot make root write somewhere else. pm2 runs as
// root and opens the log files of every app; whoever can replace `logs` or a file in it chooses what
// root writes to. So the app's folder belongs to root and is sticky: the app's account creates and
// changes its own files there, but cannot rename or replace what is not its own, and `logs` is not.
// Nobody else gets in, so apps cannot read each other either.
import { within } from './disk-alive.ts';
import { constants } from 'node:fs';
import {
	lchown,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
	stat,
	unlink
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { APPS_DIR } from '../../src/lib/shared/paths.ts';
import { log } from './log.ts';

export type Ids = { uid: number; gid: number };
/** Who owns the protected parts: root, or in a test the account it runs as. */
const OWNER = process.getuid?.() ?? 0;

const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = constants;

/**
 * Gives the directory at `path` an owner and a mode through an open handle, never through a link.
 * False when there is something else there, or when it was swapped meanwhile.
 */
async function holdDir(path: string, owner: number, gid: number, mode: number): Promise<boolean> {
	const fd = await open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW).catch(() => null);
	if (!fd) return false;
	try {
		await fd.chown(owner, gid);
		await fd.chmod(mode);
		const held = await fd.stat();
		const now = await lstat(path).catch(() => null);
		return now !== null && now.ino === held.ino && now.dev === held.dev;
	} finally {
		await fd.close();
	}
}

/** Removes what a log file may not be: a link, a second name of another file, a device. */
async function cleanLogs(dir: string): Promise<number> {
	let removed = 0;
	for (const name of await readdir(dir)) {
		const path = join(dir, name);
		const s = await lstat(path).catch(() => null);
		if (!s || s.isDirectory() || (s.isFile() && s.nlink === 1)) continue;
		await unlink(path);
		removed++;
	}
	return removed;
}

/**
 * The app folders that could not be brought to the layout above, by name. The panel is told with
 * every `agent.ping` and raises an alert. Audit 2026-12-23: only a line in the agent's log said so
 * while the app went on running with a log folder of its own.
 */
const unsecured = new Set<string>();
export async function unsecuredApps(root = APPS_DIR): Promise<string[]> {
	// an app that was removed since has nothing left to protect
	for (const name of unsecured)
		if (!(await lstat(join(root, name)).catch(() => null))) unsecured.delete(name);
	return [...unsecured].sort();
}

/**
 * Brings an app folder to the layout above; safe to repeat and while the app runs. A link that root
 * made (logs kept on another disk) stays: the app's account cannot have made it.
 */
export async function secureAppDir(dir: string, ids: Ids, owner = OWNER): Promise<void> {
	try {
		await secure(dir, ids, owner);
		unsecured.delete(basename(dir));
	} catch (e) {
		unsecured.add(basename(dir));
		throw e;
	}
}

async function secure(dir: string, { uid, gid }: Ids, owner: number): Promise<void> {
	if (!(await holdDir(dir, owner, gid, 0o1770))) throw new Error(`${dir}: not a directory`);
	const logs = join(dir, 'logs');
	for (let tries = 0; ; tries++) {
		const s = await lstat(logs).catch(() => null);
		if (s?.isSymbolicLink() && s.uid === owner && owner !== uid) {
			const target = await realpath(logs);
			if (!(await holdDir(target, owner, gid, 0o750))) throw new Error(`${logs}: not a directory`);
			await cleanLogs(target);
			break;
		}
		if (s && !s.isDirectory()) {
			await unlink(logs);
			log.warn({ dir }, 'app folder: a link in place of the log folder was removed');
		}
		if (!s?.isDirectory()) await mkdir(logs, { mode: 0o750 });
		if (await holdDir(logs, owner, gid, 0o750)) {
			const removed = await cleanLogs(logs);
			if (removed) log.warn({ dir, removed }, 'app folder: links among the log files removed');
			break;
		}
		if (tries >= 5) throw new Error(`${logs}: could not be secured`);
	}
	for (const sub of ['releases', 'shared']) {
		const path = join(dir, sub);
		const made = await mkdir(path, { mode: 0o750 }).then(
			() => true,
			() => false
		);
		if (made) await lchown(path, uid, gid);
	}
	// its temporary files (app-tmp.ts); what the app itself put there under that name stays
	const tmp = join(dir, 'tmp');
	await mkdir(tmp, { mode: 0o700 }).catch(() => undefined);
	await holdDir(tmp, uid, gid, 0o700);
	// a deploy replaces this link as the app's account: in a sticky folder it must be its own
	const current = await lstat(join(dir, 'current')).catch(() => null);
	if (current?.isSymbolicLink() && current.uid !== uid)
		await lchown(join(dir, 'current'), uid, gid);
}

/** The folder of an app, from a path right inside it (`/srv/apps/<id>/logs`); null for others. */
export const appDirOf = (inside: string): string | null =>
	dirname(dirname(inside)) === APPS_DIR && basename(inside) ? dirname(inside) : null;

/** Whether root may write log files there: the folder is one the app cannot change. */
export async function logsHeld(dir: string): Promise<boolean> {
	const s = await stat(join(dir, 'logs')).catch(() => null);
	return s !== null && s.uid === OWNER && (s.mode & 0o022) === 0;
}

/** How long bringing one app folder to its layout may take. */
const APP_DIR_MS = 10_000;
/**
 * Agent start: the folders of apps made by older versions. Their account is the one that owns the
 * folder, or whose own group does.
 */
export async function secureAllApps(root = APPS_DIR, passwd = '/etc/passwd'): Promise<number> {
	const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
	const accounts = (await readFile(passwd, 'utf8'))
		.split('\n')
		.map((l) => l.split(':'))
		.filter((f) => f.length >= 7)
		.map((f) => ({ uid: Number(f[2]), gid: Number(f[3]), home: f[5] }));
	let done = 0;
	for (const d of dirs) {
		if (!d.isDirectory()) continue;
		const dir = join(root, d.name);
		const account = accounts.find((a) => a.home === dir && a.uid !== 0);
		// not a folder of an app the panel made: somebody else's, left alone
		if (!account) continue;
		try {
			// one app whose log folder lies on a disk that does not answer does not keep the rest
			await within(
				APP_DIR_MS,
				secureAppDir(dir, account),
				() =>
					new Error(`${dir}: not secured in ${APP_DIR_MS / 1000} s (a disk that does not answer?)`)
			);
			done++;
		} catch (err) {
			log.error({ err, dir }, 'app folder could not be secured');
		}
	}
	return done;
}
