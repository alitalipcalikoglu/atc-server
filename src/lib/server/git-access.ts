// How an app's repository is reached. One picked from a GitHub account is cloned over HTTPS with the
// account's token, so nothing is added to the repository; any other address uses the app's SSH deploy
// key. The token opens every repository of the account: git runs as the panel's own user, which
// already holds it, never as the app user, and gets it through the environment, so it is not on a
// command line, in the log or in the clone's .git/config.
import { userInfo } from 'node:os';
import { appSource, setAppSource, type AppRow, type AppSource } from '#lib/server/apps.js';
import type { Db } from '#lib/server/db/index.js';
import { accountToken, getGitAccount } from '#lib/server/git-accounts.js';
import { deleteDeployKey } from '#lib/server/github.js';
import { log } from '#lib/server/log.js';

export type GitAccess = { url: string; user: string; env: Record<string, string> };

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
		url: `https://github.com/${source.repo}.git`,
		user: userInfo().username,
		env: {
			GIT_TERMINAL_PROMPT: '0',
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
			GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`
		}
	};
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
