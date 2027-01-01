// The operations on a backup repository, each a run of restic (restic-run.ts).
import { createHash, randomUUID } from 'node:crypto';
import {
	chmod,
	lstat,
	mkdir,
	open,
	readdir,
	realpath,
	rename,
	rm,
	rmdir,
	stat
} from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type {
	OpParams,
	OpResult,
	ResticRepo,
	ResticSnapshot
} from '../../../src/lib/shared/agent/ops.ts';
import { AgentError, UNLIMITED_MS } from '../../../src/lib/shared/agent/protocol.ts';
import { reserveOf, type Room, roomsAt } from '../../../src/lib/shared/disk-room.ts';
import { exec } from '../exec.ts';
import { endMarked, EXEC_MARK } from '../marked.ts';
import { mountOf, mountPoints, REMOTE_DISK_CACHE } from '../mounts.ts';
import { oneAtATime } from '../one-at-a-time.ts';
import { partOf, putInPlace } from '../part-file.ts';
import { isProtected, looseWay, realPathOf } from '../protected-paths.ts';
import { isSystem } from '../../../src/lib/shared/node/protected-paths.ts';
import { SENSITIVE_PATHS } from '../../../src/lib/shared/sensitive-paths.ts';
import { stalledFor, stallWatch } from '../stall.ts';
import { defineOp, type OpContext } from './registry.ts';
import { JsonArrayReader, Pager } from './restic-list.ts';
import { refusesDeleting } from './restic-depot.ts';
import {
	assertReachable,
	exitMeaning,
	failFrom,
	MIB,
	repoEnv,
	RESTIC_RUN,
	runRestic,
	type RunResult
} from './restic-run.ts';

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

/** The lock file of the inits of one repository. */
export const initLock = (repository: string): string =>
	`${RESTIC_RUN}/restic-init-${createHash('sha256').update(repository).digest('hex').slice(0, 16)}.lock`;

/** Where a local repository lives; nulls for the others. */
async function placeOf(repo: ResticRepo) {
	if (repo.kind !== 'local') return { path: null, mount: null };
	return { path: repo.path, mount: mountOf(await mountPoints(), repo.path) };
}

/** What a backup server says of deleting; asked first, so one that is away is known at once. */
const deletingAt = async (repo: ResticRepo): Promise<{ appendOnly?: boolean }> =>
	repo.kind === 'rest' ? { appendOnly: await refusesDeleting(repo) } : {};

defineOp('restic.open', async ({ repo }) => {
	const said = await deletingAt(repo);
	const r = await runRestic(['cat', 'config'], { repo, foreground: true, timeoutMs: 120_000 });
	if (r.code !== 0) throw failFrom(r, 'restic cat config');
	return { ok: true as const, mount: (await placeOf(repo)).mount, ...said };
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
	const said = await deletingAt(target);
	// two `restic init` at once each write a key, and the config of the second one does not open
	// with the first key: the repository is lost. The panel start and the restic install both create
	// the default repository, so inits of one place wait for each other; the later one finds it ready.
	return oneAtATime(`init:${repoEnv(target).repository}`, async () => ({
		...(await initRepo(target, setAside)),
		...said
	}));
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

/**
 * What lies in a folder, without the disks mounted in it: each name given to restic by itself would
 * bring along what `--one-file-system` leaves out.
 */
async function sameDisk(path: string): Promise<string[]> {
	const names = await readdir(path);
	const { dev } = await stat(path);
	const own = await Promise.all(
		names.map((name) =>
			lstat(join(path, name)).then(
				(st) => st.dev === dev,
				// gone meanwhile, or not readable: restic says so
				() => true
			)
		)
	);
	return names.filter((_, i) => own[i]);
}

/** Whether a link may be followed by root, and where to: not into the system, nor by another's will. */
async function mayFollow(path: string): Promise<string | null> {
	if (await looseWay(path))
		return 'a link that others than root can change: only the link was saved';
	const to = await realPathOf(path);
	if (isSystem(to) || SENSITIVE_PATHS.some((s) => to === s || to.startsWith(`${s}/`)))
		return 'a link into a folder of the system: only the link was saved';
	return null;
}

/**
 * The patterns of what to leave out, for the names a link is saved under: one written for the place
 * it leads to (the folder of a repository, `/mnt/big/apps/tmp`) would match nothing there.
 */
export async function excludesFor(
	links: readonly string[],
	exclude: readonly string[]
): Promise<string[]> {
	const ways = await Promise.all(links.map(async (l) => [l, await realPathOf(l)] as const));
	return exclude.flatMap((pattern) => {
		const [not, path] = pattern.startsWith('!') ? ['!', pattern.slice(1)] : ['', pattern];
		const also = ways.flatMap(([link, to]) =>
			path.startsWith(`${to}/`) ? [`${not}${link}${path.slice(to.length)}`] : []
		);
		return [pattern, ...also];
	});
}

/**
 * What restic is given for these paths. A path that is itself a link is saved as the link alone,
 * with no word of it: such a one is given by what lies in the folder it leads to, and its files are
 * in the backup under the name that was asked for. A link to a file goes as it is found: by its name
 * and by where it leads. `lost`: links that lead nowhere, to a disk that does not answer, or where
 * root must not follow. `followed`: the links given by what they lead to.
 */
export async function savedPaths(
	paths: readonly string[]
): Promise<{ paths: string[]; lost: string[]; followed: string[] }> {
	const out: string[] = [];
	const lost: string[] = [];
	const followed: string[] = [];
	for (const path of paths) {
		const link = await lstat(path).then(
			(st) => st.isSymbolicLink(),
			() => false
		);
		if (!link) {
			out.push(path);
			continue;
		}
		const refused = await mayFollow(path);
		if (refused) {
			out.push(path);
			lost.push(`${path}: ${refused}`);
			continue;
		}
		const names = await sameDisk(path).catch((e: NodeJS.ErrnoException) => {
			if (e.code === 'ENOTDIR') return null;
			// said, or a backup without what it led to would count as a good one
			lost.push(`${path}: a link that leads nowhere (${e.code ?? e.message})`);
			return [];
		});
		if (names === null) out.push(path, await realpath(path));
		else if (names.length === 0) out.push(path);
		else {
			out.push(...names.map((name) => join(path, name)));
			followed.push(path);
		}
	}
	return { paths: out, lost, followed };
}

/**
 * The newest snapshot of the same kind, for a backup restic finds none for: it goes by the paths,
 * and what lies in a folder is another list every day. Without one every file is read again.
 */
async function sameKind(p: OpParams<'restic.backup'>, signal: AbortSignal): Promise<string | null> {
	// (the mark of the backup it was part of is another one each time)
	const tags = p.tags.filter((t) => !t.startsWith('set:'));
	const host = p.host ?? hostname();
	let newest: ResticSnapshot | null = null;
	await readSnapshots(p.repo, tags, signal, (s) => {
		if (s.hostname === host && (!newest || Date.parse(s.time) > Date.parse(newest.time)))
			newest = s;
	}).catch(() => undefined);
	return (newest as ResticSnapshot | null)?.id ?? null;
}

/** The arguments of a backup; a text to save is read from `{stdinFile}`, never put on argv. */
export function backupArgs(
	p: OpParams<'restic.backup'>,
	/** The paths are in the file at `{stdinFile}`, each ended with a NUL (`savedPaths`). */
	listed = false
): string[] {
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
		if (p.parent) args.push('--parent', p.parent);
		if (listed) args.push('--files-from-raw', '{stdinFile}');
		else args.push('--', ...p.paths);
	}
	return args;
}

/** A command run in a container carries a mark, by which it is found and ended there (marked.ts). */
export function markedExec(command: string[] | undefined): { command?: string[]; mark?: string } {
	if (command?.[0] !== 'docker' || command[1] !== 'exec') return { command };
	const mark = randomUUID();
	return {
		command: ['docker', 'exec', '-e', `${EXEC_MARK}=${mark}`, ...command.slice(2)],
		mark
	};
}

defineOp('restic.backup', async (p, ctx) => {
	const { command, mark } = markedExec(p.stdinCommand);
	const { paths, lost, followed } = await savedPaths(
		p.stdinCommand || p.stdinText !== undefined ? [] : p.paths
	);
	const listed = paths.join('\0') !== p.paths.join('\0');
	const parent = p.parent ?? (listed ? await sameKind(p, ctx.signal) : null);
	const args = backupArgs(
		{
			...p,
			stdinCommand: command,
			exclude: await excludesFor(followed, p.exclude),
			...(parent ? { parent } : {})
		},
		listed && paths.length > 0
	);
	const warnings: string[] = [...lost];
	let summary: Record<string, unknown> | null = null;
	const stuck = new AbortController();
	const stalled = (): boolean => stuck.signal.aborted && !ctx.signal.aborted;
	const stall = stallWatch(p.stdinCommand && p.stallMs, () => stuck.abort());
	const progress = resticProgress(
		ctx,
		{ files: 'files_done', bytes: 'bytes_done' },
		(j) => (summary = j)
	);
	const r = await runRestic(args, {
		repo: p.repo,
		envFile: p.stdinEnv,
		...(p.stdinText !== undefined
			? { stdinFile: p.stdinText }
			: listed && paths.length > 0
				? { stdinFile: paths.map((path) => `${path}\0`).join('') }
				: {}),
		timeoutMs: UNLIMITED_MS,
		signal: AbortSignal.any([ctx.signal, stuck.signal]),
		onJson: (j) => {
			stall.seen(Number(j.bytes_done ?? 0));
			progress(j);
		},
		onStderr: (line) => {
			if (warnings.length < 200) warnings.push(line);
			ctx.emit('log', { line });
		}
	})
		.then(
			(r) => (stalled() && r.code !== 0 ? null : r),
			(e: unknown) => {
				if (stalled()) return null;
				throw e;
			}
		)
		.finally(async () => {
			stall.over();
			// ending restic ends the docker client; the dump in the container went on waiting for its
			// lock, with its transaction open in the database
			if (mark && (stuck.signal.aborted || ctx.signal.aborted))
				await endMarked(EXEC_MARK, mark).catch(() => undefined);
		});
	// (told to end, restic ends by itself with a failure of its own words)
	if (r === null) throw new AgentError('timeout', `restic backup: ${stalledFor(p.stallMs!)}`);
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
 * Every snapshot of the filter, for retention. Before: `snapshots --latest n` is the last n of each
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
 * start: with room above the reserve but less than there was to repack, the prune filled the disk.
 * No limit when nobody can tell the room.
 */
export function repackLimit(rooms: readonly Pick<Room, 'free' | 'total'>[]): string[] {
	if (rooms.length === 0) return [];
	const spare = Math.min(...rooms.map((r) => r.free - reserveOf(r.total)));
	return ['--max-repack-size', spare <= 0 ? '0' : `${Math.max(1, Math.floor(spare / MIB))}M`];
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
 * all of them gone; the panel dropped their records while the data stayed in the repository.
 * The error names those still there; the panel reads the repository again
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
 * reported as "1 error in the repository", with the true reason nowhere.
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
	const part = partOf(outFile);
	try {
		const r = await runRestic(['dump', snapshot, path], {
			repo,
			outFile: part,
			timeoutMs: UNLIMITED_MS,
			signal: ctx.signal
		});
		if (r.code !== 0) throw failFrom(r, 'restic dump');
		await chmod(part, 0o600);
		const written = await open(part, 'r');
		await written.sync().finally(() => written.close());
		const { size } = await stat(part);
		await putInPlace(part, outFile);
		return { ok: true as const, bytes: size };
	} catch (e) {
		await rm(part, { force: true });
		throw e;
	}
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
