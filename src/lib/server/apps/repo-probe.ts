// Reads a repository before an app is made of it: a shallow clone into a throw-away directory, as
// a user of its own (never root or the panel's, never inside an app's directory), that sends back the file
// list and the files `PROFILE_FILES` names. Nothing is written to the repository.
import { fake } from '#lib/server/fake.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { GIT_USER } from '#lib/shared/agent/ops.js';
import type { GitAccess } from '#lib/server/git/git-access.js';
import { PROFILE_FILES, profileRepo, type RepoProfile } from '#lib/server/apps/repo-profile.js';

const MAX_FILES = 20_000;
const MAX_FILE_BYTES = 64 * 1024;

/** $1 = url, $2 = branch, $3 = the app's folder, the rest = files to send from it. Prints `F path` and `C path base64` lines. */
export const PROBE_SCRIPT = `
set -eu
d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
url=$1; branch=$2; root=$3; shift 3
git clone -q --depth 1 --no-checkout --filter=blob:limit=${MAX_FILE_BYTES} --branch "$branch" -- "$url" "$d/r"
cd "$d/r"
git ls-tree -r --name-only HEAD | head -n ${MAX_FILES} | sed 's/^/F /'
for f in "$@"; do
	if git cat-file -e "HEAD:$root$f" 2>/dev/null; then
		printf 'C %s %s\\n' "$f" "$(git show "HEAD:$root$f" | head -c ${MAX_FILE_BYTES} | base64 -w0)"
	fi
done
`.trim();

/** The probe's output → file list and contents; lines it does not know are left out. */
export function parseProbe(out: string): { list: string[]; files: Record<string, string> } {
	const list: string[] = [];
	const files: Record<string, string> = {};
	const wanted = new Set<string>(PROFILE_FILES);
	for (const line of out.split('\n')) {
		if (line.startsWith('F ')) list.push(line.slice(2));
		else if (line.startsWith('C ')) {
			const [name, b64 = ''] = line.slice(2).split(' ');
			if (wanted.has(name)) files[name] = Buffer.from(b64, 'base64').toString('utf8');
		}
	}
	return { list, files };
}

/** E2E: a repository that asks for Node 22, three variables and an uploads folder. */
function fakeProbe(url: string, rootDir = ''): ProbeResult {
	if (url.includes('unreachable')) return { ok: false, reason: 'unreachable' };
	// E2E: `monorepo` in the address has its projects in folders
	if (url.includes('monorepo') && !rootDir)
		return {
			ok: true,
			profile: profileRepo(['apps/api/package.json', 'apps/web/package.json'], {})
		};
	return {
		ok: true,
		profile: profileRepo(['package-lock.json', 'public/uploads/.gitkeep'], {
			'package.json': '{"scripts":{"start":"node server.js"}}',
			// E2E: `node-<major>` in the address asks for that version (one the server lacks)
			'.nvmrc': `${/node-(\d+)/.exec(url)?.[1] ?? '22'}\n`,
			'.env.example':
				'DATABASE_URL=file:./data/app.db\nSESSION_SECRET=\nMAIL_FROM=noreply@example.com\n'
		})
	};
}

export type ProbeResult =
	{ ok: true; profile: RepoProfile } | { ok: false; reason: 'needs_key' | 'unreachable' };

/**
 * Profiles `url`@`branch`. An address that needs the server's SSH key cannot be read before the
 * app exists (`needs_key`); a repository picked from a GitHub account is read with its token.
 */
export async function probeRepo(
	agent: AgentLike,
	source: { url: string; branch: string; rootDir?: string },
	access: GitAccess | null
): Promise<ProbeResult> {
	const url = access?.url ?? source.url;
	if (!/^https?:\/\//.test(url)) return { ok: false, reason: 'needs_key' };
	if (fake()) return fakeProbe(url, source.rootDir);
	let out = '';
	const r = await agent
		.call(
			'job.runSteps',
			{
				lockKey: `probe:${url}#${source.branch}:${source.rootDir ?? ''}`,
				user: access?.user ?? GIT_USER,
				cwd: '/',
				env: access?.env ?? {
					GIT_TERMINAL_PROMPT: '0',
					HOME: '/nonexistent',
					GIT_CONFIG_GLOBAL: '/dev/null',
					GIT_CONFIG_NOSYSTEM: '1'
				},
				path: [],
				steps: [
					{
						name: 'probe',
						cmd: 'bash',
						args: [
							'-c',
							PROBE_SCRIPT,
							'probe',
							url,
							source.branch,
							source.rootDir ? `${source.rootDir}/` : '',
							...PROFILE_FILES
						],
						timeoutMs: 120_000,
						okCodes: [0]
					}
				],
				stopOnError: true,
				output: 'all'
			},
			{
				timeoutMs: 150_000,
				onEvent: (event, data) => {
					if (event !== 'log') return;
					const l = data as { stream: string; line: string };
					if (l.stream === 'out') out += l.line + '\n';
				}
			}
		)
		.catch(() => null);
	if (!r?.ok) return { ok: false, reason: 'unreachable' };
	const { list, files } = parseProbe(out);
	return { ok: true, profile: profileRepo(list, files, source.rootDir) };
}
