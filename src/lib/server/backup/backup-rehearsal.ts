// A rehearsal of the restore, run with the check of a repository. The check reads packs and says
// they are whole; it does not say that what is in them can be put back. Here the newest backup of
// this server is taken as a restore would take it: its parts are looked up, the copy of the panel's
// database is read out of it and opened, every database dump is seen not to be empty, and one of
// them, another each week, is loaded into a server made for it. Without it the first restore anybody tried was the one that was needed.
import { canTry, TrialNotPossible, tryLoad } from '#lib/server/databases/trial-load.js';
import { DUMPS_DIR } from '#lib/server/databases/dumps.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { formatBytes } from '#lib/format.js';
import { reserveOf, roomAt } from '#lib/shared/disk-room.js';
import { errMessage } from '#lib/shared/error-message.js';
import { mkdirSync, rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import type { AgentLike } from '#lib/server/agent/client.js';
import { VIEW_DIR } from '#lib/server/backup/archive-use.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { partsOf, WARM_TAG } from '#lib/server/backup/backup-runs.js';
import {
	CONTENT_TAG_PREFIX,
	damagedDump,
	IMAGE_TAG,
	markedWith,
	RELEASE_TAG_PREFIX,
	STACK_TAG_PREFIX
} from '#lib/backups.js';
import { builtImage } from '#lib/shared/built-image.js';
import { serviceTag } from '#lib/server/backup/backup-docker.js';
import { PANEL_COPY } from '#lib/server/backup/backup-selection.js';
import { ownedBy } from '#lib/server/backup/backup-owner.js';
import { quickCheckAside } from '#lib/server/db/care.js';
import type { Db } from '#lib/server/db/index.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';

export type Rehearsal = {
	/** The file snapshot of the backup that was rehearsed; null when the repository has none. */
	filesId: string | null;
	/** What could not be put back, in words for the run's record; empty when all is well. */
	problems: string[];
	/** What was not tried, and why: no fault of the backup, and no proof that it can be put back. */
	untried: string[];
	/** Dumps no rehearsal can load, and why: said every week, so nobody takes them for tried. */
	left: string[];
	/** What was looked at. */
	checked: string[];
};

const short = (id: string) => id.slice(0, 8);

/**
 * `snapshots`: the list of the repository, newest first.
 */
export async function rehearse(
	repo: BackupRepo,
	snapshots: readonly ResticSnapshot[],
	{
		db,
		a,
		signal,
		emit,
		check = quickCheckAside,
		load = tryLoad,
		now = new Date()
	}: {
		db: Db;
		a: AgentLike;
		signal: AbortSignal;
		emit: (line: string) => void;
		check?: (file: string) => Promise<string[]>;
		load?: typeof tryLoad;
		now?: Date;
	}
): Promise<Rehearsal> {
	const own = ownedBy(db);
	// a backup of one stack (before a store update) is no backup of the server
	const files = snapshots.find(
		(s) =>
			own(s) &&
			s.tags.includes('files') &&
			!s.tags.includes(WARM_TAG) &&
			!s.tags.some((t) => t.startsWith(STACK_TAG_PREFIX))
	);
	if (!files) {
		emit('rehearsal: the repository has no backup of this server yet');
		return { filesId: null, problems: [], untried: [], left: [], checked: [] };
	}
	emit(`rehearsal: the backup of ${files.time} (${short(files.id)})`);
	const problems: string[] = [];
	const untried: string[] = [];
	const left: string[] = [];
	const checked: string[] = [];
	const byId = new Map(snapshots.map((s) => [s.id, s]));

	// the parts, as a restore puts them together
	const parts = partsOf(repo.id, files.id, db);
	if (parts === null) untried.push('the parts of the newest backup are not on record here');
	for (const id of parts ?? []) {
		const part = byId.get(id);
		if (!part) {
			problems.push(`part ${short(id)} of the newest backup is not in the repository`);
			continue;
		}
		// a dump is one file read from a command: an empty one is a database that was not saved
		if (part.tags.includes('db') && part.summary && part.summary.totalBytesProcessed === 0)
			problems.push(`the database dump ${short(id)} (${part.paths.join(', ')}) is empty`);
		if (damagedDump(part))
			problems.push(
				`the database dump ${short(id)} (${part.paths.join(', ')}) lost data in a repair: it is not restored`
			);
	}
	if (parts) checked.push(`${parts.size} parts`);

	// the copy of the panel's database: read out of the backup and opened
	const dir = VIEW_DIR();
	const out = `${dir}/rehearsal-${repo.id}.db`;
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	rmSync(out, { force: true });
	try {
		await a.call(
			'restic.dump',
			{ repo: repo.spec, snapshot: files.id, path: PANEL_COPY(), outFile: out },
			{ timeoutMs: UNLIMITED_MS, signal }
		);
		// the agent writes as root; the panel opens it
		await a.call('fs.chown', { path: out, user: userInfo().username, recursive: false });
		const answer = await check(out);
		if (answer.length !== 1 || answer[0] !== 'ok')
			problems.push(`the copy of the panel database does not open whole: ${answer.join('; ')}`);
		checked.push('panel database');
	} catch (e) {
		signal.throwIfAborted();
		problems.push(
			`the copy of the panel database cannot be read out of the backup: ${errMessage(e)}`
		);
	} finally {
		rmSync(out, { force: true });
		await a.call('fs.delete', { paths: [out], recursive: false }).catch(() => undefined);
	}
	const trial = { repo, a, signal, emit, now, problems, untried, left, checked };
	const held = [...(parts ?? [])].flatMap((id) => byId.get(id) ?? []);
	await rehearseDump({ ...trial, dumps: held.filter((s) => !damagedDump(s)), db, load });
	await rehearseImage(
		trial,
		held.filter((s) => s.tags.includes(IMAGE_TAG))
	);
	for (const p of [...problems, ...untried, ...left]) emit(`rehearsal: ${p}`);
	if (problems.length === 0) emit(`rehearsal: ${checked.join(', ')} can be put back`);
	return { filesId: files.id, problems, untried, left, checked };
}

/** A larger one would load the server for hours; it is left to a restore by hand. */
const PART_MAX = 2 * 1024 ** 3;
/** What a dump may grow to in the server it is loaded into, with its log. */
const GROWS = 8;

/** What every trial needs, and the lists it writes what it found into. */
type Trial = {
	repo: BackupRepo;
	a: AgentLike;
	signal: AbortSignal;
	emit: (line: string) => void;
	now: Date;
	problems: string[];
	untried: string[];
	left: string[];
	checked: string[];
};

/** One of them, another each week. */
const ofTheWeek = <T>(list: readonly T[], now: Date): T =>
	list[Math.floor(now.getTime() / (7 * 86_400_000)) % list.length];

/**
 * Reads one file out of the backup, gives it to `use` and removes it. Returns why it was not read
 * when the server has no room for it; null when `use` had it.
 */
async function withPart(
	{ repo, a, signal }: Trial,
	s: ResticSnapshot,
	grows: number,
	use: (file: string) => Promise<void>
): Promise<string | null> {
	const size = s.summary?.totalBytesProcessed ?? 0;
	if (size > PART_MAX) return `${formatBytes(size)} is more than ${formatBytes(PART_MAX)}`;
	const room = await roomAt(DUMPS_DIR()).catch(() => null);
	if (room && room.free < size * grows + 2 * reserveOf(room.total))
		return `only ${formatBytes(room.free)} are free`;
	const file = `${DUMPS_DIR()}/rehearsal-${repo.id}`;
	try {
		await a.call('fs.mkdir', { path: DUMPS_DIR() }).catch(() => undefined);
		await a.call(
			'restic.dump',
			{ repo: repo.spec, snapshot: s.id, path: s.paths[0], outFile: file },
			{ timeoutMs: UNLIMITED_MS, signal }
		);
		await use(file);
		return null;
	} catch (e) {
		signal.throwIfAborted();
		if (e instanceof TrialNotPossible || (e instanceof AgentError && e.code === 'no_space'))
			return errMessage(e);
		throw e;
	} finally {
		await a.call('fs.delete', { paths: [file], recursive: false }).catch(() => undefined);
	}
}

/**
 * Reads one saved image of the backup as a restore would before it loads it: whole, one image, and
 * the app's own. It is not loaded: its name may be the one that runs now.
 */
async function rehearseImage(trial: Trial, images: readonly ResticSnapshot[]): Promise<void> {
	if (images.length === 0) return;
	const s = ofTheWeek(
		[...images].sort((x, y) => x.tags.join().localeCompare(y.tags.join())),
		trial.now
	);
	const name = s.tags.find((t) => t.startsWith('stack:'))?.slice('stack:'.length) ?? short(s.id);
	const { problems, untried, checked, a, emit } = trial;
	try {
		const why = await withPart(trial, s, 1, async (file) => {
			emit(`rehearsal: reading the saved image of ${name}`);
			const release = markedWith(s.tags, RELEASE_TAG_PREFIX);
			const { tag, content, problem } = await a.call(
				'docker.image.saved',
				{ path: file },
				{ timeoutMs: UNLIMITED_MS, signal: trial.signal }
			);
			const other =
				tag === null ||
				!tag.startsWith(builtImage(name, '')) ||
				(release !== null && tag !== builtImage(name, release));
			const wrong = other
				? (tag ?? 'not a whole image')
				: content === null
					? problem
					: content !== (markedWith(s.tags, CONTENT_TAG_PREFIX) ?? content)
						? `${tag} is another image than the one that was saved`
						: null;
			if (wrong !== null) {
				problems.push(`the saved image of ${name} would not be loaded: ${wrong}`);
				return;
			}
			checked.push(`image of ${name} read, every layer whole`);
			await loadTrial(trial, { file, tag: tag!, name });
		});
		if (why !== null) untried.push(`the saved image of ${name} was not read: ${why}`);
	} catch (e) {
		trial.signal.throwIfAborted();
		problems.push(`the saved image of ${name} cannot be read out of the backup: ${errMessage(e)}`);
	}
}

/**
 * That a file is whole does not say that Docker takes it: loads it into the engine and has a container
 * made of it that never starts, then takes both away.
 */
async function loadTrial(
	{ a, signal, emit, problems, untried, checked }: Trial,
	{ file, tag, name }: { file: string; tag: string; name: string }
): Promise<void> {
	/** Says nothing of the backup: no Docker, no room, another processor, a name in use. */
	const notTried = (e: unknown) => {
		signal.throwIfAborted();
		untried.push(
			`the saved image of ${name} is whole, but was not loaded into Docker: ${errMessage(e)}`
		);
	};
	try {
		await a.call('docker.images', {}, { signal });
	} catch (e) {
		notTried(e);
		return;
	}
	emit(`rehearsal: loading the image of ${name} into Docker`);
	try {
		await a.call(
			'docker.image.load',
			{ path: file, tag, trial: true },
			{ timeoutMs: UNLIMITED_MS, signal }
		);
		checked.push(`image of ${name} loaded into Docker`);
	} catch (e) {
		if (e instanceof AgentError && ['exec_failed', 'bad_request'].includes(e.code))
			problems.push(`Docker does not load the saved image of ${name}: ${errMessage(e)}`);
		else notTried(e);
	}
}

/**
 * Loads one dump of the backup, another each week, as a restore would. What stands in the way of a
 * trial (no room, no memory, an engine without a load) is told and is no fault of the backup.
 */
async function rehearseDump({
	dumps,
	db,
	load,
	...trial
}: Trial & {
	dumps: readonly ResticSnapshot[];
	db: Db;
	load: typeof tryLoad;
}): Promise<void> {
	const { a, emit, now, problems, untried, left, checked } = trial;
	const known = dumps
		// an image is nothing a database server could load
		.filter((s) => !s.tags.includes(IMAGE_TAG))
		.flatMap((s) => {
			const id = s.tags.find((t) => t.startsWith('db:'))?.slice(3);
			const row = id ? getDatabase(id, db) : undefined;
			if (row && canTry(row)) return [{ s, row }];
			// a dump of a service in a stack: its server is not the panel's to make again
			const service = s.tags.find((t) => t.startsWith(serviceTag('')));
			const why = row
				? `a dump of ${row.engine} cannot be loaded into a server made for it`
				: id
					? 'the panel has no record of its database any more'
					: 'its database is a service of a stack, which the panel does not run by itself';
			// every one of a stack is called db.sql: the stack and the service tell them apart
			const stack = s.tags.find((t) => /^(stack|container):/.test(t))?.replace(/^\w+:/, '');
			const named = service && stack ? `${stack}/${service.slice(serviceTag('').length)}` : null;
			if (id || service)
				left.push(
					`the dump of ${row?.name ?? named ?? s.paths.join(', ')} (${short(s.id)}) was not loaded: ${why}`
				);
			return [];
		})
		.sort((x, y) => x.row.id.localeCompare(y.row.id));
	if (known.length === 0) return;
	const { s, row } = ofTheWeek(known, now);
	try {
		const why = await withPart(trial, s, GROWS, async (file) => {
			emit(`rehearsal: loading the dump of ${row.name} into a server made for it`);
			await load(row, file, { a, emit });
			checked.push(`database ${row.name} loaded`);
		});
		if (why !== null) untried.push(`the dump of ${row.name} was not loaded: ${why}`);
	} catch (e) {
		trial.signal.throwIfAborted();
		problems.push(`the dump of ${row.name} does not load: ${errMessage(e)}`);
	}
}
