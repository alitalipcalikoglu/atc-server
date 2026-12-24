// Unix users for hosted apps. System accounts with nologin, one per app.
import { readFile } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { platform } from '../os/index.ts';
import { invalidateIds } from './fs.ts';
import { keepSomebodyIn } from './security.ts';
import { dropQuota } from './quota.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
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
	await exec('pkill', ['-KILL', '-u', name], { okCodes: [0, 1] });
	// while the name still has its number: the limit is kept by the number and outlives the account
	await dropQuota(name);
	await exec('userdel', [...(removeHome ? ['--remove'] : []), '--', name], { timeoutMs: 60_000 });
	invalidateIds();
	return { ok: true as const };
});
