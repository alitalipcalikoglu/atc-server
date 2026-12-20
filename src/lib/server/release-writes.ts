// Files a running app writes into its release directory: the next deploy starts from a fresh
// release, so they are lost. Found by modification time (newer than the deploy that made the
// release), grouped by folder, and made persistent on request: moved under shared/ and linked back,
// as the deploy does for the paths it is told about.
import { and, desc, eq } from 'drizzle-orm';
import { agent as defaultAgent } from '#lib/server/agent/client.js';
import { appAction } from '#lib/server/app-runtime.js';
import { appSharedPaths, currentRoot, getApp, type AppRow } from '#lib/server/apps.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { app, deploy } from '#lib/server/db/schema.js';
import { makeStepRunner, sharedSteps, type AgentLike } from '#lib/server/deploy.js';

const MAX_FILES = 2000;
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

export type ReleaseWrite = { path: string; files: number };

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

/** When the deploy that made `release` ended; null for a release no deploy recorded. */
function releaseFinished(row: AppRow, db: Db): string | null {
	if (!row.currentRelease) return null;
	return (
		db
			.select({ at: deploy.finishedAt })
			.from(deploy)
			.where(
				and(
					eq(deploy.targetId, row.id),
					eq(deploy.targetKind, 'app'),
					eq(deploy.releaseDir, row.currentRelease)
				)
			)
			.orderBy(desc(deploy.id))
			.limit(1)
			.get()?.at ?? null
	);
}

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

/** What the running app wrote into its current release since it was deployed. */
export async function releaseWrites(
	row: AppRow,
	deps: { agent?: AgentLike; db?: Db } = {}
): Promise<ReleaseWrite[]> {
	const db = deps.db ?? getDb();
	const since = releaseFinished(row, db);
	const cwd = currentRoot(row, db);
	if (!since || !cwd) return [];
	const kept = new Set(appSharedPaths(row));
	if (fake())
		// E2E: an app named "… writes" keeps its uploads in the release
		return /writes/i.test(row.name) && !kept.has('uploads') ? [{ path: 'uploads', files: 3 }] : [];
	let out = '';
	const r = await (deps.agent ?? defaultAgent)
		.call(
			'job.runSteps',
			{
				lockKey: `${row.dir}:writes`,
				user: row.user,
				cwd,
				env: {},
				path: [],
				steps: [
					{
						name: 'writes',
						cmd: 'find',
						args: writesFindArgs(since),
						timeoutMs: 20_000,
						okCodes: [0, 1]
					}
				],
				stopOnError: true
			},
			{
				timeoutMs: 30_000,
				onEvent: (event, data) => {
					const l = data as { stream: string; line: string };
					if (event === 'log' && l.stream === 'out') out += `${l.line}\n`;
				}
			}
		)
		.catch(() => null);
	if (!r?.ok) return [];
	const files = out.split('\n').filter(Boolean).slice(0, MAX_FILES);
	return groupWrites(files).filter((w) => !kept.has(w.path));
}

/** Keeps `path` under shared/ from now on: stop, move and link, start again. */
export async function persistWrite(
	row: AppRow,
	path: string,
	deps: { agent?: AgentLike; db?: Db } = {}
): Promise<void> {
	const db = deps.db ?? getDb();
	const paths = [...new Set([...appSharedPaths(row), path])];
	const cwd = currentRoot(row, db);
	if (!fake() && cwd) {
		const a = deps.agent ?? defaultAgent;
		await appAction(row, 'stop');
		try {
			const run = makeStepRunner({ agent: a, user: row.user, dir: row.dir, emit: () => undefined });
			await run('persist', sharedSteps(row.dir, cwd, [path]));
		} finally {
			await appAction(row, 'restart');
		}
	}
	db.update(app)
		.set({ sharedPaths: JSON.stringify(paths), updatedAt: new Date().toISOString() })
		.where(eq(app.id, row.id))
		.run();
	if (!getApp(row.id, db)) throw new Error('app vanished');
}
