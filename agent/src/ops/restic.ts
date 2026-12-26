// restic through the pinned official binary (/opt/atc-server/bin/restic). Secrets never touch argv:
// the repository password goes to a root-only tmp file (RESTIC_PASSWORD_FILE) and cloud keys into the
// child's environment. Output is `--json` NDJSON; exit codes follow restic's table (3 = warning).
// Research: docs/research/restic.md.
import { reserveOf, roomsAt, type Room } from '../../../src/lib/shared/disk-room.ts';
import { hostname } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import {
	access,
	chmod,
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	rmdir,
	stat,
	writeFile
} from 'node:fs/promises';
import { join } from 'node:path';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { defineOp, type OpContext } from './registry.ts';
import { downloadVerified, goArch } from '../download.ts';
import { exec } from '../exec.ts';
import { currentSignal } from '../cancel.ts';
import { isProtected } from './fs.ts';
import { mountOf, mountPoints, REMOTE_DISK_CACHE } from '../mounts.ts';
import { asWorker, workerCpus, quietMemory } from '../worker.ts';
import { log } from '../log.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { AgentError, UNLIMITED_MS } from '../../../src/lib/shared/agent/protocol.ts';
import { JsonArrayReader, Pager } from './restic-list.ts';
import type {
	OpParams,
	OpResult,
	ResticPolicy,
	ResticRepo,
	ResticSnapshot
} from '../../../src/lib/shared/agent/ops.ts';
import { LINE_PARSED, Lines } from '../lines.ts';

/** The most of restic's output that is kept, and with it the longest line of it. */
const OUTPUT_MAX = 16 * 1024 * 1024;

export const RESTIC_VERSION = '0.20.0';
export const RESTIC_BIN = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';
export const RESTIC_CACHE = '/var/cache/atc-server/restic';
export const RESTIC_RUN = '/run/atc-server';
const RELEASES = `https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}`;
/** SHA-256 of the release's assets, from its SHA256SUMS; a new version brings new lines (a test asks). */
export const RESTIC_SUMS: Record<string, string> = {
	'restic_0.20.0_linux_amd64.bz2':
		'0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7',
	'restic_0.20.0_linux_arm64.bz2':
		'1188daded239bccb5952a01d2ad33e77a0d3dc34f9d9fc1e7fdda618d44938ef'
};

// ---- pure helpers (unit-tested) ----------------------------------------------------------------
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
	}
}

export function forgetArgs(p: ResticPolicy): string[] {
	const out: string[] = [];
	const add = (flag: string, n: number) => n > 0 && out.push(flag, String(n));
	add('--keep-last', p.keepLast);
	add('--keep-hourly', p.keepHourly);
	add('--keep-daily', p.keepDaily);
	add('--keep-weekly', p.keepWeekly);
	add('--keep-monthly', p.keepMonthly);
	add('--keep-yearly', p.keepYearly);
	return out;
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

type RawSnapshot = {
	id: string;
	short_id?: string;
	time: string;
	hostname: string;
	paths?: string[];
	tags?: string[];
	original?: string;
	summary?: { total_bytes_processed?: number; total_files_processed?: number; data_added?: number };
};

export function toSnapshot(s: RawSnapshot): ResticSnapshot {
	return {
		id: s.id,
		shortId: s.short_id ?? s.id.slice(0, 8),
		time: s.time,
		hostname: s.hostname,
		paths: s.paths ?? [],
		tags: s.tags ?? [],
		...(s.original ? { original: s.original } : {}),
		summary: s.summary
			? {
					totalBytesProcessed: s.summary.total_bytes_processed ?? 0,
					totalFilesProcessed: s.summary.total_files_processed ?? 0,
					dataAdded: s.summary.data_added ?? 0
				}
			: null
	};
}

/** The release asset name and the matching line in SHA256SUMS. */
export function assetFor(machine: string): string {
	return `restic_${RESTIC_VERSION}_linux_${goArch(machine)}.bz2`;
}

/** What a cleanup did, as a sentence; its progress messages say nothing. */
export function pruneLine(j: { message_type?: string; blobs?: unknown }): string | null {
	if (j.message_type !== 'summary') return null;
	const b = j.blobs as { remove_total?: number; remaining?: number } | undefined;
	return b ? `prune: removed ${b.remove_total ?? 0} blobs, ${b.remaining ?? 0} remain` : null;
}

/**
 * Reads the messages of a backup or a restore: a step of progress for each whole percent, and the
 * summary at the end. The two name their counters differently.
 */
export function resticProgress(
	ctx: Pick<OpContext, 'emit'>,
	counters: { files: string; bytes: string },
	onSummary: (j: Record<string, unknown>) => void
): (j: Record<string, unknown>) => void {
	let lastPct = -1;
	return (j) => {
		if (j.message_type === 'summary') return onSummary(j);
		if (j.message_type !== 'status') return;
		const percent = Math.floor(Number(j.percent_done ?? 0) * 100);
		if (percent === lastPct) return;
		lastPct = percent;
		ctx.emit('progress', {
			percent,
			filesDone: j[counters.files] ?? 0,
			bytesDone: j[counters.bytes] ?? 0,
			totalBytes: j.total_bytes ?? 0
		});
	};
}

export const OWN_FOLDER = 'atc-restic';
/** The folder of a repository on a disk: the chosen one when it is empty or is a repository. */
export function repoFolder(path: string, names: readonly string[]): string {
	const isRepo = names.includes('config') && names.includes('keys');
	return names.length === 0 || isRepo ? path : `${path === '/' ? '' : path}/${OWN_FOLDER}`;
}

// ---- runner ------------------------------------------------------------------------------------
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
type RunResult = {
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
async function assertReachable(repo: ResticRepo): Promise<void> {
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

/** The lock file of the inits of one repository. */
export const initLock = (repository: string): string =>
	`${RESTIC_RUN}/restic-init-${createHash('sha256').update(repository).digest('hex').slice(0, 16)}.lock`;

const MIB = 1024 * 1024;

/**
 * GOMEMLIMIT for restic. Its memory grows with the index of the repository, and `check` and
 * `prune` hold all of it; Go knows nothing of the limit of the worker's cgroup and lets its heap
 * grow to twice what is in use before it collects. With the limit a little below the worker's own
 * (which counts the page cache too) it collects in time, where it used to be throttled and, on a
 * big repository, killed (audit 2026-12-23).
 */
export const goMemoryLimit = (workerBytes = quietMemory()): string =>
	`${Math.floor((workerBytes * 0.8) / MIB)}MiB`;

/**
 * The commands that wait for the locks of the repository. A restic that was killed (a power cut,
 * the memory limit, an agent that ended its leftover workers) leaves its lock behind, and restic
 * does not take a lock for stale by itself: one left by a backup stopped every clean-up and check,
 * one left by a clean-up stopped every backup and restore, night after night, until somebody ran
 * `restic unlock` in a shell with a password the panel never shows (audit 2026-12-23).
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

async function runRestic(args: string[], o: RunOptions): Promise<RunResult> {
	// as `exec` does: who gives no signal is stopped with the operation that runs it. The short
	// calls (statistics, a list, a check of the password) gave none, and a slow repository kept its
	// place among the reads for ten minutes after the page was left (audit 2026-12-23)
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
					PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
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
			const kill = (how: 'SIGTERM' | 'SIGKILL') => {
				if (!child.pid) return;
				try {
					process.kill(-child.pid, how);
				} catch {
					/* gone */
				}
			};
			let stuck: NodeJS.Timeout | undefined;
			let timedOut = false;
			const whyStopped = () =>
				timedOut
					? new AgentError('timeout', `restic ${args[0] ?? ''} took longer than it may`)
					: new AgentError('cancelled', 'restic cancelled');
			const term = () => {
				// SIGTERM first: restic shuts down cleanly and removes its lock; SIGKILL leaves a stale one
				kill('SIGTERM');
				// one that waits for a dead disk takes neither: its place among the heavy work is given
				// back all the same, and the lock it leaves is cleared by the next run
				stuck ??= setTimeout(() => {
					kill('SIGKILL');
					log.warn(
						{ command: args[0] },
						'restic did not end when it was asked to; no longer waited for'
					);
					signal?.removeEventListener('abort', term);
					child.stdout.destroy();
					child.stderr.destroy();
					child.unref();
					reject(readFailed ?? whyStopped());
				}, RESTIC_GRACE_MS);
			};
			const timer = setTimeout(() => {
				timedOut = true;
				term();
			}, o.timeoutMs);
			signal?.addEventListener('abort', term, { once: true });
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
					term();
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
				clearTimeout(timer);
				clearTimeout(stuck);
				reject(
					new AgentError(e.code === 'ENOENT' ? 'not_found' : 'exec_failed', `restic: ${e.message}`)
				);
			});
			child.on('close', (code) => {
				clearTimeout(timer);
				clearTimeout(stuck);
				signal?.removeEventListener('abort', term);
				if (readFailed) return reject(readFailed);
				// ended by the panel's own limit: nobody cancelled anything (it ends with restic's code
				// of an interrupt). One that was done before the signal came keeps its answer
				if (timedOut && code !== 0) return reject(whyStopped());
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

function failFrom(r: RunResult, what: string): AgentError {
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
	return new AgentError(code, `${what}: ${msg}`, { exit: r.code, meaning });
}

export async function installedVersion(): Promise<string | null> {
	try {
		await access(RESTIC_BIN, constants.X_OK);
		const r = await exec(RESTIC_BIN, ['version'], { timeoutMs: 10_000 });
		return /restic (\S+)/.exec(r.stdout)?.[1] ?? null;
	} catch {
		return null;
	}
}

// ---- ops ---------------------------------------------------------------------------------------
defineOp('restic.status', async () => {
	const version = await installedVersion();
	return { installed: version !== null, version };
});

/** Downloads the pinned restic release, checks its sum and puts it in place; the version. */
export async function installRestic(ctx: Pick<OpContext, 'emit' | 'signal'>): Promise<string> {
	const machine = (await exec('uname', ['-m'])).stdout.trim();
	const file = assetFor(machine);
	const binDir = RESTIC_BIN.slice(0, RESTIC_BIN.lastIndexOf('/'));
	await mkdir(binDir, { recursive: true, mode: 0o755 });
	const tmp = `${binDir}/.${file}.part`;
	await downloadVerified(RELEASES, file, tmp, ctx, RESTIC_SUMS);
	const unpacked = `${binDir}/.restic.new`;
	await exec('sh', ['-c', `bzip2 -dc "$1" > "$2"`, 'sh', tmp, unpacked], { timeoutMs: 120_000 });
	await rm(tmp, { force: true });
	await chmod(unpacked, 0o755);
	await rename(unpacked, RESTIC_BIN);
	const version = (await installedVersion()) ?? RESTIC_VERSION;
	log.info({ version }, 'restic installed');
	return version;
}

defineOp('restic.install', async (_p, ctx: OpContext) => ({
	ok: true as const,
	version: await installRestic(ctx)
}));

/** Where a local repository lives; nulls for the others. */
async function placeOf(repo: ResticRepo) {
	if (repo.kind !== 'local') return { path: null, mount: null };
	return { path: repo.path, mount: mountOf(await mountPoints(), repo.path) };
}

defineOp('restic.open', async ({ repo }) => {
	const r = await runRestic(['cat', 'config'], { repo, foreground: true, timeoutMs: 120_000 });
	if (r.code !== 0) throw failFrom(r, 'restic cat config');
	return { ok: true as const, mount: (await placeOf(repo)).mount };
});

defineOp('restic.init', async ({ repo: wanted, ownFolder, setAside }) => {
	let repo = wanted;
	if (ownFolder && repo.kind === 'local') {
		const names = await readdir(repo.path).catch((e: NodeJS.ErrnoException) => {
			if (e.code === 'ENOENT') return [];
			throw new AgentError(
				'bad_request',
				`${wanted.kind === 'local' ? wanted.path : ''}: ${e.message}`
			);
		});
		repo = { ...repo, path: repoFolder(repo.path, names) };
	}
	const target = repo;
	// two `restic init` at once each write a key, and the config of the second one does not open
	// with the first key: the repository is lost. The panel start and the restic install both create
	// the default repository, so inits of one place wait for each other; the later one finds it ready.
	return oneAtATime(`init:${repoEnv(target).repository}`, () => initRepo(target, setAside));
});

async function initRepo(repo: ResticRepo, setAside: boolean | undefined) {
	const place = await placeOf(repo);
	// a restic init the previous agent started may still run (install and update restart the agent
	// right after the panel asked for the default repository): two inits make an unreadable repository
	const lock = initLock(repoEnv(repo).repository);
	await mkdir(RESTIC_RUN, { recursive: true, mode: 0o700 });
	const r = await runRestic(['init'], { repo, timeoutMs: 120_000, lock });
	if (r.code === 0) {
		const line = r.stdout.split('\n').find((l) => l.includes('"initialized"'));
		const id = line ? ((JSON.parse(line) as { id?: string }).id ?? null) : null;
		return { ok: true as const, id, existed: false, ...place };
	}
	if (
		/already (exists|initialized)|config file already exists/i.test(
			r.stderr + (r.exitError?.message ?? '')
		)
	) {
		// Make sure the password opens it.
		const probe = await runRestic(['cat', 'config'], { repo, timeoutMs: 60_000 });
		if (probe.code === 0) return { ok: true as const, id: null, existed: true, ...place };
		// only a password that does not fit: a repository that cannot be read stays where it is
		if (!setAside || repo.kind !== 'local' || !/wrong password|no key found/i.test(probe.stderr))
			throw failFrom(probe, 'restic cat config');
		const movedTo = `${repo.path}-old-${Date.now()}`;
		await rename(repo.path, movedTo);
		const again = await runRestic(['init'], { repo, timeoutMs: 120_000, lock });
		if (again.code !== 0) throw failFrom(again, 'restic init');
		return { ok: true as const, id: null, existed: false, ...place, movedTo };
	}
	throw failFrom(r, 'restic init');
}

/** What restic itself puts in a repository folder; `config` goes last, so a cut-off wipe can go on. */
const REPO_ENTRIES = ['snapshots', 'index', 'keys', 'locks', 'data', 'config'];

/** Deletes the repository in `path` and nothing else; the folder goes too when nothing is left. */
export async function wipeRepoFolder(
	path: string,
	remove = (p: string): Promise<unknown> => rm(p, { recursive: true, force: true })
): Promise<void> {
	if (isProtected(path)) throw new AgentError('forbidden', `${path}: protected path`);
	if (!(await stat(join(path, 'config')).catch(() => null))?.isFile())
		throw new AgentError('not_found', `${path}: no backup repository here`);
	for (const name of REPO_ENTRIES) await remove(join(path, name));
	// not empty, or the root of a disk: stays
	await rmdir(path).catch(() => undefined);
}

defineOp('restic.wipe', async ({ repo }) => {
	if (repo.kind !== 'local')
		throw new AgentError('bad_request', 'only repositories on the disks of this server');
	await assertReachable(repo);
	await wipeRepoFolder(repo.path, (p) =>
		exec('rm', ['-rf', '--', p], { timeoutMs: UNLIMITED_MS, worker: true })
	);
	return { ok: true as const, path: repo.path };
});

/** The arguments of a backup; a text to save is read from `{stdinFile}`, never put on argv. */
export function backupArgs(p: OpParams<'restic.backup'>): string[] {
	const args = ['backup', '--one-file-system', '--exclude-caches'];
	for (const t of p.tags) args.push('--tag', t);
	for (const e of p.exclude) args.push('--exclude', e);
	if (p.host) args.push('--host', p.host);
	// a text of any length (a list of a backup's parts) is read from a file, never an argument
	const command = p.stdinText !== undefined ? ['cat', '--', '{stdinFile}'] : p.stdinCommand;
	if (command) {
		args.push(
			'--stdin-from-command',
			'--stdin-filename',
			p.stdinFilename ?? 'stdin',
			'--',
			...command
		);
	} else {
		if (!p.paths.length) throw new AgentError('bad_request', 'paths or stdinCommand required');
		args.push('--', ...p.paths);
	}
	return args;
}

defineOp('restic.backup', async (p, ctx) => {
	const args = backupArgs(p);
	const warnings: string[] = [];
	let summary: Record<string, unknown> | null = null;
	const r = await runRestic(args, {
		repo: p.repo,
		envFile: p.stdinEnv,
		...(p.stdinText !== undefined ? { stdinFile: p.stdinText } : {}),
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal,
		onJson: resticProgress(ctx, { files: 'files_done', bytes: 'bytes_done' }, (j) => (summary = j)),
		onStderr: (line) => {
			if (warnings.length < 200) warnings.push(line);
			ctx.emit('log', { line });
		}
	});
	const meaning = exitMeaning(r.code);
	if (meaning !== 'ok' && meaning !== 'warning') throw failFrom(r, 'restic backup');
	const s = (summary ?? {}) as Record<string, number | string | undefined>;
	return {
		ok: true as const,
		snapshotId: typeof s.snapshot_id === 'string' ? s.snapshot_id : null,
		filesNew: Number(s.files_new ?? 0),
		filesChanged: Number(s.files_changed ?? 0),
		filesUnmodified: Number(s.files_unmodified ?? 0),
		dataAdded: Number(s.data_added ?? 0),
		totalBytesProcessed: Number(s.total_bytes_processed ?? 0),
		totalFilesProcessed: Number(s.total_files_processed ?? 0),
		durationSec: Number(s.total_duration ?? 0),
		warnings
	};
});

/**
 * Every snapshot of the filter, for retention. Review: `snapshots --latest n` is the last n of each
 * host and path, not n in all; a whole list in one answer would pass the frame limit; and a page
 * of 500 long rows could as well. Read as restic writes it, sent in pages bounded by bytes.
 */
defineOp('restic.snapshot-list', async ({ repo, tags }, ctx) => {
	let count = 0;
	const pager = new Pager<ResticSnapshot>((snapshots) => ctx.emit('progress', { snapshots }));
	await readSnapshots(repo, tags, ctx.signal, (s) => {
		count++;
		pager.add(s);
	});
	pager.flush();
	return { count };
});

/** One snapshot by id, or null when the repository has none of that id. */
defineOp('restic.snapshot', async ({ repo, id }, ctx) => {
	let found: ResticSnapshot | null = null;
	try {
		await readSnapshots(repo, [], ctx.signal, (s) => (found ??= s), [id]);
	} catch (e) {
		if (e instanceof AgentError && /no matching ID found|no snapshot matched/i.test(e.message))
			return { snapshot: null };
		throw e;
	}
	return { snapshot: found };
});

/** Every snapshot of the filter, each to `each` as restic's output streams by. */
async function readSnapshots(
	repo: ResticRepo,
	tags: readonly string[],
	signal: AbortSignal,
	each: (s: ResticSnapshot) => void,
	ids: readonly string[] = []
): Promise<void> {
	const reader = new JsonArrayReader((text) => each(toSnapshot(JSON.parse(text) as RawSnapshot)));
	// one `--tag a,b` asks for both; two `--tag` would give either
	const args = tags.length > 0 ? ['snapshots', '--tag', tags.join(',')] : ['snapshots'];
	const r = await runRestic([...args, ...ids], {
		repo,
		foreground: true,
		timeoutMs: 600_000,
		signal,
		onStdout: (c) => reader.write(c)
	});
	if (r.code !== 0) throw failFrom(r, 'restic snapshots');
	reader.end();
}

/**
 * Several servers may share a repository, each with its own rule: only the snapshots of this one
 * count (restic names them after the host, as `restic backup` does without `--host`).
 */
export const ownForget = (
	policy: Parameters<typeof forgetArgs>[0],
	host = hostname()
): string[] => ['forget', '--host', host, '--group-by', 'host,tags', ...forgetArgs(policy)];

defineOp('restic.forget', async ({ repo, policy, tags, prune, dryRun }, ctx) => {
	const args = ownForget(policy);
	if (!args.some((a) => a.startsWith('--keep')))
		throw new AgentError('bad_request', 'empty retention policy');
	for (const t of tags) args.push('--tag', t);
	if (prune) args.push('--prune', ...(await tightPrune(repo)));
	if (dryRun) args.push('--dry-run');
	let removed = 0;
	let kept = 0;
	const r = await runRestic(args, {
		repo,
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal,
		onJson: (j) => {
			const line = pruneLine(j);
			if (line) ctx.emit('log', { line });
		},
		onStderr: (line) => ctx.emit('log', { line })
	});
	// 3 is "some snapshots were not removed": not a forget that worked (audit 2026-12-23)
	if (r.code !== 0) throw failFrom(r, 'restic forget');
	// forget prints the groups as one JSON array (first non-NDJSON document)
	const first = r.stdout.split('\n').find((l) => l.startsWith('['));
	if (first) {
		try {
			for (const g of JSON.parse(first) as { keep?: unknown[]; remove?: unknown[] }[]) {
				kept += g.keep?.length ?? 0;
				removed += g.remove?.length ?? 0;
			}
		} catch {
			/* ignore */
		}
	}
	return { ok: true as const, removed, kept };
});

/**
 * A prune writes what it keeps of half-used packs again before it deletes them. Without room for that
 * on the repository's own disk it only deletes packs nothing uses: less comes free, but it ends.
 */
async function tightPrune(repo: ResticRepo): Promise<string[]> {
	if (repo.kind !== 'local') return [];
	// through an rclone mount the packs are written to the cache of the mount first, on this server
	return repackLimit(await roomsAt([repo.path, ...(repo.mount ? [REMOTE_DISK_CACHE] : [])]));
}

/**
 * How much a prune may write again, by the room of the disks it writes to: what is free above the
 * reserve of the tightest one, nothing below it. It used to be all or nothing by the room at the
 * start: with room above the reserve but less than there was to repack, the prune filled the disk
 * (audit 2026-12-23). No limit when nobody can tell the room.
 */
export function repackLimit(rooms: readonly Pick<Room, 'free' | 'total'>[]): string[] {
	if (rooms.length === 0) return [];
	const spare = Math.min(...rooms.map((r) => r.free - reserveOf(r.total)));
	return ['--max-repack-size', spare <= 0 ? '0' : `${Math.max(1, Math.floor(spare / MIB))}M`];
}

/** Whether a process named restic runs on the server (one the agent before this one started, too). */
async function resticRuns(): Promise<boolean> {
	for (const pid of await readdir('/proc').catch(() => []))
		if (/^\d+$/.test(pid)) {
			const name = await readFile(`/proc/${pid}/comm`, 'utf8').catch(() => '');
			if (name.trim() === 'restic') return true;
		}
	return false;
}

/** A cache folder nothing used for this long is of a repository that is gone or needs none. */
export const CACHE_MAX_AGE_MS = 7 * 86_400_000;

/**
 * Removes the cache of every repository that was not used for a week: restic does it itself when it
 * uses its cache, which on a server whose repositories are all on its own disks is never (they run
 * without one), so what was there stayed. Nothing while a restic runs.
 */
export async function sweepOldCaches(
	dir = RESTIC_CACHE,
	now = Date.now(),
	running: () => Promise<boolean> = resticRuns
): Promise<number> {
	const names = (await readdir(dir).catch(() => [])).filter((n) => /^[0-9a-f]{16,}$/.test(n));
	if (names.length === 0 || (await running())) return 0;
	let removed = 0;
	for (const name of names) {
		// restic touches the folder of a repository whenever it opens it
		const used = await stat(`${dir}/${name}`).then(
			(s) => s.mtimeMs,
			() => null
		);
		if (used === null || now - used < CACHE_MAX_AGE_MS) continue;
		await rm(`${dir}/${name}`, { recursive: true, force: true });
		removed++;
	}
	return removed;
}

defineOp('restic.cache', async ({ clear }) => {
	const size = async () =>
		Number(
			(
				await exec('du', ['-sb', '--', RESTIC_CACHE], { okCodes: [0, 1], timeoutMs: 120_000 })
			).stdout.split('\t')[0] ?? 0
		) || 0;
	const bytes = await size();
	if (!clear) return { bytes, cleared: false };
	if (await resticRuns())
		throw new AgentError(
			'conflict',
			'a backup, a check or a restore is running: try again after it'
		);
	for (const name of await readdir(RESTIC_CACHE).catch(() => []))
		await rm(`${RESTIC_CACHE}/${name}`, { recursive: true, force: true });
	return { bytes, cleared: true };
});

/**
 * Removes what a `check` that was killed left behind: it downloads the metadata of the repository
 * into a cache of its own (`restic-check-cache-…`) and removes it when it ends, which a kill does
 * not let it. Nothing while a restic runs: one started by the agent before this one may be a check.
 */
export async function sweepCheckCaches(
	dir = RESTIC_CACHE,
	running: () => Promise<boolean> = resticRuns
): Promise<number> {
	const left = (await readdir(dir).catch(() => [])).filter((n) =>
		n.startsWith('restic-check-cache-')
	);
	if (left.length === 0 || (await running())) return 0;
	for (const name of left) await rm(`${dir}/${name}`, { recursive: true, force: true });
	return left.length;
}

defineOp('restic.forget-snapshots', async ({ repo, snapshots, prune }, ctx) => {
	const args = snapshots.length ? ['forget', ...snapshots] : ['prune'];
	if (prune && snapshots.length) args.push('--prune');
	if (prune || !snapshots.length) args.push(...(await tightPrune(repo)));
	const r = await runRestic(args, {
		repo,
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal,
		onJson: (j) => {
			const line = pruneLine(j);
			if (line) ctx.emit('log', { line });
		},
		onStderr: (line) => ctx.emit('log', { line })
	});
	if (r.code === 0) return { ok: true as const, removed: snapshots.length };
	if (r.code !== 3 || snapshots.length === 0) throw failFrom(r, `restic ${args[0]}`);
	// restic could not remove some of them, and does not say which: the repository does
	const there = new Set<string>();
	await readSnapshots(repo, [], ctx.signal, (s) => void there.add(s.id));
	throw notForgotten(snapshots, there, r);
});

/**
 * `restic forget` ended with 3: it removed some snapshots and not others. That used to count as
 * all of them gone; the panel dropped their records while the data stayed in the repository
 * (audit 2026-12-23). The error names those still there; the panel reads the repository again
 * and keeps the record of each of them.
 */
export function notForgotten(
	asked: readonly string[],
	there: ReadonlySet<string>,
	r: Pick<RunResult, 'code' | 'stderr' | 'exitError'>
): AgentError {
	const isThere = (id: string) => [...there].some((full) => full.startsWith(id));
	const left = asked.filter(isThere);
	const why = r.stderr.trim().split('\n').pop() ?? '';
	return new AgentError(
		'exec_failed',
		left.length
			? `restic forget: ${left.length} of ${asked.length} snapshots were not removed (${left
					.map((id) => id.slice(0, 8))
					.join(', ')})${why ? `: ${why}` : ''}`
			: `restic forget: ended with a warning after the snapshots were removed${why ? `: ${why}` : ''}`,
		{ exit: r.code, left }
	);
}

/** `restic repair …` for what a check found. */
export const repairArgs = (what: 'index' | 'snapshots'): string[] =>
	what === 'index'
		? ['repair', 'index']
		: // the damaged snapshots are written again without what cannot be read, the old ones removed
			['repair', 'snapshots', '--forget'];

defineOp('restic.repair', async ({ repo, what }, ctx) => {
	const r = await runRestic(repairArgs(what), {
		repo,
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal,
		onJson: (j) => {
			const line = pruneLine(j);
			if (line) ctx.emit('log', { line });
		},
		onStderr: (line) => ctx.emit('log', { line })
	});
	const meaning = exitMeaning(r.code);
	if (meaning !== 'ok' && meaning !== 'warning') throw failFrom(r, `restic repair ${what}`);
	// repair says what it did in plain lines, with --json too
	for (const line of r.stdout.split('\n'))
		if (line && !line.startsWith('{')) ctx.emit('log', { line: line.slice(0, 2000) });
	return { ok: true as const };
});

defineOp('restic.check', async ({ repo, readDataSubset }, ctx) => {
	const args = ['check'];
	if (readDataSubset) args.push(`--read-data-subset=${readDataSubset}`);
	let summary: { num_errors?: number; suggest_prune?: boolean; suggest_repair_index?: boolean } =
		{};
	let got = false;
	const r = await runRestic(args, {
		repo,
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal,
		onJson: (j) => {
			if (j.message_type !== 'summary') return;
			summary = j;
			got = true;
		},
		onStderr: (line) => ctx.emit('log', { line })
	});
	return checkOutcome(r, got ? summary : null);
});

/**
 * What a check found, when it said so. One that ended with 1 without its summary did not look at
 * the repository at all (no room for its cache, a lock, a network that went): that used to be
 * reported as "1 error in the repository", with the true reason nowhere (audit 2026-12-23).
 */
export function checkOutcome(
	r: RunResult,
	summary: { num_errors?: number; suggest_prune?: boolean; suggest_repair_index?: boolean } | null
): { ok: true; errors: number; suggestPrune: boolean; suggestRepairIndex: boolean } {
	if (r.code !== 0 && r.code !== 1) throw failFrom(r, 'restic check');
	if (!summary) {
		if (r.code === 0)
			return { ok: true, errors: 0, suggestPrune: false, suggestRepairIndex: false };
		const e = failFrom(r, 'restic check');
		throw new AgentError(
			'exec_failed',
			`${e.message} (the check did not finish: nothing is known of the repository)`,
			{
				exit: r.code,
				unfinished: true
			}
		);
	}
	return {
		ok: true,
		errors: summary.num_errors ?? (r.code === 1 ? 1 : 0),
		suggestPrune: Boolean(summary.suggest_prune),
		suggestRepairIndex: Boolean(summary.suggest_repair_index)
	};
}

defineOp('restic.restore', async ({ repo, snapshot, target, include }, ctx) => {
	const existing = await stat(target).catch(() => null);
	if (existing && !existing.isDirectory())
		throw new AgentError('bad_request', 'target is not a directory');
	await mkdir(target, { recursive: true, mode: 0o700 });
	const args = ['restore', snapshot, '--target', target];
	for (const i of include) args.push('--include', i);
	let summary: { files_restored?: number; bytes_restored?: number } = {};
	const r = await runRestic(args, {
		repo,
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal,
		onJson: resticProgress(
			ctx,
			{ files: 'files_restored', bytes: 'bytes_restored' },
			(j) => (summary = j)
		),
		onStderr: (line) => ctx.emit('log', { line })
	});
	if (r.code !== 0) throw failFrom(r, 'restic restore');
	return {
		ok: true as const,
		filesRestored: summary.files_restored ?? 0,
		bytesRestored: summary.bytes_restored ?? 0
	};
});

defineOp('restic.dump', async ({ repo, snapshot, path, outFile }, ctx) => {
	// `dump` writes raw bytes: they go to the file, nothing of them is held here. Through the run
	// of every other restic, so it waits for a lock, keeps to the worker's share and says what
	// went wrong in the words of the others (it used to end at once on a locked repository, with
	// the exit code of a shell for an error).
	const r = await runRestic(['dump', snapshot, path], {
		repo,
		outFile,
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal
	});
	if (r.code !== 0) {
		await rm(outFile, { force: true });
		throw failFrom(r, 'restic dump');
	}
	await chmod(outFile, 0o600);
	return { ok: true as const, bytes: (await stat(outFile)).size };
});

defineOp('restic.stats', async ({ repo }) => {
	// raw-data gives the on-disk size and the snapshot count, restore-size the logical size and
	// file count. One after the other: each walk loads the index of the repository and reads the
	// trees of every snapshot, and side by side they took twice the memory for a figure on a card.
	const r = await runRestic(['stats', '--no-lock', '--mode', 'raw-data'], {
		repo,
		timeoutMs: 600_000
	});
	if (r.code !== 0) throw failFrom(r, 'restic stats');
	const files = await runRestic(['stats', '--no-lock', '--mode', 'restore-size'], {
		repo,
		timeoutMs: 600_000
	});
	const j = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('{')) ?? '{}') as {
		total_size?: number;
		total_file_count?: number;
		snapshots_count?: number;
	};
	const f =
		files.code === 0
			? (JSON.parse(files.stdout.split('\n').find((l) => l.startsWith('{')) ?? '{}') as {
					total_size?: number;
					total_file_count?: number;
				})
			: {};
	return {
		totalSize: f.total_size ?? j.total_size ?? 0,
		totalFileCount: f.total_file_count ?? 0,
		snapshotsCount: j.snapshots_count ?? 0,
		rawSize: j.total_size ?? null,
		// the second count did not come: the size above is the stored one, and is said to be so
		...(files.code === 0 ? {} : { incomplete: true })
	};
});

defineOp('restic.unlock', async ({ repo }) => {
	const r = await runRestic(['unlock'], { repo, timeoutMs: 120_000 });
	if (r.code !== 0) throw failFrom(r, 'restic unlock');
	return { ok: true as const };
});

export type { OpResult };
