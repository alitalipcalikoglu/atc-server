// One run of restic. Secrets never touch argv: the repository password goes to a file only root reads
// and cloud keys into the child's environment. Output is `--json`, a line each; exit codes follow
// restic's table (3 = warning).
import { ROOT_PATH } from '../account-env.ts';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import type { ResticRepo } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { currentSignal } from '../cancel.ts';
import { exec } from '../exec.ts';
import { LINE_PARSED, Lines } from '../lines.ts';
import { endable, EXEC_KILL_GRACE_MS } from '../endable.ts';
import { log } from '../log.ts';
import { mountPoints } from '../mounts.ts';
import { asWorker, quietMemory, workerCpus } from '../worker.ts';

/** The most of restic's output that is kept, and with it the longest line of it. */
const OUTPUT_MAX = 16 * 1024 * 1024;

export const RESTIC_BIN = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';
export const RESTIC_CACHE = '/var/cache/atc-server/restic';
export const RESTIC_RUN = '/run/atc-server';

/** Repository string, environment and extra flags for a repo spec (password handled separately). */
export function repoEnv(repo: ResticRepo): {
	repository: string;
	env: Record<string, string>;
	args: string[];
} {
	switch (repo.kind) {
		case 'local':
			return { repository: repo.path, env: {}, args: [] };
		case 'sftp': {
			const sshArgs = [
				`-i ${repo.keyFile}`,
				'-o IdentitiesOnly=yes',
				'-o BatchMode=yes',
				`-o StrictHostKeyChecking=${repo.knownHostsFile ? 'yes' : 'accept-new'}`,
				`-o UserKnownHostsFile=${repo.knownHostsFile ?? '/etc/atc-server/known_hosts'}`,
				'-o ServerAliveInterval=60',
				'-o ServerAliveCountMax=240'
			].join(' ');
			return {
				// URL form: `//abs/path` is absolute, `/rel/path` is relative to the login home.
				repository: `sftp://${repo.user}@${repo.host}:${repo.port}/${repo.path}`,
				env: {},
				args: ['-o', `sftp.args=${sshArgs}`]
			};
		}
		case 's3': {
			const endpoint = repo.endpoint.replace(/\/+$/, '');
			const prefix = repo.prefix.replace(/^\/+|\/+$/g, '');
			return {
				repository: `s3:${endpoint}/${repo.bucket}${prefix ? `/${prefix}` : ''}`,
				env: {
					AWS_ACCESS_KEY_ID: repo.accessKey,
					AWS_SECRET_ACCESS_KEY: repo.secretKey,
					AWS_DEFAULT_REGION: repo.region
				},
				args: []
			};
		}
		case 'rest':
			return {
				repository: `rest:${repo.url}/`,
				env: { RESTIC_REST_USERNAME: repo.user, RESTIC_REST_PASSWORD: repo.secret },
				args: []
			};
	}
}

export function exitMeaning(
	code: number
): 'ok' | 'warning' | 'no_repo' | 'locked' | 'wrong_password' | 'cancelled' | 'failed' {
	switch (code) {
		case 0:
			return 'ok';
		case 3:
			return 'warning';
		case 10:
			return 'no_repo';
		case 11:
			return 'locked';
		case 12:
			return 'wrong_password';
		case 130:
			return 'cancelled';
		default:
			return 'failed';
	}
}

type RunOptions = {
	repo: ResticRepo;
	/** A page waits for it: run at normal priority. Everything else is a background worker. */
	foreground?: boolean;
	/** What restic writes to its standard output goes to this file and not through the agent. */
	outFile?: string;
	/** Extra secret file written next to the password file; `{envFile}` in args becomes its path. */
	envFile?: Record<string, string>;
	/** Text written to a root-only file in the run dir; `{stdinFile}` in args becomes its path. */
	stdinFile?: string;
	timeoutMs: number;
	signal?: AbortSignal;
	onJson?: (obj: Record<string, unknown>) => void;
	/**
	 * Takes stdout as it comes, in place of lines and of `stdout`: a list of any length is never
	 * held. A throw stops restic and fails the run with it.
	 */
	onStdout?: (chunk: string) => void;
	onStderr?: (line: string) => void;
	okCodes?: number[];
	/** A lock file held (with flock(1)) for as long as restic runs, by restic's own process tree. */
	lock?: string;
};
/** restic ends what it has begun and takes its lock away; a disk that hangs keeps it for ever. */
const RESTIC_GRACE_MS = 5 * 60_000;
export type RunResult = {
	code: number;
	stdout: string;
	stderr: string;
	exitError: { code?: number; message?: string } | null;
};

/** An empty password means an unencrypted repository: restic (≥ 0.17) opens it only with this flag. */
export const passwordArgs = (password: string): string[] =>
	password === '' ? ['--insecure-no-password'] : [];

/** A set password goes to a root-only file in the run dir; the child reads it through the env. */
async function passwordEnv(dir: string, password: string): Promise<Record<string, string>> {
	if (password === '') return {};
	const pwFile = `${dir}/password`;
	await writeFile(pwFile, password, { mode: 0o600 });
	return { RESTIC_PASSWORD_FILE: pwFile };
}

/** Refuses to work on a disk that is not there; a dead one is found out here and not hours later. */
export async function assertReachable(repo: ResticRepo): Promise<void> {
	if (repo.kind !== 'local' || !repo.mount) return;
	if (!(await mountPoints()).includes(repo.mount))
		throw new AgentError('conflict', `${repo.mount}: the disk is not connected`);
	await exec('stat', ['-f', '--', repo.mount], { timeoutMs: 15_000 }).catch(() => {
		throw new AgentError('conflict', `${repo.mount}: the disk does not answer`);
	});
}

/**
 * `flock <file> <command…>`: the lock lives as long as the command, not as long as the agent. The
 * agent unit keeps its children on a restart (`KillMode=process`), so a lock inside the agent does
 * not see a restic the previous agent started.
 */
export const lockedCommand = (
	lock: string,
	run: { cmd: string; args: readonly string[] }
): { cmd: string; args: string[] } => ({ cmd: 'flock', args: [lock, run.cmd, ...run.args] });

export const MIB = 1024 * 1024;

/**
 * GOMEMLIMIT for restic. Its memory grows with the index of the repository, and `check` and
 * `prune` hold all of it; Go knows nothing of the limit of the worker's cgroup and lets its heap
 * grow to twice what is in use before it collects. With the limit a little below the worker's own
 * (which counts the page cache too) it collects in time, where it used to be throttled and, on a
 * big repository, killed.
 */
export const goMemoryLimit = (workerBytes = quietMemory()): string =>
	`${Math.floor((workerBytes * 0.8) / MIB)}MiB`;

/**
 * The commands that wait for the locks of the repository. A restic that was killed (a power cut,
 * the memory limit, an agent that ended its leftover workers) leaves its lock behind, and restic
 * does not take a lock for stale by itself: one left by a backup stopped every clean-up and check,
 * one left by a clean-up stopped every backup and restore, night after night, until somebody ran
 * `restic unlock` in a shell with a password the panel never shows.
 */
export const WAITS_FOR_LOCKS: ReadonlySet<string> = new Set([
	'backup',
	'forget',
	'prune',
	'check',
	'restore',
	'dump'
]);

/**
 * Removes the locks nobody holds any more. `unlock` without `--remove-all` leaves every lock of a
 * restic that still runs (they are refreshed while it does), so it is safe beside a running
 * backup. What it cannot do is no reason to stop: the command after it says what is wrong.
 */
async function clearStaleLocks(repo: ResticRepo): Promise<void> {
	await runRestic(['unlock'], { repo, timeoutMs: 120_000 }).catch(() => undefined);
}

/**
 * A repository on the server's own disk needs no cache: the cache is a second copy of all its
 * indexes and trees, written at every backup beside the first one and read no faster. A disk that
 * is mounted (a remote one above all) keeps it.
 */
export const cacheArgs = (repo: ResticRepo): string[] =>
	repo.kind === 'local' && !repo.mount ? ['--no-cache'] : [];

/** What holds every restic of the agent to its share of the processors and the memory. */
export const RESTIC_LIMITS = (): Record<string, string> => ({
	GOMAXPROCS: String(workerCpus()),
	GOMEMLIMIT: goMemoryLimit(),
	RESTIC_READ_CONCURRENCY: '1'
});

/**
 * restic with what every run of it has: its answers as JSON and, for what is no page, the wait
 * for the lock of another run. With `outFile` through a shell that sends the output to `$OUT`.
 */
export function resticCommand(
	args: readonly string[],
	o: Pick<RunOptions, 'foreground' | 'outFile'>
): { cmd: string; args: string[] } {
	const all = [
		'--json',
		// a page must not wait for a backup or a cleanup that holds the lock
		...(o.foreground ? ['--no-lock'] : ['--retry-lock', '5m']),
		...args
	];
	return o.outFile
		? { cmd: 'sh', args: ['-c', 'exec "$0" "$@" > "$OUT"', RESTIC_BIN, ...all] }
		: { cmd: RESTIC_BIN, args: all };
}

export async function runRestic(args: string[], o: RunOptions): Promise<RunResult> {
	// as `exec` does: who gives no signal is stopped with the operation that runs it. The short
	// calls (statistics, a list, a check of the password) gave none, and a slow repository kept its
	// place among the reads for ten minutes after the page was left
	const signal = o.signal ?? currentSignal();
	if (signal?.aborted) throw new AgentError('cancelled', 'restic cancelled');
	await assertReachable(o.repo);
	if (!o.foreground && WAITS_FOR_LOCKS.has(args[0] ?? '')) await clearStaleLocks(o.repo);
	const { repository, env, args: repoArgs } = repoEnv(o.repo);
	const dir = `${RESTIC_RUN}/restic-${randomBytes(6).toString('hex')}`;
	await mkdir(dir, { recursive: true, mode: 0o700 });
	try {
		const pwEnv = await passwordEnv(dir, o.repo.password);
		await mkdir(RESTIC_CACHE, { recursive: true, mode: 0o700 });
		if (o.envFile) {
			const envPath = `${dir}/env`;
			await writeFile(
				envPath,
				Object.entries(o.envFile)
					.map(([k, v]) => `${k}=${v}\n`)
					.join(''),
				{ mode: 0o600 }
			);
			args = args.map((a) => a.replaceAll('{envFile}', envPath));
		}
		if (o.stdinFile !== undefined) {
			const stdinPath = `${dir}/stdin`;
			await writeFile(stdinPath, o.stdinFile, { mode: 0o600 });
			args = args.map((a) => a.replaceAll('{stdinFile}', stdinPath));
		}
		// asked again: the unlock above can take two minutes and its failure stops nothing, so a run
		// cancelled meanwhile was started all the same, and by then nobody could stop it
		if (signal?.aborted) throw new AgentError('cancelled', 'restic cancelled');
		return await new Promise<RunResult>((resolve, reject) => {
			const own = resticCommand(
				[...cacheArgs(o.repo), ...repoArgs, ...passwordArgs(o.repo.password), ...args],
				o
			);
			const plain = o.foreground ? own : asWorker(own.cmd, own.args);
			const run = o.lock ? lockedCommand(o.lock, plain) : plain;
			const child = spawn(run.cmd, run.args, {
				env: {
					PATH: ROOT_PATH,
					HOME: '/root',
					LANG: 'C.UTF-8',
					RESTIC_REPOSITORY: repository,
					...pwEnv,
					RESTIC_CACHE_DIR: RESTIC_CACHE,
					RESTIC_PROGRESS_FPS: '1',
					TMPDIR: '/var/tmp',
					...RESTIC_LIMITS(),
					...(o.outFile ? { OUT: o.outFile } : {}),
					...env
				},
				stdio: ['ignore', 'pipe', 'pipe'],
				detached: true
			});
			let stdout = '';
			let stderr = '';
			let exitError: RunResult['exitError'] = null;
			const whyStopped = () =>
				group.why === 'timeout'
					? new AgentError('timeout', `restic ${args[0] ?? ''} took longer than it may`)
					: new AgentError('cancelled', 'restic cancelled');
			// restic shuts down cleanly and removes its lock; one that is killed leaves it, and the next
			// run clears it. One that waits for a dead disk takes neither: its place among the heavy
			// work is given back all the same
			const group = endable(child, {
				signal,
				timeoutMs: o.timeoutMs,
				graceMs: RESTIC_GRACE_MS,
				letGoMs: EXEC_KILL_GRACE_MS,
				onLetGo: () => {
					log.warn(
						{ command: args[0] },
						'restic did not end when it was asked to; no longer waited for'
					);
					group.over();
					reject(readFailed ?? whyStopped());
				}
			});
			let readFailed: Error | null = null;
			// one line of restic can be a whole list (every snapshot): the bound of a line is the
			// bound of the output itself, and a longer one arrives in pieces that parse as nothing
			const outLines = new Lines(
				(raw) => {
					const line = raw.trim();
					if (!line) return;
					// progress arrives every second, for days if need be
					if (!line.startsWith('{"message_type":"status"') && stdout.length < OUTPUT_MAX)
						stdout += line + '\n';
					if (o.onJson && line.startsWith('{')) {
						try {
							o.onJson(JSON.parse(line) as Record<string, unknown>);
						} catch {
							/* not json */
						}
					}
				},
				{ max: OUTPUT_MAX }
			);
			if (o.onStdout) child.stdout.setEncoding('utf8');
			child.stdout.on('data', (c: string | Buffer) => {
				if (typeof c !== 'string') return void outLines.pushBytes(c);
				if (readFailed) return;
				try {
					o.onStdout?.(c);
				} catch (e) {
					readFailed = e instanceof Error ? e : new Error('reading the output failed');
					group.end();
				}
			});
			const errLines = new Lines(
				(raw) => {
					const line = raw.trim();
					if (!line) return;
					stderr = (stderr + line + '\n').slice(-64 * 1024);
					if (line.startsWith('{')) {
						try {
							const j = JSON.parse(line) as {
								message_type?: string;
								code?: number;
								message?: string;
							};
							if (j.message_type === 'exit_error') exitError = { code: j.code, message: j.message };
							else if (j.message_type === 'error') o.onStderr?.(j.message ?? line);
							return;
						} catch {
							/* fall through */
						}
					}
					o.onStderr?.(line);
				},
				{ max: LINE_PARSED }
			);
			child.stderr.on('data', (c: Buffer) => errLines.pushBytes(c));
			child.on('error', (e: NodeJS.ErrnoException) => {
				group.over();
				reject(
					new AgentError(e.code === 'ENOENT' ? 'not_found' : 'exec_failed', `restic: ${e.message}`)
				);
			});
			child.on('close', (code) => {
				group.over();
				if (readFailed) return reject(readFailed);
				// ended by the panel's own limit: nobody cancelled anything (it ends with restic's code
				// of an interrupt). One that was done before the signal came keeps its answer, one that had
				// to be killed has none of its own
				if (group.why && (code === null || (group.why === 'timeout' && code !== 0)))
					return reject(whyStopped());
				// what came without a line end
				outLines.end();
				errLines.end();
				resolve({ code: code ?? 1, stdout, stderr, exitError });
			});
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

export function failFrom(r: RunResult, what: string): AgentError {
	const meaning = exitMeaning(r.code);
	const msg =
		r.exitError?.message ?? r.stderr.trim().split('\n').pop() ?? `${what} exited with ${r.code}`;
	const code =
		meaning === 'locked'
			? 'conflict'
			: meaning === 'no_repo'
				? 'not_found'
				: meaning === 'wrong_password'
					? 'forbidden'
					: meaning === 'cancelled'
						? 'cancelled'
						: 'exec_failed';
	// the limit of a server on a backup server: restic says no more than the number
	const full = /\(507\)/.test(msg)
		? ' (this server has used up its room on the backup server)'
		: '';
	return new AgentError(code, `${what}: ${msg}${full}`, { exit: r.code, meaning });
}
