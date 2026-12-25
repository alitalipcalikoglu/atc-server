// Unix users for hosted apps. System accounts with nologin, one per app.
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { lstat, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cleanup } from '../cancel.ts';
import { mountPoints } from '../mounts.ts';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { platform } from '../os/index.ts';
import { invalidateIds, isProtected as isProtectedPath } from './fs.ts';
import { keepSomebodyIn } from './security.ts';
import { dropQuota } from './quota.ts';
import { AgentError, UNLIMITED_MS } from '../../../src/lib/shared/agent/protocol.ts';
import { GIT_USER } from '../../../src/lib/shared/agent/ops.ts';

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

export function parsePasswd(text: string) {
	const out: {
		name: string;
		uid: number;
		gid: number;
		home: string;
		shell: string;
		system: boolean;
	}[] = [];
	for (const line of text.split('\n')) {
		const f = line.split(':');
		if (f.length < 7) continue;
		const uid = Number(f[2]);
		out.push({
			name: f[0]!,
			uid,
			gid: Number(f[3]),
			home: f[5]!,
			shell: f[6]!,
			system: uid < 1000 || uid >= 65534
		});
	}
	return out;
}

defineOp('users.list', async () => ({ users: parsePasswd(await readFile('/etc/passwd', 'utf8')) }));

/** Makes the account that fetches from Git servers, with a group of its own and no home. */
export async function ensureGitUser(): Promise<void> {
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

defineOp('users.create', async ({ name, home, shell, system }) => {
	if (isProtected(name)) throw new AgentError('forbidden', `${name} is reserved`);
	const existing = parsePasswd(await readFile('/etc/passwd', 'utf8')).find((u) => u.name === name);
	if (existing) throw new AgentError('conflict', `user ${name} already exists`);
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
	return { ok: true as const, uid: u.uid, gid: u.gid };
});

defineOp('users.delete', async ({ name, removeHome }) => {
	if (isProtected(name)) throw new AgentError('forbidden', `${name} is reserved`);
	await keepSomebodyIn({ removeAdmin: name });
	const account = parsePasswd(await readFile('/etc/passwd', 'utf8')).find((u) => u.name === name);
	const home = removeHome && account ? await removableHome(account.home, name, account.uid) : null;
	// nobody signs in or starts anything under the name from here on; then what runs is ended
	await exec('usermod', ['--lock', '--expiredate', '1', '--', name], {
		timeoutMs: 30_000,
		okCodes: [0, 6]
	});
	for (let round = 0; round < 5; round++) {
		const left = await exec('pkill', ['-KILL', '-u', name], { okCodes: [0, 1] });
		if (left.code === 1) break;
		await new Promise((r) => setTimeout(r, 200));
	}
	// while the name still has its number: the limit is kept by the number and outlives the account
	await dropQuota(name);
	// the account first and without its folder: `userdel --remove` deleted a large home under a
	// time limit, and cut off it left half a folder and, at times, the account (audit 2026-12-23)
	await exec('userdel', ['--', name], { timeoutMs: 60_000 });
	invalidateIds();
	if (home === null) return { ok: true as const };
	// begun, it is finished: whoever asked may be gone by the time a large folder is
	const left = await cleanup(async () => {
		await exec('rm', ['-rf', '--one-file-system', '--', home], {
			timeoutMs: UNLIMITED_MS,
			worker: true
		});
		await rm(`/var/mail/${name}`, { force: true });
		await rm(`/var/spool/mail/${name}`, { force: true });
	}).then(
		() => null,
		(err: unknown) => errMessage(err)
	);
	return left === null
		? { ok: true as const }
		: { ok: true as const, warning: `the account is deleted, its folder ${home} is not: ${left}` };
});

/**
 * The home folder that goes with its account, or the reason it does not: a system folder, a
 * folder another account lives in, a disk mounted there. null when there is none to remove.
 */
export async function removableHome(
	home: string,
	name: string,
	uid: number
): Promise<string | null> {
	const path = resolve(home);
	const refuse = (why: string) =>
		new AgentError('conflict', `${path} is not removed with the account: ${why}`);
	const st = await lstat(path).catch(() => null);
	if (!st) return null;
	if (!st.isDirectory()) throw refuse('it is not a folder');
	if (st.uid !== uid) throw refuse('it belongs to another account');
	if (path.split('/').length < 3 || isProtectedPath(path))
		throw refuse('it is a folder of the system');
	const others = parsePasswd(await readFile('/etc/passwd', 'utf8')).filter(
		(u) => u.name !== name && (resolve(u.home) === path || resolve(u.home).startsWith(`${path}/`))
	);
	if (others.length > 0) throw refuse(`${others[0]?.name ?? 'another account'} lives there too`);
	if ((await mountPoints()).some((m) => m === path || m.startsWith(`${path}/`)))
		throw refuse('a disk is mounted there');
	return path;
}
