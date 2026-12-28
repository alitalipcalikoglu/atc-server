// Pure helpers for the apps UI: process status, form values, argument lists and recipe editing.
import type { Tone } from '#lib/components/app/tone.js';
import { PHP_DEFAULT } from '#lib/shared/php.js';

export type ProcessSummary = {
	status: string;
	pid: number | null;
	uptimeMs: number | null;
	restarts: number;
	memoryBytes: number;
	cpuPct: number;
	execMode: string;
	instances: number;
	/** Absolute path of the Node binary the process runs on. */
	interpreter: string | null;
};

/** What the badge says; `none` is an app that was never deployed, `unknown` a failed pm2 query. */
export type StatusKey =
	'online' | 'starting' | 'stopping' | 'stopped' | 'errored' | 'none' | 'unknown';

export function statusKey(process: Pick<ProcessSummary, 'status'> | null | undefined): StatusKey {
	if (process === undefined) return 'unknown';
	if (process === null) return 'none';
	switch (process.status) {
		case 'online':
			return 'online';
		case 'launching':
		case 'waiting restart':
			return 'starting';
		case 'stopping':
			return 'stopping';
		case 'stopped':
			return 'stopped';
		default:
			return 'errored';
	}
}

const tones: Record<StatusKey, Tone> = {
	online: 'ok',
	starting: 'info',
	stopping: 'warn',
	stopped: 'muted',
	errored: 'err',
	none: 'muted',
	unknown: 'muted'
};
export const statusTone = (key: StatusKey): Tone => tones[key];

/** Whether the process can be restarted (it exists); a never-deployed app has nothing to start. */
export const canControl = (key: StatusKey): boolean => key !== 'none' && key !== 'unknown';

/** Reload (zero downtime) only makes sense with several cluster instances. */
export const canReload = (app: { execMode: string; instances: number }): boolean =>
	app.execMode === 'cluster' && app.instances > 1;

/** Argument list shown on one line; words with spaces or quotes are quoted so the line splits back. */
export function joinArgs(args: readonly string[]): string {
	return args
		.map((a) =>
			a === '' || /[\s"'\\]/.test(a) ? `"${a.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : a
		)
		.join(' ');
}

export type CommitState = 'unknown' | 'current' | 'behind' | 'never';

/** Remote head against the commit of the last successful deploy. */
export function commitState(remote: string | null, deployed: string | null): CommitState {
	if (!remote) return 'unknown';
	if (!deployed) return 'never';
	return remote === deployed ? 'current' : 'behind';
}

/** Number of apps that run on each installed Node version. */
export function runtimeUsage(
	apps: readonly { nodeVersion: string | null }[]
): Record<string, number> {
	const out: Record<string, number> = {};
	for (const a of apps) if (a.nodeVersion) out[a.nodeVersion] = (out[a.nodeVersion] ?? 0) + 1;
	return out;
}

/** How an app is deployed: its steps and what goes around them. */
export type RecipeView = {
	/** Of the list and the start: see `FormSubmit`. */
	revision: string;
	steps: readonly { name: string; command: string; timeoutMs: number; enabled?: boolean }[];
	/** The deploy ends by starting the new release (the fixed last step). */
	start: boolean;
	/** What the last successful deploy started (`package.json`, `ecosystem.config.cjs (web)`…). */
	startedWith: string | null;
	/** It runs on PHP: what is started is always the same. */
	php: boolean;
	/** The app's databases are saved before the steps run. */
	backupBefore: boolean;
	/** Steps of the list that change a database. */
	dbSteps: readonly string[];
	/** The new release is checked beside the live one before the visitors get it. */
	zeroDowntime: boolean;
	/** The app has a health check: without one `zeroDowntime` does nothing. */
	healthChecked: boolean;
};

export type RecipeDraft = {
	id: number;
	name: string;
	command: string;
	timeoutMs: number;
	enabled: boolean;
};

/** Moves the step at `index` by `delta` places (clamped); returns a new list. */
export function moveStep<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
	const to = index + delta;
	if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
	const out = [...list];
	[out[index], out[to]] = [out[to], out[index]];
	return out;
}

/** Where an app's or site's files come from, as the deploy cards show it. */
export type DeploySource =
	| {
			kind: 'git';
			url: string;
			branch: string;
			publicKey: string;
			/** `owner/name` when the repository was picked from an account. */
			repo?: string | null;
			accountId?: string | null;
			submodules?: boolean;
			/** Page of the repository on the account's server. */
			webUrl?: string | null;
			/** Folder of the repository a site publishes; empty = all of it. */
			folder?: string;
	  }
	| { kind: 'archive' }
	| null;

/**
 * What the source card says for an app or site that has no repository: "deployed from an archive"
 * only once a release went live; before the first deploy, nothing was deployed from anywhere.
 */
export const archiveSource = (deployed: boolean): DeploySource =>
	deployed ? { kind: 'archive' } : null;

export type ProcessRow = ProcessSummary & { name: string };

export type AppSummary = {
	id: string;
	name: string;
	port: number;
	user: string;
	dir: string;
	nodeVersion: string | null;
	/** "8.5" for an app that runs on PHP. */
	phpVersion: string | null;
	execMode: string;
	instances: number;
	/** Set while the app still counts an answer of 404 as healthy (the list shows it). */
	health?: HealthNote | null;
	process: ProcessSummary | null | undefined;
};

export type ActiveApp =
	| null
	| { kind: 'create' }
	| { kind: 'restart' | 'reload' | 'stop' | 'start' | 'delete'; app: AppSummary };

/** How an app is started: found by itself, a file, a command, or a folder served as it is. */
export const START_MODES = ['auto', 'script', 'command', 'static'] as const;
export type StartMode = (typeof START_MODES)[number];

/** What a PHP app may be given: the number a new one starts with, and the bounds. */
export const PHP_VALUES = {
	memory: { value: 256, min: 32, max: 8192 },
	upload: { value: 64, min: 1, max: 4096 },
	seconds: { value: 60, min: 5, max: 3600 },
	children: { value: 5, min: 1, max: 100 }
} as const;
/** What the database field of a new WordPress says for one of its own; no id begins like this. */
export const NEW_DATABASE = ':new';
/** The settings of a PHP app as the form shows them; the defaults for an app on Node. */
export const phpValues = (
	php: ({ version: string; dir: string } & Record<keyof typeof PHP_VALUES, number>) | null
): PhpFormValues => ({
	runtime: php ? 'php' : 'node',
	phpVersion: php?.version ?? PHP_DEFAULT,
	phpDir: php?.dir ?? '',
	phpMemory: String(php?.memory ?? PHP_VALUES.memory.value),
	phpUpload: String(php?.upload ?? PHP_VALUES.upload.value),
	phpSeconds: String(php?.seconds ?? PHP_VALUES.seconds.value),
	phpChildren: String(php?.children ?? PHP_VALUES.children.value),
	wpDatabase: NEW_DATABASE,
	wpUser: 'admin',
	wpEmail: '',
	wpPassword: '',
	wpConfirm: ''
});
type PhpFormValues = Pick<
	AppValues,
	| 'runtime'
	| 'phpVersion'
	| 'phpDir'
	| 'phpMemory'
	| 'phpUpload'
	| 'phpSeconds'
	| 'phpChildren'
	| 'wpDatabase'
	| 'wpUser'
	| 'wpEmail'
	| 'wpPassword'
	| 'wpConfirm'
>;

/** The saved settings as the form shows them. */
export const startValues = (row: {
	script: string;
	startCommand: string;
	staticDir: string;
}): Pick<AppValues, 'startMode' | 'startCommand' | 'staticDir'> => ({
	startMode: row.staticDir
		? 'static'
		: row.startCommand
			? 'command'
			: row.script
				? 'script'
				: 'auto',
	startCommand: row.startCommand,
	staticDir: row.staticDir
});

/** Where the files come from, as the forms ask for it (SourceFields.svelte). */
export type SourceValues = {
	sourceKind: 'git' | 'account' | 'archive';
	url: string;
	branch: string;
	accountId: string;
	repo: string;
	/** Private submodules are read with the account too. */
	submodules: boolean;
};
export const emptySourceValues = (): SourceValues => ({
	sourceKind: 'git',
	url: '',
	branch: 'main',
	accountId: '',
	repo: '',
	submodules: false
});
export const sourceValues = (source: DeploySource): SourceValues =>
	source?.kind !== 'git'
		? emptySourceValues()
		: {
				sourceKind: source.accountId ? 'account' : 'git',
				url: source.accountId ? '' : source.url,
				branch: source.branch,
				accountId: source.accountId ?? '',
				repo: source.repo ?? '',
				submodules: source.submodules === true
			};

export type AppValues = SourceValues & {
	name: string;
	runtime: 'node' | 'php' | 'wordpress';
	phpVersion: string;
	/** The folder visitors reach; empty = the app's folder. */
	phpDir: string;
	phpMemory: string;
	phpUpload: string;
	phpSeconds: string;
	phpChildren: string;
	/** Asked for a new WordPress only: its database (or `NEW_DATABASE`) and its administrator. */
	wpDatabase: string;
	wpUser: string;
	wpEmail: string;
	wpPassword: string;
	wpConfirm: string;
	/** Folder of the repository the app lives in; empty = its top. */
	rootDir: string;
	startMode: StartMode;
	startCommand: string;
	staticDir: string;
	script: string;
	args: string;
	nodeVersion: string;
	instances: string;
	execMode: 'fork' | 'cluster';
	healthPath: string;
	healthTimeoutSec: string;
	healthStatuses: string;
	maxMemoryMb: string;
	/** Disk limit as typed, in `diskLimitUnit`; empty = none. */
	diskLimit: string;
	diskLimitUnit: 'MB' | 'GB';
	/** One release-relative path per line. */
	sharedPaths: string;
	/** Create form: KEY="value" lines taken from the repository's example file. */
	env?: string;
};

export const emptyAppValues = (): AppValues => ({
	name: '',
	...emptySourceValues(),
	...phpValues(null),
	rootDir: '',
	startMode: 'auto',
	startCommand: '',
	staticDir: '',
	script: '',
	args: '',
	nodeVersion: '',
	instances: '1',
	execMode: 'fork',
	healthPath: '/',
	healthTimeoutSec: '30',
	healthStatuses: HEALTH_STATUSES_DEFAULT,
	maxMemoryMb: '',
	diskLimit: '',
	diskLimitUnit: 'GB',
	sharedPaths: '',
	env: ''
});

/** `512M` -> `512`; other units are shown in whole megabytes. */
export function memoryToMb(max: string | null): string {
	const m = /^(\d+)([KMG])$/.exec(max ?? '');
	if (!m) return '';
	const n = Number(m[1]);
	return String(m[2] === 'G' ? n * 1024 : m[2] === 'K' ? Math.max(1, Math.round(n / 1024)) : n);
}

/** A stored disk limit (MiB) as the form shows it: whole gigabytes in GB, anything else in MB. */
export function diskLimitValue(mb: number | null): {
	diskLimit: string;
	diskLimitUnit: 'MB' | 'GB';
} {
	if (!mb) return { diskLimit: '', diskLimitUnit: 'GB' };
	return mb % 1024 === 0
		? { diskLimit: String(mb / 1024), diskLimitUnit: 'GB' }
		: { diskLimit: String(mb), diskLimitUnit: 'MB' };
}

/** What the form posts → MiB; null for an empty field, NaN for something that is no number. */
export function diskLimitMb(value: string | number | null, unit: string): number | null {
	// a number input bound in the browser holds a number (or null when emptied)
	const v = String(value ?? '').trim();
	if (!v) return null;
	if (!/^\d+$/.test(v)) return NaN;
	return Number(v) * (unit === 'MB' ? 1 : 1024);
}

/** The two NODE_ENV values offered as presets; anything else is a custom value. */
export const NODE_ENV_PRESETS = ['production', 'development'] as const;

/** The actor of deploys a git push started (`src/lib/server/apps/deploy-hooks.ts`). */
export const AUTO_DEPLOY_ACTOR = 'auto-deploy';

/** Variables pm2 itself puts into a process's environment (its own bookkeeping, not the app's). */
const PM2_OWN = new Set([
	'NODE_APP_INSTANCE',
	'NODE_CHANNEL_FD',
	'NODE_CHANNEL_SERIALIZATION_MODE',
	'PM2_HOME',
	'PM2_JSON_PROCESSING',
	'PM2_USAGE'
]);
/** pm2 copies its process settings (`pm_id`, `exec_mode`, the process name…) as lower-case names. */
export const isPm2Variable = (key: string): boolean => PM2_OWN.has(key) || /[a-z:]/.test(key);

/** The answers a new app's health check counts as healthy. */
export const HEALTH_STATUSES_DEFAULT = '200-399';

/**
 * `200-399`, `200,204,301-302`: the HTTP status codes a health check accepts, as ranges; null when
 * the text is not such a list (codes 100-599, a range low to high).
 */
export function parseStatusList(text: string): [number, number][] | null {
	const parts = text.split(',').map((p) => p.trim());
	if (!parts.length || parts.length > 20) return null;
	const out: [number, number][] = [];
	for (const part of parts) {
		const m = /^(\d{3})(?:\s*-\s*(\d{3}))?$/.exec(part);
		if (!m) return null;
		const lo = Number(m[1]);
		const hi = Number(m[2] ?? m[1]);
		if (lo < 100 || hi > 599 || lo > hi) return null;
		out.push([lo, hi]);
	}
	return out;
}

export const statusAccepted = (status: number, ranges: readonly [number, number][]): boolean =>
	ranges.some(([lo, hi]) => status >= lo && status <= hi);

/** What a deploy did to the app's databases; a rollback does not take it back. */
export type DbChange = {
	/** Names of the steps that change a database. */
	steps: string[];
	/** Backups of the panel's databases taken before them. */
	dumps: { database: string; name: string }[];
	/** SQLite files copied before them, relative to shared/. */
	files: string[];
	/** Where the copies are. */
	folder: string | null;
};

/** The range apps were given before 1.33.2: an answer of 404 or 403 counted as healthy. */
export const LOOSE_STATUSES = '200-499';
export type HealthNote = { code: number | null; fits: boolean };
/** For an app that still has the loose range: the last code it gave and whether `200-399` fits it. */
export const healthNote = (a: {
	healthPath: string | null;
	healthStatuses: string;
	healthCode: number | null;
}): HealthNote | null =>
	a.healthPath && a.healthStatuses.replace(/\s/g, '') === LOOSE_STATUSES
		? {
				code: a.healthCode,
				fits: a.healthCode !== null && a.healthCode >= 200 && a.healthCode < 400
			}
		: null;
