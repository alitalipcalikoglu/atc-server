// Files a running app writes into its release directory: the next deploy starts from a fresh
// release, so they are lost. Found by modification time (newer than the deploy that made the
// release), grouped by folder, and made persistent on request: moved under shared/ and linked back,
// as the deploy does for the paths it is told about.
import { inAppTurn } from '#lib/server/app-turn.js';
import { basename } from 'node:path';
import { fake } from '#lib/server/fake.js';
import { eq } from 'drizzle-orm';
import { agent as defaultAgent } from '#lib/server/agent/client.js';
import { appAction, appProcesses } from '#lib/server/app-runtime.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { log } from '#lib/server/log.js';
import {
	appSharedPaths,
	currentRoot,
	getApp,
	outerPaths,
	releaseFinished,
	type AppRow
} from '#lib/server/apps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app } from '#lib/server/db/schema.js';
import { makeStepRunner, type AgentLike, type JobStep } from '#lib/server/deploy.js';
import { sharedSteps, unmovedStep } from '#lib/server/shared-paths.js';

const MAX_FILES = 2000;
/** Lines of one step that are kept: the files that are looked at and the answers of the other step. */
const MAX_LINES = MAX_FILES + 1000;
/** Anywhere in a release: what package managers, frameworks and build tools keep there on purpose. */
const SKIP_NAMES = [
	'node_modules',
	'.git',
	'.next',
	'.nuxt',
	'.output',
	'.svelte-kit',
	'.cache',
	'.turbo',
	'.vite',
	'.parcel-cache',
	'.astro',
	'package-lock.json',
	'npm-shrinkwrap.json',
	'pnpm-lock.yaml',
	'yarn.lock',
	'bun.lock',
	'bun.lockb'
];
/**
 * At the release root: build output and source. An app that rebuilds itself rewrites them, and
 * keeping them across deploys would break the next one; runtime data does not live there.
 */
const SKIP_TOP = ['build', 'dist', 'out', 'src'];

/** `find` arguments: the files under the release newer than `since`, minus the paths above. */
export function writesFindArgs(since: string): string[] {
	const tests = [
		...SKIP_NAMES.map((n) => ['-name', n]),
		...SKIP_TOP.map((n) => ['-path', `./${n}`]),
		// symlinks are the paths already kept under shared/
		['-type', 'l']
	];
	const prune = tests.flatMap((t, i) => (i ? ['-o', ...t] : t));
	return [
		'.',
		'-xdev',
		'(',
		...prune,
		')',
		'-prune',
		'-o',
		'-type',
		'f',
		'-newermt',
		since,
		'-print'
	];
}

/** SQLite keeps these beside the database: they go with it. */
const COMPANION = /-(wal|shm|journal)$/;

/**
 * A folder of the running release that the next deploy would leave behind. `unmoved`: the path is
 * on the list of kept paths, but the release holds files of its own there (it was named after the
 * release was made, or the app put a file in the link's place); no deploy starts until it is moved.
 */
export type ReleaseWrite = { path: string; files: number; unmoved?: boolean };

/**
 * New files → the folders to keep: a file's folder, merged into a parent that is itself on the
 * list; a file at the release root stands for itself.
 */
export function groupWrites(files: readonly string[]): ReleaseWrite[] {
	const counts = new Map<string, number>();
	for (const f of files) {
		const clean = f.replace(/^\.\//, '');
		if (!clean || clean.split('/').some((s) => s === '..')) continue;
		const key = clean.includes('/')
			? clean.slice(0, clean.lastIndexOf('/'))
			: clean.replace(COMPANION, '');
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const dirs = [...counts.keys()].sort((a, b) => a.length - b.length);
	const out = new Map<string, number>();
	for (const d of dirs) {
		const parent = [...out.keys()].find((p) => d.startsWith(`${p}/`));
		out.set(parent ?? d, (out.get(parent ?? d) ?? 0) + counts.get(d)!);
	}
	return [...out].map(([path, n]) => ({ path, files: n }));
}

type Deps = {
	agent?: AgentLike;
	db?: Db;
	/** pm2's stop and restart of the app. */
	action?: (row: AppRow, action: 'stop' | 'restart') => Promise<unknown>;
	/** Whether the app runs now. */
	running?: (row: AppRow) => Promise<boolean>;
};
const runsNow = (row: AppRow): Promise<boolean> =>
	appProcesses([row.id]).then((m) => m.get(row.id)?.status === 'online');

/** Apps "keep this path" stopped and still owes a start, by id. */
const owed = (db: Db): string[] => getSetting('persist_restart', db) ?? [];
const setOwed = (ids: string[], db: Db): void => void setSetting('persist_restart', ids, db);

/**
 * Starts the apps a "keep this path" stopped and did not start again because the panel ended in
 * between: the app stayed down until someone noticed (audit 2026-12-23). Called at panel start.
 */
export async function endInterruptedPersists(deps: Deps = {}): Promise<string[]> {
	const db = deps.db ?? getDb();
	const started: string[] = [];
	for (const id of owed(db)) {
		const row = getApp(id, db);
		try {
			if (row) await (deps.action ?? appAction)(row, 'restart');
			setOwed(
				owed(db).filter((x) => x !== id),
				db
			);
			if (row) started.push(id);
		} catch (err) {
			// kept: the next start of the panel tries again
			log.warn({ err, app: id }, 'an app stopped for a kept path could not be started again');
		}
	}
	return started;
}
type LogLine = { step: string; stream: string; line: string };

/** Runs read-only steps in the running release as the app's user; the lines each step wrote. */
async function ask(
	row: AppRow,
	cwd: string,
	steps: JobStep[],
	a: AgentLike
): Promise<Map<string, string[]> | null> {
	const out = new Map<string, string[]>();
	const r = await a.call(
		'job.runSteps',
		{
			lockKey: `${row.dir}:writes`,
			user: row.user,
			cwd,
			env: {},
			path: [],
			steps,
			stopOnError: true,
			output: 'all'
		},
		{
			timeoutMs: steps.reduce((sum, s) => sum + s.timeoutMs, 10_000),
			onEvent: (event, data) => {
				const l = data as LogLine;
				if (event !== 'log' || l.stream !== 'out') return;
				const lines = out.get(l.step);
				// more than is looked at is not kept (a release with a million new files)
				if (!lines) out.set(l.step, [l.line]);
				else if (lines.length < MAX_LINES) lines.push(l.line);
			}
		}
	);
	return r.ok ? out : null;
}

/** E2E: an app named "… writes" keeps its uploads in the release. */
const fakeUploads = (row: AppRow): boolean =>
	/writes/i.test(row.name) && !appSharedPaths(row).includes('uploads');
const keptLines = (lines: readonly string[] | undefined): Set<string> =>
	new Set((lines ?? []).filter((l) => l.startsWith('kept:')).map((l) => l.slice(5)));

/**
 * What the next deploy would leave behind in the running release: the folders the app wrote into
 * since it was deployed, and the kept paths it still holds files of its own for.
 */
export async function releaseWrites(row: AppRow, deps: Deps = {}): Promise<ReleaseWrite[]> {
	const db = deps.db ?? getDb();
	const since = releaseFinished(row, db);
	const cwd = currentRoot(row, db);
	if (!since || !cwd) return [];
	if (fake()) return fakeUploads(row) ? [{ path: 'uploads', files: 3 }] : [];
	const kept = appSharedPaths(row);
	const steps: JobStep[] = [
		{ name: 'writes', cmd: 'find', args: writesFindArgs(since), timeoutMs: 20_000, okCodes: [0, 1] }
	];
	if (kept.length) steps.push(unmovedStep(row.dir, kept));
	const out = await ask(row, cwd, steps, deps.agent ?? defaultAgent).catch(() => null);
	if (!out) return [];
	const groups = groupWrites((out.get('writes') ?? []).filter(Boolean).slice(0, MAX_FILES));
	const unmoved = kept.filter((p) => keptLines(out.get('unmoved')).has(p));
	// a kept path is a link and `find` does not go into it: files found under one are in a real
	// folder, and they go with the path they are under
	const under = (g: ReleaseWrite, p: string): boolean => g.path === p || g.path.startsWith(`${p}/`);
	return [
		...unmoved.map((p) => ({
			path: p,
			files: groups.filter((g) => under(g, p)).reduce((sum, g) => sum + g.files, 0),
			unmoved: true
		})),
		...groups.filter((g) => !unmoved.some((p) => under(g, p)))
	];
}

/**
 * The paths among `paths` the running release holds files of its own for: naming one of them a
 * kept path does not move those files, and no deploy starts while they are there (`sharedSteps`).
 * Nothing for an app without a release.
 */
export async function unmovedPaths(
	row: AppRow,
	paths: readonly string[],
	deps: Deps = {}
): Promise<string[]> {
	const cwd = currentRoot(row, deps.db ?? getDb());
	if (!cwd || paths.length === 0) return [];
	if (fake()) return fakeUploads(row) ? paths.filter((p) => p === 'uploads') : [];
	const out = await ask(row, cwd, [unmovedStep(row.dir, paths)], deps.agent ?? defaultAgent);
	if (!out) throw new Error('the release could not be looked at');
	const seen = keptLines(out.get('unmoved'));
	return paths.filter((p) => seen.has(p));
}

/** Keeps `path` under shared/ from now on: stop, move and link, start again. */
export const persistWrite = (row: AppRow, path: string, deps: Deps = {}): Promise<void> =>
	// from the stop to the start again nobody else has the app; read anew once its turn has come
	inAppTurn(row.id, () => persistNow(getApp(row.id, deps.db) ?? row, path, deps));

async function persistNow(row: AppRow, path: string, deps: Deps): Promise<void> {
	const db = deps.db ?? getDb();
	const paths = outerPaths([...appSharedPaths(row), path]);
	const cwd = currentRoot(row, db);
	if (!fake() && cwd) {
		const a = deps.agent ?? defaultAgent;
		const act = deps.action ?? appAction;
		// an app that was stopped before stays stopped; one that ran is owed a start from here on,
		// written down before the stop so that an end of the panel in between does not lose it
		const ran = await (deps.running ?? runsNow)(row);
		if (ran) setOwed([...new Set([...owed(db), row.id])], db);
		await act(row, 'stop');
		try {
			const run = makeStepRunner({ agent: a, user: row.user, dir: row.dir, emit: () => undefined });
			await run(
				'persist',
				sharedSteps(row.dir, cwd, [path], {
					mode: 'live',
					release: basename(row.currentRelease ?? cwd)
				})
			);
		} finally {
			if (ran) {
				await act(row, 'restart');
				setOwed(
					owed(db).filter((x) => x !== row.id),
					db
				);
			}
		}
	}
	db.update(app)
		.set({ sharedPaths: JSON.stringify(paths), updatedAt: new Date().toISOString() })
		.where(eq(app.id, row.id))
		.run();
	if (!getApp(row.id, db)) throw new Error('app vanished');
}
