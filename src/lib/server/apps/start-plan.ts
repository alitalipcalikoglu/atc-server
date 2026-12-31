// What pm2 runs for an app: the start file the user typed, or, when it is left empty, the entries of
// an ecosystem file found in the release (pm2's own format, one process per entry) or the
// package.json `start` script, or what the build left behind. Pure helpers are exported for tests; the resolver asks the agent.
import { storedList } from '#lib/server/platform/stored-list.js';
import { dirname, posix } from 'node:path';
import { z } from 'zod';
import { type AppRow } from '#lib/server/apps/apps.js';
import { RESERVED_ENV } from '#lib/server/apps/app-input.js';
import { planFromPhp } from '#lib/server/apps/start-php.js';
import { nodeWords } from '#lib/server/apps/node-words.js';
import { needsShell, splitArgs } from '#lib/server/platform/argv.js';

export const ECOSYSTEM_FILES = [
	'ecosystem.config.cjs',
	'ecosystem.config.js',
	'ecosystem.config.json'
] as const;
/** `instances: 'max'` cannot be resolved by the panel; this many cluster workers are started instead. */
export const MAX_INSTANCES_FALLBACK = 2;
const MAX_ENTRIES = 10;

export type StartEntry = {
	/** Process name suffix (`<pm2Name>:<name>`); the plain app name for a single-script app. */
	name: string;
	/** Relative to `cwd`; absolute only for npm and the panel's own file server. */
	script: string;
	args: string[];
	nodeArgs: string[];
	interpreter: 'node' | 'none';
	/** Relative to the release directory; null = the release directory. */
	cwd: string | null;
	instances: number;
	execMode: 'fork' | 'cluster';
	env: Record<string, string>;
	maxMemory: string | null;
	/** false: a job that exits by itself (usually with `cron`). */
	autorestart: boolean;
	/** Cron pattern that starts the process again. */
	cron: string | null;
	/** How the file wants a process that ended to be started again; absent: the panel's own way. */
	restart?: RestartWish;
	/** What of the file was not applied as written, for the deploy log. */
	notes?: string[];
};
/** Wishes of an ecosystem file about restarts, already within the bounds the server keeps. */
export type RestartWish = {
	/** First wait of a wait that grows with every crash (`exp_backoff_restart_delay`). */
	backoffMs?: number;
	/** A wait of one length (`restart_delay`). */
	delayMs?: number;
	maxRestarts?: number;
	minUptimeMs?: number;
};
/** [key in the file, field, least, most]: outside the bounds a value is moved to the nearer one. */
const RESTART_KEYS = [
	['exp_backoff_restart_delay', 'backoffMs', 100, 15_000],
	['restart_delay', 'delayMs', 100, 60_000],
	['max_restarts', 'maxRestarts', 1, 1000],
	['min_uptime', 'minUptimeMs', 1000, 3_600_000]
] as const;

/**
 * Reads the restart wishes of one entry. A repository may ask for a wait, never for none: a
 * process that crashes every few seconds and is started again at once keeps a core busy and
 * fills its log.
 */
export function restartWish(e: Record<string, unknown>): { restart: RestartWish; notes: string[] } {
	const restart: RestartWish = {};
	const notes: string[] = [];
	for (const [key, field, least, most] of RESTART_KEYS) {
		const raw = e[key];
		if (raw === undefined || raw === null) continue;
		const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? durationMs(raw) : NaN;
		if (!Number.isFinite(n)) {
			notes.push(`${key}: ${JSON.stringify(raw)} is not a number, not applied`);
			continue;
		}
		const kept = Math.min(most, Math.max(least, Math.round(n)));
		if (kept !== n) notes.push(`${key}: ${n} is outside ${least}-${most}, ${kept} is used`);
		restart[field] = kept;
	}
	return { restart, notes };
}
/** "3000", "5s", "2m", "1h" as pm2 writes durations; NaN for anything else. */
const durationMs = (text: string): number => {
	const m = /^(\d+)(ms|s|m|h)?$/.exec(text.trim());
	if (!m) return NaN;
	return Number(m[1]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[m[2] ?? 'ms']!;
};
export type StartPlan = {
	kind: 'php' | 'script' | 'command' | 'static' | 'ecosystem' | 'package' | 'build';
	/** The file the entries came from, relative to the release directory. */
	file: string | null;
	entries: StartEntry[];
	/** Started through npm or a shell, which keeps the app's process to itself: no instances. */
	single?: boolean;
};

/** The settings of the app that shape its processes, whatever it is started from. */
export type ProcessSettings = Pick<AppRow, 'instances' | 'execMode' | 'maxMemory'>;

export class StartPlanError extends Error {}

const relPath = z
	.string()
	.trim()
	.min(1)
	.max(200)
	.refine((s) => !s.startsWith('/') && !s.split('/').includes('..'), 'relative path');
const strOrList = z.union([z.string(), z.array(z.union([z.string(), z.number()]))]);
const ecosystemEntry = z
	.object({
		name: z.string().trim().min(1).max(40).optional(),
		script: relPath,
		args: strOrList.optional(),
		node_args: strOrList.optional(),
		interpreter_args: strOrList.optional(),
		interpreter: z.string().trim().optional(),
		cwd: relPath.optional(),
		instances: z.union([z.number().int(), z.string()]).optional(),
		exec_mode: z.string().optional(),
		env: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
		env_production: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
		max_memory_restart: z.union([z.string(), z.number()]).optional(),
		autorestart: z.boolean().optional(),
		cron_restart: z.union([z.string().max(100), z.literal(0)]).nullish(),
		cron: z.string().max(100).optional()
	})
	.loose();

const toList = (v: z.infer<typeof strOrList> | undefined): string[] =>
	v === undefined ? [] : typeof v === 'string' ? splitArgs(v) : v.map(String);

/** Keys the panel owns: identity comes from the unix user, PORT from the app row. */
const dropReserved = (
	env: Record<string, string | number | boolean> = {}
): Record<string, string> =>
	Object.fromEntries(
		Object.entries(env)
			.filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !RESERVED_ENV.has(k))
			.map(([k, v]) => [k, String(v)])
	);

const processName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/);
const baseName = (script: string) =>
	script
		.split('/')
		.pop()!
		.replace(/\.[cm]?[jt]s$/, '');

/** `cwd: __dirname` and `path.join(__dirname, …)` evaluate to paths inside the release: made relative. */
function insideRelease(item: unknown, releaseDir: string): unknown {
	if (!item || typeof item !== 'object') return item;
	const e: Record<string, unknown> = { ...item };
	const abs = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/');
	const cwd = abs(e.cwd)
		? posix.normalize(e.cwd)
		: posix.join(releaseDir, typeof e.cwd === 'string' ? e.cwd : '');
	if (abs(e.script)) e.script = posix.relative(cwd, e.script);
	if (abs(e.cwd)) {
		const rel = posix.relative(releaseDir, cwd);
		if (rel) e.cwd = rel;
		else delete e.cwd;
	}
	return e;
}

/** The name of entry `i` as pm2 takes it, unlike the ones before it. */
function ownName(e: z.infer<typeof ecosystemEntry>, i: number, used: Set<string>): string {
	let name = (e.name ?? baseName(e.script)).replace(/[^A-Za-z0-9_.-]+/g, '-').slice(0, 40);
	if (!processName.safeParse(name).success) name = `app${i + 1}`;
	let unique = name;
	for (let n = 2; used.has(unique); n++) unique = `${name}-${n}`;
	used.add(unique);
	return unique;
}

/** How many processes the file asks for: a number, `'max'` or less than one for "as many as fit". */
function wantedInstances(raw: number | string | undefined): number {
	const n = raw === undefined ? 1 : /^-?\d+$/.test(String(raw)) ? Number(raw) : 0;
	return n <= 0 ? MAX_INSTANCES_FALLBACK : Math.min(n, 32);
}

/** The `apps` of an ecosystem file (already evaluated to JSON) as start entries. */
export function parseEcosystem(
	raw: unknown,
	releaseDir = '/',
	/** Used where the file says nothing: its own values win. */
	settings?: ProcessSettings
): StartEntry[] {
	const list = Array.isArray(raw)
		? raw
		: ((raw as { apps?: unknown })?.apps ??
			(raw as { default?: { apps?: unknown } })?.default?.apps);
	if (!Array.isArray(list) || list.length === 0)
		throw new StartPlanError('ecosystem file has no apps');
	if (list.length > MAX_ENTRIES) throw new StartPlanError(`more than ${MAX_ENTRIES} apps`);
	const used = new Set<string>();
	return list.map((item, i) => {
		const r = ecosystemEntry.safeParse(releaseDir === '/' ? item : insideRelease(item, releaseDir));
		if (!r.success)
			throw new StartPlanError(`apps[${i}]: ${r.error.issues[0]?.message ?? 'invalid'}`);
		const e = r.data;
		const interpreter = e.interpreter ?? 'node';
		if (interpreter !== 'node' && interpreter !== 'none' && !/\/node$/.test(interpreter))
			throw new StartPlanError(`apps[${i}]: interpreter "${interpreter}" is not supported`);
		const name = ownName(e, i, used);
		const instances = wantedInstances(e.instances);
		const job = e.autorestart === false || Boolean(e.cron_restart || e.cron);
		// several entries are different things (a server, a worker): how many of each is the file's to say
		const own =
			settings && list.length === 1 && !job && e.instances === undefined && !e.exec_mode
				? settings
				: null;
		const cluster = own
			? own.execMode === 'cluster'
			: e.exec_mode === 'cluster' || e.exec_mode === 'cluster_mode';
		const mem =
			e.max_memory_restart === undefined
				? (!job && settings?.maxMemory) || null
				: String(e.max_memory_restart);
		return {
			name,
			script: e.script,
			args: toList(e.args),
			nodeArgs: [...toList(e.node_args), ...toList(e.interpreter_args)],
			interpreter: interpreter === 'none' ? 'none' : 'node',
			cwd: e.cwd ?? null,
			instances: cluster && interpreter !== 'none' ? (own?.instances ?? instances) : 1,
			execMode: cluster && interpreter !== 'none' ? 'cluster' : 'fork',
			env: { ...dropReserved(e.env), ...dropReserved(e.env_production) },
			maxMemory: mem && /^\d+[KMG]$/.test(mem) ? mem : null,
			autorestart: e.autorestart ?? true,
			cron: e.cron_restart || e.cron || null,
			...restartWish(e)
		};
	});
}

/** Every script of a package.json, in file order; [] when the file has none. Throws on invalid JSON. */
export function parsePackageScripts(text: string): { name: string; command: string }[] {
	let pkg: unknown;
	try {
		pkg = JSON.parse(text);
	} catch {
		throw new StartPlanError('package.json is not valid JSON');
	}
	const scripts = (pkg as { scripts?: unknown })?.scripts;
	if (!scripts || typeof scripts !== 'object') return [];
	return Object.entries(scripts as Record<string, unknown>)
		.filter((e): e is [string, string] => typeof e[1] === 'string' && e[0].trim() !== '')
		.map(([name, command]) => ({ name, command }));
}

/**
 * The `start` script of a package.json as argv; null when there is none. One that only npm runs as
 * it is meant is left to npm: it needs a shell (`node migrate.js && node server.js`), or a
 * `prestart` or `poststart` belongs to it.
 */
export function parsePackageStart(text: string): string[] | null {
	let pkg: unknown;
	try {
		pkg = JSON.parse(text);
	} catch {
		throw new StartPlanError('package.json is not valid JSON');
	}
	const scripts = (pkg as { scripts?: Record<string, unknown> })?.scripts;
	const start = scripts?.start;
	if (typeof start !== 'string' || !start.trim()) return null;
	if (needsShell(start) || scripts?.prestart || scripts?.poststart) return ['npm', 'start'];
	return splitArgs(start.trim());
}

/** npm's CLI entry next to a Node binary (official tarball layout). */
export const npmCli = (nodeBin: string) =>
	`${dirname(dirname(nodeBin))}/lib/node_modules/npm/bin/npm-cli.js`;

const singleEntry = {
	name: 'start',
	cwd: null,
	instances: 1,
	execMode: 'fork' as const,
	env: {},
	maxMemory: null,
	autorestart: true,
	cron: null,
	interpreter: 'node' as const
};

const shaped = (s: ProcessSettings) => ({
	instances: s.execMode === 'cluster' ? s.instances : 1,
	execMode: s.execMode ?? ('fork' as const),
	maxMemory: s.maxMemory ?? null
});

/** Servers that frameworks build: the file to run and a file that tells the output apart. */
const BUILT_SERVERS = [
	{ script: 'build/index.js', mark: 'build/handler.js' }, // SvelteKit, adapter-node
	{ script: '.output/server/index.mjs', mark: '.output/nitro.json' }, // Nuxt and others on Nitro
	{ script: 'dist/server/entry.mjs', mark: 'dist/client' } // Astro, Node adapter
];
/** Folders that static builds end up in. */
const BUILT_SITES = ['dist', 'build', 'out', '.output/public', '_site'];

/** A project without a start script is run by what its build produced: a server, else plain files. */
export async function planFromBuild(
	releaseDir: string,
	staticServer: string,
	exists: PlanAgent['exists'],
	settings: ProcessSettings = {} as ProcessSettings
): Promise<StartPlan | null> {
	const has = (file: string) => exists(`${releaseDir}/${file}`);
	for (const { script, mark } of BUILT_SERVERS)
		if ((await has(script)) && (await has(mark)))
			return {
				kind: 'build',
				file: script,
				entries: [{ ...singleEntry, ...shaped(settings), script, args: [], nodeArgs: [] }]
			};
	for (const dir of BUILT_SITES)
		if (await has(`${dir}/index.html`))
			return {
				kind: 'build',
				file: `${dir}/index.html`,
				entries: [
					{ ...singleEntry, ...shaped(settings), script: staticServer, args: [dir], nodeArgs: [] }
				]
			};
	return null;
}

/** `node [flags] script [args]` runs the script directly; anything else runs through `npm start`. */
export function entryFromStart(
	argv: string[],
	nodeBin: string,
	settings: ProcessSettings = {} as ProcessSettings
): StartEntry {
	if (argv[0] === 'node') {
		const { nodeArgs, script, args } = nodeWords(argv.slice(1));
		if (script && relPath.safeParse(script).success)
			return { ...singleEntry, ...shaped(settings), script, args, nodeArgs };
	}
	return {
		...singleEntry,
		maxMemory: settings.maxMemory ?? null,
		script: npmCli(nodeBin),
		args: ['start'],
		nodeArgs: []
	};
}

/** The plan for an app whose start file is set: one process, as before. */
export function planFromRow(
	row: Pick<AppRow, 'script' | 'args' | 'instances' | 'execMode' | 'maxMemory'>
): StartPlan | null {
	if (!row.script) return null;
	return {
		kind: 'script',
		file: null,
		entries: [
			{
				name: 'app',
				script: row.script,
				// a damaged list stops the start: without its arguments the app would run as something else
				args: storedList(row.args, (err) => {
					throw new Error('the arguments of the app cannot be read', { cause: err });
				}),
				nodeArgs: [],
				interpreter: 'node',
				cwd: null,
				instances: row.instances,
				execMode: row.execMode,
				env: {},
				maxMemory: row.maxMemory,
				autorestart: true,
				cron: null
			}
		]
	};
}

/** Inline program that prints an ecosystem file's apps as JSON (run as the app user, as a job step). */
export const INSPECT_SCRIPT =
	'const c=require(process.argv[1]);const a=Array.isArray(c)?c:(c&&c.apps)||(c&&c.default&&c.default.apps)||[];process.stdout.write(JSON.stringify(a))';

export const INSPECT_STEP = 'inspect';
export function inspectStep(file: string) {
	return {
		name: INSPECT_STEP,
		cmd: 'node',
		// a file made persistent is a link into shared/: evaluated through the link, its __dirname is
		// the release (where its paths point), not shared/
		args: ['--preserve-symlinks', '--preserve-symlinks-main', '-e', INSPECT_SCRIPT, file],
		timeoutMs: 30_000,
		okCodes: [0]
	};
}

export type PlanAgent = {
	/** Whether the file exists in the release. */
	exists: (path: string) => Promise<boolean>;
	/** The file's text. */
	read: (path: string) => Promise<string>;
	/** Runs the inspect step in the release directory; resolves with its stdout. */
	inspect: (file: string) => Promise<string | null>;
};

export type StartSettings = Pick<
	AppRow,
	'script' | 'args' | 'instances' | 'execMode' | 'maxMemory'
> &
	Partial<Pick<AppRow, 'startCommand' | 'staticDir' | 'php' | 'dir'>>;

/** Resolves the plan for a release: the row's folder, command or script, else an ecosystem file, else `npm start`, else the build. */
export async function resolveStartPlan(
	row: StartSettings,
	releaseDir: string,
	nodeBin: string,
	agent: PlanAgent,
	staticServer: string
): Promise<StartPlan> {
	const php = await planFromPhp(row, releaseDir, agent.exists);
	if (php) return php;
	if (row.staticDir) {
		if (!(await agent.exists(`${releaseDir}/${row.staticDir}`)))
			throw new StartPlanError(
				`folder "${row.staticDir}" is not in the release: check the folder to publish in the app settings and the build step`
			);
		return {
			kind: 'static',
			file: row.staticDir,
			entries: [
				{
					...singleEntry,
					...shaped(row),
					script: staticServer,
					args: [row.staticDir],
					nodeArgs: []
				}
			]
		};
	}
	if (row.startCommand)
		return {
			kind: 'command',
			file: null,
			entries: [
				{
					...singleEntry,
					maxMemory: row.maxMemory,
					script: '/bin/bash',
					interpreter: 'none',
					args: ['-c', row.startCommand],
					nodeArgs: []
				}
			],
			single: true
		};
	const own = planFromRow(row);
	if (own) return own;
	for (const file of ECOSYSTEM_FILES) {
		if (!(await agent.exists(`${releaseDir}/${file}`))) continue;
		const out = await agent.inspect(`${releaseDir}/${file}`);
		let json: unknown;
		try {
			json = JSON.parse(out ?? '');
		} catch {
			throw new StartPlanError(`${file} could not be evaluated`);
		}
		return { kind: 'ecosystem', file, entries: parseEcosystem(json, releaseDir, row) };
	}
	if (await agent.exists(`${releaseDir}/package.json`)) {
		const argv = parsePackageStart(await agent.read(`${releaseDir}/package.json`));
		if (argv) {
			const entry = entryFromStart(argv, nodeBin, row);
			return {
				kind: 'package',
				file: 'package.json',
				entries: [entry],
				single: entry.script === npmCli(nodeBin)
			};
		}
	}
	const built = await planFromBuild(releaseDir, staticServer, agent.exists, row);
	if (built) return built;
	throw new StartPlanError(
		'nothing to start: choose how it starts in the app settings or add ecosystem.config.cjs or a package.json start script; the build left no server or index.html either'
	);
}

/** pm2 process names of a plan: `<base>` for a single script, `<base>:<entry>` for ecosystem entries. */
export function processNames(base: string, plan: StartPlan): string[] {
	return plan.kind === 'ecosystem' ? plan.entries.map((e) => `${base}:${e.name}`) : [base];
}
