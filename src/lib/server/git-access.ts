// How an app's repository is reached. One picked from a GitHub account is read over HTTPS with the
// account's token, so nothing is added to the repository; any other address uses the app's SSH deploy
// key. The token opens every repository of the account, so it never comes near the app: the panel's
// own user fetches into a mirror under /srv/atc-git that the app account can only read, with no git
// configuration but its own, and the app clones and pulls from that mirror.
import { userInfo } from 'node:os';
import { appSource, setAppSource, type AppRow, type AppSource } from '#lib/server/apps.js';
import type { Db } from '#lib/server/db/index.js';
import type { AgentLike, StepRunner } from '#lib/server/deploy.js';
import { accountToken, getGitAccount } from '#lib/server/git-accounts.js';
import { deleteDeployKey } from '#lib/server/github.js';
import { log } from '#lib/server/log.js';

export const MIRRORS_DIR = '/srv/atc-git';
const mirrorDir = (id: string) => `${MIRRORS_DIR}/${id}`;

export type GitAccess = { repo: string; url: string; user: string; env: Record<string, string> };

/** Token access for a source picked from an account; null when the SSH key has to be used. */
export function accountAccess(source: AppSource, db?: Db): GitAccess | null {
	if (source.kind !== 'git' || !source.accountId || !source.repo) return null;
	const account = getGitAccount(source.accountId, db);
	if (!account) {
		// apps created before 1.3.0 still have a key in the repository
		if (source.deployKeyId !== undefined) return null;
		throw new Error(`GitHub account "${source.accountId}" was removed: add it again`);
	}
	const basic = Buffer.from(`x-access-token:${accountToken(account)}`).toString('base64');
	return {
		repo: source.repo,
		url: `https://github.com/${source.repo}.git`,
		user: userInfo().username,
		env: {
			GIT_TERMINAL_PROMPT: '0',
			// a .gitconfig in an app's directory could send the token elsewhere or run a hook
			HOME: '/nonexistent',
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
			GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`
		}
	};
}

/** $1 = owner/name, $2 = branch; runs in the mirror directory. */
export const MIRROR_SCRIPT = `
set -e; umask 027
[ -d repo.git ] || git init -q --bare repo.git
git -C repo.git symbolic-ref HEAD "refs/heads/$2"
git -C repo.git fetch -q --prune --force "https://github.com/$1.git" '+refs/heads/*:refs/heads/*' '+refs/tags/*:refs/tags/*'
cat > gitconfig <<CONF
[include]
	path = ~/.gitconfig
[safe]
	directory = $PWD/repo.git
[url "file://$PWD/repo.git"]
	insteadOf = https://github.com/$1.git
	insteadOf = git@github.com:$1.git
	insteadOf = ssh://git@github.com/$1.git
CONF
`.trim();

/**
 * Brings the app's mirror up to date; resolves with the environment that makes git, run as the app
 * user, read the repository's GitHub address from the mirror.
 */
export async function syncMirror(
	row: Pick<AppRow, 'id' | 'user'>,
	access: GitAccess,
	branch: string,
	agent: AgentLike,
	runnerFor: (user: string, dir: string) => StepRunner
): Promise<Record<string, string>> {
	const dir = mirrorDir(row.id);
	await agent.call('fs.mkdir', { path: dir });
	// setgid: what the panel user writes here stays readable for the app's group, and only for it
	await agent.call('fs.chown', { path: dir, user: access.user, group: row.user, recursive: false });
	await agent.call('fs.chmod', { path: dir, mode: 0o2750, recursive: false });
	await runnerFor(access.user, dir)(
		'mirror',
		[
			{
				name: 'fetch',
				cmd: 'bash',
				args: ['-c', MIRROR_SCRIPT, 'mirror', access.repo, branch],
				timeoutMs: 600_000,
				okCodes: [0]
			}
		],
		access.env
	);
	return { GIT_CONFIG_GLOBAL: `${dir}/gitconfig`, GIT_TERMINAL_PROMPT: '0' };
}

export async function removeMirror(id: string, agent: AgentLike): Promise<void> {
	await agent.call('fs.delete', { paths: [mirrorDir(id)], recursive: true }).catch(() => undefined);
}

/** Removes the read-only key older versions added to the app's GitHub repository (best effort). */
export async function dropDeployKey(row: AppRow, db?: Db): Promise<void> {
	const source = appSource(row);
	if (source.kind !== 'git' || !source.accountId || !source.repo || !source.deployKeyId) return;
	const account = getGitAccount(source.accountId, db);
	if (!account) return;
	try {
		await deleteDeployKey(accountToken(account), source.repo, source.deployKeyId);
		setAppSource(row.id, { ...source, deployKeyId: undefined, publicKey: undefined }, db);
	} catch (e) {
		log.warn({ err: e, app: row.id }, 'deploy key not removed from GitHub');
	}
}
