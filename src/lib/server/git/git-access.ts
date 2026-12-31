// How an app's repository is reached. One picked from an account is read over HTTPS with the
// account's token, so nothing is added to the repository; any other address uses the app's SSH deploy
// key. The token opens every repository of the account, so it never comes near the app: a user
// of its own (GIT_USER) fetches into a mirror under /srv/atc-git that the app account can only read, with no git
// configuration but its own, and the app clones and pulls from that mirror.
import { keyedTurns } from '#lib/server/platform/turns.js';
import { removeGone } from '#lib/server/platform/remove-files.js';
import { appSource, setAppSource, type AppRow } from '#lib/server/apps/apps.js';
import { type AppSource } from '#lib/server/apps/source.js';
import type { Db } from '#lib/server/db/index.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { StepRunner } from '#lib/server/apps/deploy-steps.js';
import { accountToken, getGitAccount, hostRef } from '#lib/server/git/git-accounts.js';
import { readyForLfs } from '#lib/server/git/git-fetch.js';
import { gitUser } from '#lib/server/git/git-host.js';
import { deleteDeployKey } from '#lib/server/git/github.js';
import { log } from '#lib/server/log.js';
import { GIT_USER } from '#lib/shared/agent/ops.js';

export const MIRRORS_DIR = '/srv/atc-git';
/** The mirror of a site; a dot never occurs in an app's id. */
export const siteMirrorId = (id: string) => `site.${id}`;
export const mirrorDir = (id: string) => `${MIRRORS_DIR}/${id}`;

export type GitAccess = {
	repo: string;
	url: string;
	/** Address of the account's server. */
	base: string;
	user: string;
	env: Record<string, string>;
	/** Repositories of the same server linked into this one are read with the account too. */
	submodules: boolean;
};

/** Token access for a source picked from an account; null when the SSH key has to be used. */
export function accountAccess(source: AppSource, db?: Db): GitAccess | null {
	if (source.kind !== 'git' || !source.accountId || !source.repo) return null;
	const account = getGitAccount(source.accountId, db);
	if (!account) {
		// apps created before 1.3.0 still have a key in the repository
		if (source.deployKeyId !== undefined) return null;
		throw new Error(`Git account "${source.accountId}" was removed: add it again`);
	}
	const ref = hostRef(account);
	const basic = Buffer.from(`${gitUser(ref)}:${ref.token}`).toString('base64');
	return {
		repo: source.repo,
		url: `${ref.baseUrl}/${source.repo}.git`,
		base: ref.baseUrl,
		submodules: source.submodules === true,
		user: GIT_USER,
		env: {
			GIT_TERMINAL_PROMPT: '0',
			// a .gitconfig in an app's directory could send the token elsewhere or run a hook
			HOME: '/nonexistent',
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_CONFIG_COUNT: '1',
			GIT_CONFIG_KEY_0: `http.${ref.baseUrl}/.extraHeader`,
			GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`
		}
	};
}

/**
 * $1 = owner/name, $2 = branch, $3 = address of the server, $4 = 1 to take submodules of the same
 * server along; runs in the mirror directory. The gitconfig it leaves there sends every address of
 * a mirrored repository to its mirror. Submodules are private repositories of the account: whoever
 * may write to this repository can name any of them, so they come only when asked for.
 */
export const MIRROR_SCRIPT = `
set -e; umask 027
repo=$1; branch=$2; base=$3; subs=$4; host=\${base#https://}; host=\${host%%[:/]*}
fetch() { # fetch <folder> <owner/name>
	[ -d "$1" ] || git init -q --bare "$1"
	git -C "$1" config uploadpack.allowAnySHA1InWant true
	git -C "$1" fetch -q --prune --force "$base/$2.git" '+refs/heads/*:refs/heads/*' '+refs/tags/*:refs/tags/*'
}
alias_of() { # alias_of <folder> <owner/name> [address as written, without .git]
	printf '[safe]\\n\\tdirectory = %s\\n[url "file://%s"]\\n' "$PWD/$1" "$PWD/$1"
	for from in "$base/$2" "git@$host:$2" "ssh://git@$host/$2"; do
		printf '\\tinsteadOf = %s.git\\n' "$from"
	done
	case "\${3-}" in https://*[!/]|git@*[!/]|ssh://*[!/])
		case "$3" in *.git) ;; *) printf '\\tinsteadOf = %s\\n' "$3" ;; esac ;;
	esac
}
name_of() { # name_of <address> <owner/name of the parent>: its name on this server, or nothing
	case "$1" in
		"$base"/*) n=\${1#"$base"/} ;;
		"git@$host:"*) n=\${1#*:} ;;
		"ssh://git@$host/"*) n=\${1#ssh://git@"$host"/} ;;
		./*|../*) n=$(realpath -ms "/$2/$1"); n=\${n#/} ;;
		*) return 0 ;;
	esac
	n=\${n%/}; n=\${n%.git}
	printf '%s' "$n" | grep -xE '[A-Za-z0-9_][A-Za-z0-9._-]*(/[A-Za-z0-9_][A-Za-z0-9._-]*)+' || true
}
fetch repo.git "$repo"
git -C repo.git symbolic-ref HEAD "refs/heads/$branch"
{
	printf '[include]\\n\\tpath = ~/.gitconfig\\n'
	# a public submodule named by its SSH address is read over https, where no key is asked for
	printf '[url "%s/"]\\n\\tinsteadOf = git@%s:\\n\\tinsteadOf = ssh://git@%s/\\n' "$base" "$host" "$host"
	alias_of repo.git "$repo"
} > gitconfig.new
if [ "$subs" = 1 ]; then
	printf '[protocol "file"]\\n\\tallow = always\\n' >> gitconfig.new
	todo="repo.git|$repo|refs/heads/$branch"; seen=" $repo "; count=0
	while [ -n "$todo" ]; do
		line=\${todo%%"
"*}; rest=\${todo#"$line"}; todo=\${rest#"
"}
		IFS='|' read -r dir parent rev <<< "$line"
		while read -r key address; do
			sub=$(name_of "$address" "$parent")
			[ -n "$sub" ] || continue
			case "$seen" in *" $sub "*) continue ;; esac
			seen="$seen$sub "; count=$((count + 1)); [ $count -le 50 ] || break 2
			folder="sub-$(printf '%s' "$sub" | tr / +).git"
			if fetch "$folder" "$sub"; then
				alias_of "$folder" "$sub" "$address" >> gitconfig.new
				head=$(git ls-remote --symref "$base/$sub.git" HEAD | sed -n 's/^ref: \\(.*\\)\\tHEAD$/\\1/p')
				[ -z "$head" ] || git -C "$folder" symbolic-ref HEAD "$head"
				# the commit the parent asks for names the submodules below it
				at=$(git -C "$dir" config --blob "$rev:.gitmodules" --get "\${key%.url}.path" || true)
				at=$(git -C "$dir" ls-tree "$rev" -- "$at" 2>/dev/null | awk '$2 == "commit" { print $3 }')
				todo="$folder|$sub|\${at:-HEAD}\${todo:+
$todo}"
			else echo "!! submodule $sub could not be read with the account"; fi
		done < <(git -C "$dir" config --blob "$rev:.gitmodules" --get-regexp '^submodule\\..*\\.url$' 2>/dev/null || true)
	done
fi
mv gitconfig.new gitconfig
`.trim();

/**
 * $1 = owner/name, $2 = branch, $3 = address of the server. The files come from the repository's own
 * server, whatever its .lfsconfig says: the Git user does not call addresses a commit names.
 */
export const MIRROR_LFS_SCRIPT = `
umask 027
git -C repo.git -c "lfs.url=$3/$1.git/info/lfs" lfs fetch "$3/$1.git" "refs/heads/$2" || { echo "!! files in Git LFS could not be fetched"; exit 0; }
# only the files of the branch's last commit stay; the versions before would pile up with each push
keep=$(git -C repo.git lfs ls-files -l "refs/heads/$2") || exit 0
find repo.git/lfs/objects -type f 2>/dev/null | while read -r f; do grep -q "^\${f##*/} " <<<"$keep" || rm -f "$f"; done
`.trim();

/**
 * Brings the mirror of an app or a site up to date; resolves with the environment that makes git,
 * run as its user, read the repository's own address from the mirror.
 */
export function syncMirror(
	row: { id: string; user: string },
	...args: [
		access: GitAccess,
		branch: string,
		agent: AgentLike,
		runnerFor: (user: string, dir: string) => StepRunner,
		emit?: (line: string) => void
	]
): Promise<Record<string, string>> {
	if (mirrorTurns.busy(row.id)) args[4]?.('-- waiting: the repository is being fetched already');
	return mirrorTurns.inTurn(row.id, () => syncNow(row, ...args));
}
/**
 * One at a time for each mirror: a deploy a push started while a script of the app fetched was
 * refused by the agent, and with it the deploy that waited after it.
 */
const mirrorTurns = keyedTurns();

async function syncNow(
	row: { id: string; user: string },
	access: GitAccess,
	branch: string,
	agent: AgentLike,
	runnerFor: (user: string, dir: string) => StepRunner,
	emit: (line: string) => void = () => undefined
): Promise<Record<string, string>> {
	const dir = mirrorDir(row.id);
	await agent.call('fs.mkdir', { path: dir });
	// a mirror made before 1.55 belongs to the panel's account: handed over once, group and all
	const st = await agent.call('fs.stat', { path: `${dir}/repo.git` }).catch(() => null);
	if (st && st.user !== access.user)
		await agent.call(
			'fs.chown',
			{ path: dir, user: access.user, group: row.user, recursive: true },
			{ timeoutMs: 600_000 }
		);
	// setgid: what the Git user writes here stays readable for the app's group, and only for it
	await agent.call('fs.chown', { path: dir, user: access.user, group: row.user, recursive: false });
	await agent.call('fs.chmod', { path: dir, mode: 0o2750, recursive: false });
	const run = runnerFor(access.user, dir);
	const step = (name: string, script: string, ...args: string[]) => ({
		name,
		cmd: 'bash',
		args: ['-c', script, name, access.repo, branch, access.base, ...args],
		timeoutMs: 900_000,
		okCodes: [0]
	});
	await run('mirror', [step('fetch', MIRROR_SCRIPT, access.submodules ? '1' : '0')], access.env);
	// looking into the mirror needs no token
	const local = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
	if (await readyForLfs(agent, run, 'repo.git', `refs/heads/${branch}`, local, emit))
		await run('mirror', [step('lfs', MIRROR_LFS_SCRIPT)], access.env);
	return {
		GIT_CONFIG_GLOBAL: `${dir}/gitconfig`,
		GIT_TERMINAL_PROMPT: '0',
		// the clone leaves the files in Git LFS as pointers: LFS_SCRIPT copies them out of the mirror
		GIT_LFS_SKIP_SMUDGE: '1',
		ATC_LFS_STORE: `${dir}/repo.git/lfs`
	};
}

/** Throws when the mirror is there and could not be deleted. */
export async function removeMirror(id: string, agent: AgentLike): Promise<void> {
	await removeGone(agent, mirrorDir(id), { recursive: true });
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
