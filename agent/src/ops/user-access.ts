// What an account may do: its password and whether it is an administrator.
import { PASSWORD_TEXT } from '../../../src/lib/shared/agent/ops/schemas.ts';
import type { OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { invalidateIds } from '../account-ids.ts';
import { exec } from '../exec.ts';
import { platform } from '../os/index.ts';
import { ADMIN_GROUPS } from '../sshd-settings.ts';
import { inAccountsTurn } from './accounts-turn.ts';
import { defineOp } from './registry.ts';
import { keepSomebodyIn } from './ssh.ts';

defineOp('users.setPassword', async ({ name, password }) => {
	if (name === 'root') throw new AgentError('forbidden', 'root password is not managed here');
	// `chpasswd` reads one `name:password` record a line: a line end in the password would be a
	// second record, another account's (root's too). The schema refuses it; so does this
	if (!PASSWORD_TEXT.test(password))
		throw new AgentError('bad_request', 'a password cannot hold a line end');
	await exec('chpasswd', [], { input: `${name}:${password}\n`, timeoutMs: 15_000 });
	return { ok: true as const };
});

/** Every group of an account, its main group too, as the account database has them now. */
async function groupsOf(name: string): Promise<string[]> {
	const r = await exec('id', ['-Gn', '--', name], { timeoutMs: 10_000 }).catch(() => {
		throw new AgentError('not_found', `user ${name} not found`);
	});
	return r.stdout.trim().split(/\s+/).filter(Boolean);
}

/**
 * What sudo itself lets an account run: the entries of `sudo -l -U`, whichever group or file gives
 * them (cloud images ship a rule of their own for the first user). Empty when it lets nothing, and
 * when sudo is not there to ask.
 */
export const sudoEntries = (listing: string): string[] =>
	listing
		.split('\n')
		.filter((l) => /^\s+\(/.test(l))
		.map((l) => l.trim());

defineOp('users.groups', async ({ name }) => {
	const groups = await groupsOf(name);
	return { groups, sudo: groups.some((g) => ADMIN_GROUPS.includes(g)) };
});

defineOp('users.setSudo', (p) => inAccountsTurn(() => setSudo(p)));
async function setSudo({ name, sudo }: OpParams<'users.setSudo'>) {
	if (name === 'root') throw new AgentError('forbidden', 'root is always privileged');
	if (sudo) {
		await exec('usermod', ['-aG', platform().adminGroup, '--', name], { timeoutMs: 15_000 });
		invalidateIds();
		return { ok: true as const };
	}
	await keepSomebodyIn({ removeAdmin: name });
	// out of every group that gives the right, not only the one this system adds people to
	for (const group of (await groupsOf(name)).filter((g) => ADMIN_GROUPS.includes(g)))
		await exec('gpasswd', ['-d', name, group], { timeoutMs: 15_000, okCodes: [0, 3] });
	invalidateIds();
	// before: "removed" was said while the account kept the right another way
	const groups = (await groupsOf(name)).filter((g) => ADMIN_GROUPS.includes(g));
	if (groups.length)
		throw new AgentError(
			'conflict',
			`${name} still runs commands as root: ${groups.join(', ')} is its main group`,
			{ reason: 'still_admin', by: groups.join(', ') }
		);
	const listing = await exec('sudo', ['-n', '-l', '-U', name], { timeoutMs: 15_000 }).then(
		(r) => r.stdout,
		() => ''
	);
	const [entry] = sudoEntries(listing);
	if (entry)
		throw new AgentError(
			'conflict',
			`${name} still runs commands as root: a sudoers rule of its own lets it (${entry})`,
			{ reason: 'still_admin', by: 'sudoers' }
		);
	return { ok: true as const };
}
