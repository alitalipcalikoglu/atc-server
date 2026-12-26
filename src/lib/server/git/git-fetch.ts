// What a plain clone leaves out: the repositories linked into this one (submodules) and the files
// kept in Git LFS, which arrive as small text pointers. Neither ends a deploy when it cannot be
// fetched: many projects never need theirs. The log says it loudly, and a build that does need them
// fails right after with the reason above it.
import { errMessage } from '#lib/shared/error-message.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { StepRunner } from '#lib/server/apps/deploy-steps.js';
import { INSPECT_STEP } from '#lib/server/apps/start-plan.js';

/** $1 = folder of the clone. One commit deep where the server allows it. */
export const MODULES_SCRIPT = `
cd "$1"
[ -f .gitmodules ] || exit 0
echo "fetching submodules"
git submodule update --init --recursive --depth 1 2>/dev/null && exit 0
git submodule update --init --recursive || echo "!! submodules could not be fetched: their folders are empty or incomplete"
`.trim();

/** Prints `lfs` when the commit has files in Git LFS. $1 = git dir or clone, $2 = revision. */
export const LFS_CHECK = `
git -C "$1" grep -qI 'filter=lfs' "$2" -- .gitattributes '*/.gitattributes' 2>/dev/null && echo lfs || true
`.trim();
/**
 * $1 = folder of the clone; submodules have files of their own. A clone from an account's mirror
 * finds the files in the mirror ($ATC_LFS_STORE): copied, with no transfer and no address to reach.
 * Once the files are in place the objects under .git go: every kept release held each large file
 * twice (audit 2026-12-23). Files that stayed pointers keep what was fetched for them.
 */
export const LFS_SCRIPT = `
cd "$1"
unset GIT_LFS_SKIP_SMUDGE
git lfs install --local >/dev/null
if [ -n "\${ATC_LFS_STORE:-}" ] && [ -d "$ATC_LFS_STORE/objects" ]; then
	mkdir -p .git/lfs && cp -R "$ATC_LFS_STORE/objects" .git/lfs/ && git lfs checkout \
		|| { echo "!! files in Git LFS could not be taken from the mirror: they stay as pointers"; exit 0; }
else
	git lfs pull || { echo "!! files in Git LFS could not be fetched: they stay as pointers"; exit 0; }
fi
[ ! -f .gitmodules ] || git submodule foreach -q --recursive 'git lfs install --local >/dev/null; git lfs pull || true'
# the files are written out by now: the copies git keeps beside them would double every release
find .git -type d -path '*/lfs/objects' -prune -exec rm -rf {} + 2>/dev/null || true
`.trim();

const step = (name: string, script: string, args: string[]) => ({
	name,
	cmd: 'bash',
	args: ['-c', script, name, ...args],
	timeoutMs: 900_000,
	okCodes: [0]
});

/** Whether `rev` keeps files in Git LFS; git-lfs is installed on the way when the server lacks it. */
export async function readyForLfs(
	agent: AgentLike,
	run: StepRunner,
	dir: string,
	rev: string,
	env: Record<string, string>,
	emit: (line: string) => void
): Promise<boolean> {
	const found = await run('deploy', [step(INSPECT_STEP, LFS_CHECK, [dir, rev])], env);
	if (found !== 'lfs') return false;
	try {
		await agent.call('git.lfs.ensure', {}, { timeoutMs: 600_000 });
		return true;
	} catch (e) {
		emit(`!! git-lfs could not be installed: ${errMessage(e)}`);
		return false;
	}
}

export async function fetchExtras(
	agent: AgentLike,
	run: StepRunner,
	releaseDir: string,
	env: Record<string, string>,
	emit: (line: string) => void
): Promise<void> {
	await run('deploy', [step('submodules', MODULES_SCRIPT, [releaseDir])], env);
	if (await readyForLfs(agent, run, releaseDir, 'HEAD', env, emit))
		await run('deploy', [step('lfs', LFS_SCRIPT, [releaseDir])], env);
}
