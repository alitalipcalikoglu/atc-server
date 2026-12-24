// restic through the pinned official binary (/opt/atc-server/bin/restic). Secrets never touch argv:
// the repository password goes to a root-only tmp file (RESTIC_PASSWORD_FILE) and cloud keys into the
// child's environment. Output is `--json` NDJSON; exit codes follow restic's table (3 = warning).
// Research: docs/research/restic.md.
import { lacking } from '../../../src/lib/shared/disk-room.ts';
import { hostname } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import {
	access,
	chmod,
	mkdir,
	readdir,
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
import { isProtected } from './fs.ts';
import { mountOf, mountPoints } from '../mounts.ts';
import { asWorker, workerCpus } from '../worker.ts';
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

async function runRestic(args: string[], o: RunOptions): Promise<RunResult> {
	await assertReachable(o.repo);
	const { repository, env, args: repoArgs } = repoEnv(o.repo);
	const dir = `${RESTIC_RUN}/restic-${randomBytes(6).toString('hex')}`;
	await mkdir(dir, { recursive: true, mode: 0o700 });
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
	try {
		return await new Promise<RunResult>((resolve, reject) => {
			const all = [
				'--json',
				// a page must not wait for a backup or a cleanup that holds the lock
				...(o.foreground ? ['--no-lock'] : ['--retry-lock', '5m']),
				...repoArgs,
				...passwordArgs(o.repo.password),
				...args
			];
			const plain = o.foreground ? { cmd: RESTIC_BIN, args: all } : asWorker(RESTIC_BIN, all);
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
					GOMAXPROCS: String(workerCpus()),
					RESTIC_READ_CONCURRENCY: '1',
					...env
				},
				stdio: ['ignore', 'pipe', 'pipe'],
				detached: true
			});
			let stdout = '';
			let stderr = '';
			let exitError: RunResult['exitError'] = null;
			const term = () => {
				// SIGTERM only: restic shuts down cleanly and removes its lock; SIGKILL leaves a stale lock.
				if (child.pid) {
					try {
						process.kill(-child.pid, 'SIGTERM');
					} catch {
						/* gone */
					}
				}
			};
			const timer = setTimeout(term, o.timeoutMs);
			o.signal?.addEventListener('abort', term, { once: true });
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
				reject(
					new AgentError(e.code === 'ENOENT' ? 'not_found' : 'exec_failed', `restic: ${e.message}`)
				);
			});
			child.on('close', (code) => {
				clearTimeout(timer);
				o.signal?.removeEventListener('abort', term);
				if (readFailed) return reject(readFailed);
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
	let lastPct = -1;
	const r = await runRestic(args, {
		repo: p.repo,
		envFile: p.stdinEnv,
		...(p.stdinText !== undefined ? { stdinFile: p.stdinText } : {}),
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal,
		onJson: (j) => {
			if (j.message_type === 'status') {
				const pct = Math.floor(Number(j.percent_done ?? 0) * 100);
				if (pct !== lastPct) {
					lastPct = pct;
					ctx.emit('progress', {
						percent: pct,
						filesDone: j.files_done ?? 0,
						bytesDone: j.bytes_done ?? 0,
						totalBytes: j.total_bytes ?? 0
					});
				}
			} else if (j.message_type === 'summary') summary = j;
		},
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

/** Snapshots in a list event, at most: a frame between agent and panel stays far below its limit. */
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
	const meaning = exitMeaning(r.code);
	if (meaning !== 'ok' && meaning !== 'warning') throw failFrom(r, 'restic forget');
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
	if (repo.kind !== 'local' || !(await lacking([repo.path]))) return [];
	return ['--max-repack-size', '0'];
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
	const meaning = exitMeaning(r.code);
	if (meaning !== 'ok' && meaning !== 'warning') throw failFrom(r, 'restic forget');
	return { ok: true as const, removed: snapshots.length };
});

defineOp('restic.check', async ({ repo, readDataSubset }, ctx) => {
	const args = ['check'];
	if (readDataSubset) args.push(`--read-data-subset=${readDataSubset}`);
	let summary: { num_errors?: number; suggest_prune?: boolean; suggest_repair_index?: boolean } =
		{};
	const r = await runRestic(args, {
		repo,
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal,
		onJson: (j) => {
			if (j.message_type === 'summary') summary = j;
		},
		onStderr: (line) => ctx.emit('log', { line })
	});
	if (r.code !== 0 && r.code !== 1) throw failFrom(r, 'restic check');
	return {
		ok: true as const,
		errors: summary.num_errors ?? (r.code === 1 ? 1 : 0),
		suggestPrune: Boolean(summary.suggest_prune),
		suggestRepairIndex: Boolean(summary.suggest_repair_index)
	};
});

defineOp('restic.restore', async ({ repo, snapshot, target, include }, ctx) => {
	const existing = await stat(target).catch(() => null);
	if (existing && !existing.isDirectory())
		throw new AgentError('bad_request', 'target is not a directory');
	await mkdir(target, { recursive: true, mode: 0o700 });
	const args = ['restore', snapshot, '--target', target];
	for (const i of include) args.push('--include', i);
	let summary: { files_restored?: number; bytes_restored?: number } = {};
	let lastPct = -1;
	const r = await runRestic(args, {
		repo,
		timeoutMs: UNLIMITED_MS,
		signal: ctx.signal,
		onJson: (j) => {
			if (j.message_type === 'status') {
				const pct = Math.floor(Number(j.percent_done ?? 0) * 100);
				if (pct !== lastPct) {
					lastPct = pct;
					ctx.emit('progress', {
						percent: pct,
						filesDone: j.files_restored ?? 0,
						bytesDone: j.bytes_restored ?? 0,
						totalBytes: j.total_bytes ?? 0
					});
				}
			} else if (j.message_type === 'summary') summary = j;
		},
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
	await assertReachable(repo);
	// `dump` writes raw bytes to stdout: run it through a shell redirect so nothing is buffered here.
	const { repository, env, args: repoArgs } = repoEnv(repo);
	const dir = `${RESTIC_RUN}/restic-${randomBytes(6).toString('hex')}`;
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const pwEnv = await passwordEnv(dir, repo.password);
	try {
		await exec(
			'sh',
			[
				'-c',
				'exec "$0" "$@" > "$OUT"',
				RESTIC_BIN,
				...repoArgs,
				...passwordArgs(repo.password),
				'dump',
				snapshot,
				path
			],
			{
				timeoutMs: UNLIMITED_MS,
				signal: ctx.signal,
				worker: true,
				env: {
					RESTIC_REPOSITORY: repository,
					...pwEnv,
					RESTIC_CACHE_DIR: RESTIC_CACHE,
					OUT: outFile,
					...env
				}
			}
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
	await chmod(outFile, 0o600);
	return { ok: true as const, bytes: (await stat(outFile)).size };
});

defineOp('restic.stats', async ({ repo }) => {
	// raw-data gives the on-disk size and the snapshot count, restore-size the logical size and
	// file count; the two walks run side by side
	const [r, files] = await Promise.all([
		runRestic(['stats', '--no-lock', '--mode', 'raw-data'], { repo, timeoutMs: 600_000 }),
		runRestic(['stats', '--no-lock', '--mode', 'restore-size'], { repo, timeoutMs: 600_000 })
	]);
	if (r.code !== 0) throw failFrom(r, 'restic stats');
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
		rawSize: j.total_size ?? null
	};
});

defineOp('restic.unlock', async ({ repo }) => {
	const r = await runRestic(['unlock'], { repo, timeoutMs: 120_000 });
	if (r.code !== 0) throw failFrom(r, 'restic unlock');
	return { ok: true as const };
});

export type { OpResult };
