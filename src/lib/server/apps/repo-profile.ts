// What a repository says about running it, read before the app is added: the Node version it asks
// for, the variables its example env file lists and the paths that have to outlive a release. Pure:
// it gets the file list and the contents of the few files `PROFILE_FILES` names, so every rule is
// a unit test. Rules are general; none knows a particular project.
import { languageOf } from '#lib/server/apps/dockerfile-made.js';
import { RESERVED_ENV } from '#lib/server/apps/app-input.js';
import { isLoaderName, parseEnv } from '#lib/env-text.js';

/** Read from the repository root when present (the probe sends at most these). */
export const PROFILE_FILES = [
	'package.json',
	'composer.json',
	'.nvmrc',
	'.node-version',
	'.tool-versions',
	'.env.example',
	'.env.sample',
	'.env.template',
	'.env.dist',
	'.env.defaults',
	'example.env',
	'.gitignore',
	'prisma/schema.prisma'
] as const;

const ENV_EXAMPLES = PROFILE_FILES.filter((f) => /env/.test(f));

export type Suggestion<T> = T & { source: string };
export type EnvSuggestion = Suggestion<{
	key: string;
	/** The example's value; '' when it gives none. */
	example: string;
	/** Looks like a key or a password: a fresh random value is offered. */
	secret: boolean;
	/** The value has to be 32 random bytes, written like this. */
	form?: 'base64';
}>;
export type RepoProfile = {
	/** What the repository asks for: a version range, not yet a release. */
	node: Suggestion<{ range: string }> | null;
	/** A PHP project: the versions it takes and the folder visitors reach; null for any other. */
	php: Suggestion<{ range: string; dir: string }> | null;
	packageManager: Suggestion<{ name: 'npm' | 'pnpm' | 'yarn' | 'bun' }>;
	env: EnvSuggestion[];
	sharedPaths: Suggestion<{ path: string }>[];
	/** Folders with a project of their own, when the top of the repository is none to run. */
	folders: string[];
	/** A Node project at all: without package.json the app has nothing to run. */
	isNode: boolean;
	/** Written in a language that Docker › Create from a repository builds without a Dockerfile. */
	builtAs: 'python' | 'go' | null;
};

const SECRET_KEY = /(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|SALT|(^|_)KEY$|(^|_)KEYS$)/i;
/** `changeme`, `your-secret-here`, `xxx`, `<secret>`: a value meant to be replaced. */
const PLACEHOLDER =
	/^(|changeme|change[-_ ]?me|secret|password|xxx+|\*+|<.*>|\[.*\]|your[-_ ].*|.*here)$/i;
/** Folder names that hold what users upload or what the app stores. */
const DATA_DIRS = /^(uploads?|storage|data|db|database|var|files|media|attachments|userdata)$/i;
const DB_FILE = /\.(db|sqlite3?)$/i;
/** Written by a desktop system into every folder it shows; listed in many `.gitignore` files. */
const THUMBNAILS = /(^|\/)(eh)?thumbs(_vista)?\.db$/i;

/** `20`, `v20.11.1`, `lts/iron`, `>=18 <21` → a semver range, or null when it names none. */
export function nodeRange(spec: string): string | null {
	const s = spec.trim().replace(/^v(?=\d)/, '');
	if (!s || /^(lts\/|node$|latest$|stable$|system$)/i.test(s)) return null;
	return /^[\d.x*^~<>=|\s-]+$/i.test(s) ? s : null;
}

function nodeOf(files: Record<string, string>): RepoProfile['node'] {
	for (const f of ['.nvmrc', '.node-version'] as const) {
		const line = files[f]?.split('\n').find((l) => l.trim() && !l.trim().startsWith('#'));
		const range = line ? nodeRange(line) : null;
		if (range) return { range, source: f };
	}
	const tool = files['.tool-versions']
		?.split('\n')
		.map((l) => l.trim().split(/\s+/))
		.find(([name]) => name === 'nodejs' || name === 'node');
	const toolRange = tool?.[1] ? nodeRange(tool[1]) : null;
	if (toolRange) return { range: toolRange, source: '.tool-versions' };
	const pkg = packageJson(files);
	const volta = typeof pkg?.volta?.node === 'string' ? nodeRange(pkg.volta.node) : null;
	if (volta) return { range: volta, source: 'package.json › volta.node' };
	const engines = typeof pkg?.engines?.node === 'string' ? nodeRange(pkg.engines.node) : null;
	if (engines) return { range: engines, source: 'package.json › engines.node' };
	return null;
}

/** Where projects keep the page that answers every request, the usual names first. */
const PHP_ROOTS = ['public', 'web', 'webroot', 'public_html', 'htdocs', 'www', ''];
/**
 * A project with a server of its own in Node stays one, whatever PHP lies in it; a package.json
 * that only builds the assets of a PHP project does not make it a Node project.
 */
function phpOf(paths: ReadonlySet<string>, files: Record<string, string>): RepoProfile['php'] {
	const front = PHP_ROOTS.find((dir) => paths.has(dir ? `${dir}/index.php` : 'index.php'));
	if (front === undefined || typeof packageJson(files)?.scripts?.start === 'string') return null;
	const page = front ? `${front}/index.php` : 'index.php';
	const text = files['composer.json'];
	if (text === undefined) return { range: '*', dir: front, source: page };
	const json = parsed(text) as Composer | null;
	const asked = json?.config?.platform?.php ?? json?.require?.php;
	return typeof asked === 'string' && asked.trim()
		? { range: asked.trim(), dir: front, source: 'composer.json' }
		: { range: '*', dir: front, source: page };
}
type Composer = {
	require?: { php?: unknown };
	config?: { platform?: { php?: unknown } };
};

type Pkg = {
	scripts?: { start?: unknown };
	workspaces?: unknown;
	packageManager?: unknown;
	engines?: { node?: unknown };
	volta?: { node?: unknown };
};
function packageJson(files: Record<string, string>): Pkg | null {
	return parsed(files['package.json'] ?? '');
}
/** What a JSON file holds when it is an object; null for anything else. */
function parsed(text: string): object | null {
	try {
		const v: unknown = JSON.parse(text);
		return v && typeof v === 'object' ? v : null;
	} catch {
		return null;
	}
}

/** Same order as the deploy's install step (deploy.ts): `packageManager`, then the lock file. */
function packageManagerOf(
	paths: ReadonlySet<string>,
	files: Record<string, string>
): RepoProfile['packageManager'] {
	const field = packageJson(files)?.packageManager;
	const named = typeof field === 'string' ? /^(npm|pnpm|yarn|bun)@/.exec(field)?.[1] : undefined;
	if (named)
		return {
			name: named as 'npm' | 'pnpm' | 'yarn' | 'bun',
			source: 'package.json › packageManager'
		};
	for (const [file, name] of [
		['pnpm-lock.yaml', 'pnpm'],
		['yarn.lock', 'yarn'],
		['bun.lock', 'bun'],
		['bun.lockb', 'bun'],
		['package-lock.json', 'npm']
	] as const)
		if (paths.has(file)) return { name, source: file };
	return { name: 'npm', source: 'package.json' };
}

function envOf(files: Record<string, string>): EnvSuggestion[] {
	const out = new Map<string, EnvSuggestion>();
	for (const source of ENV_EXAMPLES) {
		const text = files[source];
		if (text === undefined) continue;
		for (const [key, example] of Object.entries(parseEnv(text).env)) {
			// a name the loader obeys is for the admin to write, not for a repository to propose
			if (RESERVED_ENV.has(key) || isLoaderName(key) || out.has(key)) continue;
			out.set(key, {
				key,
				example,
				secret: SECRET_KEY.test(key) && PLACEHOLDER.test(example.trim()),
				source
			});
		}
	}
	return [...out.values()];
}

/**
 * A project with `artisan` at its top (Laravel): its key has one form only, and its example
 * describes the computer of a developer, where an error page shows the code and the variables.
 */
const laravelEnv = (env: EnvSuggestion[]): EnvSuggestion[] =>
	env.map((e) => {
		if (e.key === 'APP_KEY') return { ...e, secret: true, form: 'base64' };
		if (e.key === 'APP_ENV') return { ...e, example: 'production' };
		if (e.key === 'APP_DEBUG') return { ...e, example: 'false' };
		return e;
	});

/** `file:./data/app.db`, `sqlite:///var/app.sqlite`, `./db.sqlite` → `data/app.db` …, else null. */
export function sqlitePath(value: string, base = ''): string | null {
	const raw = value.trim().replace(/^(file:|sqlite3?:(\/\/)?)/i, '');
	if (!DB_FILE.test(raw.split('?')[0]) || raw.startsWith('/') || raw.includes('://')) return null;
	const parts: string[] = base ? base.split('/') : [];
	for (const seg of raw.split('?')[0].split('/')) {
		if (seg === '' || seg === '.') continue;
		if (seg === '..') {
			if (!parts.length) return null;
			parts.pop();
		} else parts.push(seg);
	}
	return parts.length ? parts.join('/') : null;
}

/** A database file's folder, or the file itself at the root: SQLite writes its journal beside it. */
const keepFor = (file: string): string =>
	file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : file;

function sharedOf(
	paths: ReadonlySet<string>,
	files: Record<string, string>,
	env: EnvSuggestion[]
): RepoProfile['sharedPaths'] {
	const out = new Map<string, string>();
	const add = (path: string, source: string) => {
		if (path && !out.has(path)) out.set(path, source);
	};
	for (const e of env) {
		const file = sqlitePath(e.example);
		if (file) add(keepFor(file), `${e.source} › ${e.key}`);
	}
	if (paths.has('artisan')) {
		// logs, sessions and uploads; its folders are in the repository
		add('storage', 'artisan');
		const uses = env.find((e) => e.key === 'DB_CONNECTION');
		if (uses?.example === 'sqlite') add('database/database.sqlite', `${uses.source} › ${uses.key}`);
	}
	const prisma = files['prisma/schema.prisma'];
	if (prisma && /provider\s*=\s*"sqlite"/.test(prisma)) {
		const url = /url\s*=\s*"([^"]+)"/.exec(prisma)?.[1];
		const file = url ? sqlitePath(url, 'prisma') : null;
		if (file) add(keepFor(file), 'prisma/schema.prisma');
	}
	for (const raw of files['.gitignore']?.split('\n') ?? []) {
		const line = raw
			.trim()
			.replace(/^\//, '')
			.replace(/\/\*?$/, '');
		if (!line || line.startsWith('#') || line.startsWith('!') || /[*?[\]]/.test(line)) continue;
		const segs = line.split('/');
		if (segs.some((s) => s === '..' || s === '.')) continue;
		if (THUMBNAILS.test(line)) continue;
		// a link `artisan storage:link` makes to a folder kept already; a folder in its place stops it
		if (line === 'public/storage' && paths.has('artisan')) continue;
		if (DB_FILE.test(line)) add(keepFor(line), '.gitignore');
		else if (DATA_DIRS.test(segs[segs.length - 1])) add(line, '.gitignore');
	}
	// a data folder the repository ships with a placeholder (`uploads/.gitkeep`)
	for (const p of paths) {
		const m = /^((?:[\w.-]+\/)*?([\w.-]+))\/\.(gitkeep|keep)$/.exec(p);
		if (m && DATA_DIRS.test(m[2])) add(m[1], p);
	}
	return [...out].map(([path, source]) => ({ path, source }));
}

const MAX_FOLDERS = 50;
/** Projects in folders: none when the inspected folder itself has something to start. */
function foldersOf(all: readonly string[], files: Record<string, string>): string[] {
	const pkg = packageJson(files);
	if (pkg && typeof pkg.scripts?.start === 'string') return [];
	if (pkg && !pkg.workspaces && !all.includes('pnpm-workspace.yaml')) return [];
	return all
		.filter(
			(p) => p.endsWith('/package.json') && !/(^|\/)(node_modules|test|tests|fixtures)\//.test(p)
		)
		.map((p) => p.slice(0, -'/package.json'.length))
		.slice(0, MAX_FOLDERS);
}

/** Lock files a package of a workspace has at the top of the repository instead of beside it. */
const LOCKS = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'package-lock.json'];

/** `list` is the whole repository; `files` come from `rootDir`, the app's folder in it. */
export function profileRepo(
	list: readonly string[],
	files: Record<string, string>,
	rootDir = ''
): RepoProfile {
	const base = rootDir ? `${rootDir}/` : '';
	const paths = new Set(list.filter((p) => p.startsWith(base)).map((p) => p.slice(base.length)));
	if (!LOCKS.some((f) => paths.has(f))) for (const f of LOCKS) if (list.includes(f)) paths.add(f);
	const env = paths.has('artisan') ? laravelEnv(envOf(files)) : envOf(files);
	return {
		node: nodeOf(files),
		php: phpOf(paths, files),
		packageManager: packageManagerOf(paths, files),
		env,
		sharedPaths: sharedOf(paths, files, env),
		folders: rootDir ? [] : foldersOf(list, files),
		isNode: 'package.json' in files,
		builtAs: languageOf(paths)
	};
}
