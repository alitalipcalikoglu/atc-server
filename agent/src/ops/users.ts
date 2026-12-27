// Unix users for hosted apps. System accounts with nologin, one per app.
import { setTimeout as sleep } from 'node:timers/promises';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { type FileHandle, lstat, readFile, rm } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { cleanup } from '../cancel.ts';
import { mountPoints } from '../mounts.ts';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { platform } from '../os/index.ts';
import { invalidateIds } from '../account-ids.ts';
import { log } from '../log.ts';
import { held, pinDir, removeIn } from '../pinned.ts';
import { entryAt, isProtected as isProtectedPath, realPathOf } from '../protected-paths.ts';
import { parsePasswd } from '../passwd.ts';
import { inAccountsTurn } from './accounts-turn.ts';
import { keepSomebodyIn } from './ssh.ts';
import { dropQuota } from './quota.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { GIT_USER, type OpParams } from '../../../src/lib/shared/agent/ops.ts';

const PROTECTED_USERS = new Set([
	'root',
	'atc-panel',
	GIT_USER,
	'caddy',
	'www-data',
	'nobody',
	'systemd-network',
	'systemd-resolve',
	'messagebus',
	'sshd'
]);
const isProtected = (name: string): boolean =>
	PROTECTED_USERS.has(name) || platform().reservedUsers.includes(name);

/**
 * Accounts that are gone and whose folder is still being removed, with where that folder is. Until
 * it is gone nobody gets the name, or a folder there: the removal would take the new one's files.
 */
const leaving = new Map<string, string | null>();
const within = (path: string, folder: string): boolean =>
	path === folder || path.startsWith(`${folder}/`);
async function notLeaving(name: string, home: string): Promise<void> {
	if (leaving.size === 0) return;
	const real = await realPathOf(home);
	for (const [who, folder] of leaving)
		if (who === name || (folder && (within(real, folder) || within(folder, real))))
			throw new AgentError(
				'conflict',
				`the folder of the deleted account ${who} is still being removed`,
				{ resource: folder ?? who }
			);
}

defineOp('users.list', async () => ({ users: parsePasswd(await readFile('/etc/passwd', 'utf8')) }));

/** Makes the account that fetches from Git servers, with a group of its own and no home. */
export const ensureGitUser = (): Promise<void> => inAccountsTurn(makeGitUser);
async function makeGitUser(): Promise<void> {
	const known = parsePasswd(await readFile('/etc/passwd', 'utf8')).some((u) => u.name === GIT_USER);
	if (known) return;
	await exec(
		'useradd',
		[
			'--system',
			'--user-group',
			'--no-create-home',
			'--home-dir',
			'/nonexistent',
			'--shell',
			'/usr/sbin/nologin',
			'--',
			GIT_USER
		],
		{ timeoutMs: 30_000 }
	);
	invalidateIds();
}

defineOp('users.create', (p) => inAccountsTurn(() => createUser(p)));
async function createUser({ name, home, shell, system }: OpParams<'users.create'>) {
	if (isProtected(name)) throw new AgentError('forbidden', `${name} is reserved`);
	await notLeaving(name, home);
	const existing = parsePasswd(await readFile('/etc/passwd', 'utf8')).find((u) => u.name === name);
	if (existing) throw new AgentError('conflict', `user ${name} already exists`);
	const homeMade = await lstat(home).then(
		() => false,
		(e: NodeJS.ErrnoException) => e.code === 'ENOENT'
	);
	await exec(
		'useradd',
		[
			...(system ? ['--system'] : []),
			'--user-group',
			'--create-home',
			'--home-dir',
			home,
			'--shell',
			shell,
			'--',
			name
		],
		{ timeoutMs: 30_000 }
	);
	invalidateIds();
	// the number may have been somebody's before, with a limit that stayed
	await dropQuota(name);
	const u = parsePasswd(await readFile('/etc/passwd', 'utf8')).find((x) => x.name === name);
	if (!u) throw new AgentError('internal', 'useradd succeeded but the user is missing');
	return { ok: true as const, uid: u.uid, gid: u.gid, homeMade };
}

defineOp('users.delete', async ({ name, removeHome }) => {
	if (isProtected(name)) throw new AgentError('forbidden', `${name} is reserved`);
	const home = await inAccountsTurn(() => deleteAccount(name, removeHome));
	if (home === null) return { ok: true as const };
	// Outside the turn: a large folder takes minutes, and other accounts can be worked on meanwhile.
	// Begun, it is finished: whoever asked may be gone by then.
	try {
		const left = await cleanup(async () => {
			await removeHeld(home);
			await rm(`/var/mail/${name}`, { force: true });
			await rm(`/var/spool/mail/${name}`, { force: true });
		}).then(
			() => null,
			(err: unknown) => errMessage(err)
		);
		return left === null
			? { ok: true as const }
			: {
					ok: true as const,
					warning: `the account is deleted, its folder ${home.path} is not: ${left}`
				};
	} finally {
		await home.above.close().catch(() => undefined);
		leaving.delete(name);
	}
});

const exists = async (name: string): Promise<boolean> =>
	parsePasswd(await readFile('/etc/passwd', 'utf8')).some((u) => u.name === name);

/** Shuts an account out, and the way back to how it could sign in before. */
async function shutOut(name: string) {
	const entry = async () =>
		(await readFile('/etc/shadow', 'utf8').catch(() => ''))
			.split('\n')
			.find((l) => l.startsWith(`${name}:`));
	const line = await entry();
	const [, password = 'x', , , , , , expires = ''] = line?.split(':') ?? [];
	// One that is locked already stays so afterwards, and an empty one cannot be unlocked again: the
	// day in the past shuts both out.
	const lock = password !== '' && !password.startsWith('!');
	const change = (args: string[]) => exec('usermod', [...args, '--', name], { timeoutMs: 30_000 });
	return {
		run: () => change([...(lock ? ['--lock'] : []), '--expiredate', '1']),
		undo: () =>
			change([...(lock ? ['--unlock'] : []), '--expiredate', expires]).catch(async (e: unknown) => {
				// the change itself had failed, and there was nothing to take back
				if (line === undefined || (await entry()) !== line) throw e;
			})
	};
}

/** An account that could not be deleted gets back in as before; the error says how it is left. */
async function letInAgain(
	name: string,
	err: unknown,
	undo: () => Promise<unknown>
): Promise<AgentError> {
	const why = errMessage(err);
	const code = err instanceof AgentError ? err.code : 'exec_failed';
	const left = await undo().then(
		() => null,
		(e: unknown) => errMessage(e)
	);
	return new AgentError(
		code,
		left === null
			? `${name} was not deleted (${why}); it can sign in as before, its programs may have been ended`
			: `${name} was not deleted (${why}) and stays locked and expired (${left})`,
		{ accountKept: { name, why, shut: left } }
	);
}

/** Everything but the removal of the folder, which is handed back held; null when none is to go. */
async function deleteAccount(name: string, removeHome: boolean): Promise<HeldHome | null> {
	await keepSomebodyIn({ removeAdmin: name });
	const account = parsePasswd(await readFile('/etc/passwd', 'utf8')).find((u) => u.name === name);
	const home = removeHome && account ? await holdHome(account.home, name, account.uid) : null;
	const shut = account ? await shutOut(name) : null;
	try {
		// nobody signs in or starts anything under the name from here on; then what runs is ended
		await shut?.run();
		// Of the server itself only: a process in a container has a number of its image's choosing, often
		// 1000, the first a person's account gets. Deleting that account killed every such container.
		const own = ['--ns', '1', '--nslist', 'pid'];
		for (let round = 0; round < 5; round++) {
			const left = await exec('pkill', ['-KILL', ...own, '-u', name], { okCodes: [0, 1] });
			if (left.code === 1) break;
			await sleep(200);
		}
		// the account first and without its folder: `userdel --remove` deleted a large home under a
		// time limit, and cut off it left half a folder and, at times, the account
		await exec('userdel', ['--', name], { timeoutMs: 60_000 });
	} catch (err) {
		// it can fail over the group or the mail folder with the account gone already
		const stays = !account || (await exists(name).catch(() => true));
		if (stays) {
			await home?.above.close().catch(() => undefined);
			throw shut ? await cleanup(() => letInAgain(name, err, shut.undo)) : err;
		}
		log.warn({ err, user: name }, 'the account is deleted, not all that belongs to it');
	}
	// The limit is kept by the number and outlives the account. Last: an account that stays because a
	// step failed keeps its limit.
	if (account) await dropQuota(String(account.uid));
	invalidateIds();
	if (home) leaving.set(name, home.path);
	return home;
}

/** A home folder that was judged: the folder it lies in is held open, and it is known by its number. */
type HeldHome = { path: string; above: FileHandle; dev: number; ino: number };

const notRemoved = (path: string, why: string) =>
	new AgentError('conflict', `${path} is not removed with the account: ${why}`);

async function holdHome(home: string, name: string, uid: number): Promise<HeldHome | null> {
	const path = await removableHome(home, name, uid);
	if (path === null) return null;
	const above = await pinDir(dirname(path));
	try {
		// through the held folder, by the same rule: what was judged by its path is what is held
		const st = await lstat(held(above, basename(path)));
		if (!st.isDirectory() || st.uid !== uid || (await entryAt(path)) !== path)
			throw notRemoved(path, 'it changed while it was looked at');
		return { path, above, dev: st.dev, ino: st.ino };
	} catch (err) {
		await above.close().catch(() => undefined);
		throw err;
	}
}

/** Removes the very folder that was judged, below the held one; nothing that took its place. */
async function removeHeld({ path, above, dev, ino }: HeldHome): Promise<void> {
	const st = await lstat(held(above, basename(path)));
	if (!st.isDirectory() || st.dev !== dev || st.ino !== ino)
		throw notRemoved(path, 'another folder is in its place');
	await noDiskIn(path);
	await removeIn(above, basename(path), { worker: true });
}

async function noDiskIn(path: string): Promise<void> {
	if ((await mountPoints()).some((m) => within(m, path)))
		throw notRemoved(path, 'a disk is mounted there');
}

/**
 * The home folder that goes with its account, where it really is, or the reason it does not go: a
 * system folder, a folder another account lives in, a disk mounted there. null when there is none
 * to remove. The links on the way are followed first: with `/home` a link to another disk, the path
 * as written named neither the mount there nor the account that had the same folder by its real name.
 */
export async function removableHome(
	home: string,
	name: string,
	uid: number
): Promise<string | null> {
	const written = resolve(home);
	const path = await entryAt(written);
	const st = await lstat(path).catch((e: NodeJS.ErrnoException) => {
		if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
		throw notRemoved(path, `it cannot be read (${e.code ?? errMessage(e)})`);
	});
	if (!st) return null;
	if (!st.isDirectory()) throw notRemoved(path, 'it is not a folder');
	if (st.uid !== uid) throw notRemoved(path, 'it belongs to another account');
	if ([written, path].some((p) => p.split('/').length < 3 || isProtectedPath(p)))
		throw notRemoved(path, 'it is a folder of the system');
	for (const u of parsePasswd(await readFile('/etc/passwd', 'utf8'))) {
		if (u.name === name) continue;
		const homes = [resolve(u.home), await realPathOf(u.home)];
		if (homes.some((h) => within(h, path) || within(h, written)))
			throw notRemoved(path, `${u.name} lives there too`);
	}
	await noDiskIn(path);
	return path;
}
