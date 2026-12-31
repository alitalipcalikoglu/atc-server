// An account that only fetches or builds the files of one record (a static site that is built, an
// image made from a repository). It has no shell and a home of its own under a folder of the panel.
import { createHash } from 'node:crypto';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { removeGone } from '#lib/server/platform/remove-files.js';
import { errMessage } from '#lib/shared/error-message.js';

export type BuildAccount = { name: string; home: string };

/** Linux allows 32 characters; a longer id is cut and told apart by its hash. */
export const accountName = (prefix: string, id: string): string => {
	const room = 31 - prefix.length;
	return id.length <= room
		? prefix + id
		: `${prefix}${id.slice(0, room - 8)}-${createHash('sha256').update(id).digest('hex').slice(0, 7)}`;
};

/** The account and its home, which keeps the packages the tools downloaded. `top`: where homes lie. */
export async function ensureBuildAccount(
	{ name, home }: BuildAccount,
	top: string,
	agent: AgentLike
): Promise<void> {
	const { users } = await agent.call('users.list', {});
	const account = users.find((u) => u.name === name);
	if (account && account.home !== home)
		throw new Error(`the account ${name} is somebody else's: nothing can be built with it`);
	if (!account) {
		await agent.call('fs.mkdir', { path: top }).catch(() => undefined);
		await agent.call(
			'users.create',
			{ name, home, shell: '/usr/sbin/nologin', system: true },
			{ timeoutMs: 60_000 }
		);
	}
	await agent.call('fs.mkdir', { path: home }).catch(() => undefined);
	await agent.call('fs.chown', { path: home, user: name, group: name, recursive: false });
	await agent.call('fs.chmod', { path: home, mode: 0o700, recursive: false });
}

/** Takes the account and its home away; nothing to do where there is none. */
export async function removeBuildAccount(
	{ name, home }: BuildAccount,
	agent: Pick<AgentLike, 'call'> = realAgent
): Promise<void> {
	const { users } = await agent.call('users.list', {});
	if (users.some((u) => u.name === name && u.home === home))
		await agent
			.call('users.delete', { name, removeHome: false }, { timeoutMs: 60_000 })
			.catch((e: unknown) => {
				throw new Error(`the account ${name} was not removed: ${errMessage(e)}`, { cause: e });
			});
	await removeGone(agent, home, { recursive: true, timeoutMs: 600_000 });
}
