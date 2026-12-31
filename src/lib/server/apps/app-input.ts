// What a form or the API may say of an application.
import { HEALTH_STATUSES_DEFAULT, parseStatusList } from '#lib/apps.js';
import { type PhpSettings, phpSettings } from '#lib/server/apps/php-settings.js';
import { folder, sharedPath } from '#lib/server/apps/release-path.js';
import { SHARED_RESERVED } from '#lib/server/apps/shared-paths.js';
import { sourceSchema } from '#lib/server/apps/source.js';
import { z } from 'zod';

export const recipeStep = z.object({
	name: z.string().trim().min(1).max(64),
	/** Shell words; run through the app user's shell-free argv split. */
	command: z.string().trim().min(1).max(500),
	timeoutMs: z.number().int().min(1000).max(3_600_000).default(600_000),
	/** false: kept in the list, left out of deploys. */
	enabled: z.boolean().optional()
});

export type RecipeStep = z.infer<typeof recipeStep>;

/** A path the app keeps across deploys (it lives under shared/). */
export const keptPath = sharedPath.refine(
	(p) => !SHARED_RESERVED.some((r) => p === r || p.startsWith(`${r}/`)),
	'reserved'
);

/** A path inside another kept path is kept with it already: only the outer ones stay. */
export function outerPaths(paths: readonly string[]): string[] {
	const all = [...new Set(paths)];
	return all.filter((p) => !all.some((q) => q !== p && p.startsWith(`${q}/`)));
}

export const DEFAULT_RECIPE: RecipeStep[] = [
	// with dev packages: NODE_ENV=production would leave out the build tools; `prune` drops them again
	{ name: 'install', command: 'npm ci --include=dev', timeoutMs: 600_000 },
	{ name: 'build', command: 'npm run build --if-present', timeoutMs: 900_000 },
	{ name: 'prune', command: 'npm prune --omit=dev', timeoutMs: 300_000 }
];

/** The same behind Composer: a project may build its assets with npm. */
export const PHP_RECIPE: RecipeStep[] = [
	{
		name: 'composer',
		command: 'composer install --no-dev --no-interaction --optimize-autoloader',
		timeoutMs: 900_000
	},
	...DEFAULT_RECIPE
];

/** The steps an app came with follow a change between Node and PHP; steps somebody wrote stay. */
export function recipeFor(php: PhpSettings | null, recipe: RecipeStep[] | undefined): RecipeStep[] {
	const is = (other: RecipeStep[]) => JSON.stringify(recipe) === JSON.stringify(other);
	if (recipe && !is(DEFAULT_RECIPE) && !is(PHP_RECIPE)) return recipe;
	return php ? PHP_RECIPE : DEFAULT_RECIPE;
}

/** Keys the panel sets itself; user env may not override them. */
export const RESERVED_ENV = new Set([
	'PORT',
	'NODE_ENV',
	'HOME',
	'USER',
	'LOGNAME',
	'PATH',
	'PM2_HOME'
]);

export const envSchema = z
	.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8192))
	.refine((e) => Object.keys(e).length <= 200, 'too many')
	.transform((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !RESERVED_ENV.has(k))));

/** A NODE_ENV value: production, development or anything short a framework may switch on. */
export const nodeEnvValue = z
	.string()
	.trim()
	.regex(/^[A-Za-z0-9_.-]{1,40}$/);

export const appInput = z.object({
	name: z.string().trim().min(1).max(80),
	source: sourceSchema,
	/** Entry script relative to the release; empty = ecosystem file or package.json start (see start-plan.ts). */
	script: z
		.string()
		.trim()
		.max(200)
		.refine((s) => !s.startsWith('/') && !s.includes('..'), 'script')
		.default(''),
	rootDir: folder.default(''),
	/** One shell line run in the root folder. */
	startCommand: z
		.string()
		.trim()
		.max(500)
		.regex(/^[^\r\n\0]*$/, 'command')
		.default(''),
	staticDir: z.union([folder, z.literal('.')]).default(''),
	args: z.array(z.string().max(500)).max(50).default([]),
	/** Set: the app runs on PHP and the ways of starting above are not used. */
	php: phpSettings.nullable().default(null),
	execMode: z.enum(['fork', 'cluster']).default('fork'),
	instances: z.number().int().min(1).max(32).default(1),
	nodeVersion: z
		.string()
		.regex(/^v\d+\.\d+\.\d+$/)
		.nullable()
		.default(null),
	nodeEnv: nodeEnvValue.default('production'),
	env: envSchema.default({}),
	recipe: z.array(recipeStep).max(30).default(DEFAULT_RECIPE),
	sharedPaths: z.array(keptPath).max(50).default([]).transform(outerPaths),
	healthPath: z
		.string()
		.trim()
		.regex(/^\/[^\s]*$/, 'path')
		.max(200)
		.nullable()
		.default('/'),
	healthTimeoutMs: z.number().int().min(5000).max(600_000).default(30_000),
	healthStatuses: z
		.string()
		.trim()
		.max(100)
		.refine((t) => parseStatusList(t) !== null, 'statuses')
		.default(HEALTH_STATUSES_DEFAULT),
	maxMemory: z
		.string()
		.regex(/^\d+[KMG]$/)
		.nullable()
		.default(null),
	/** MiB; at least 16 (a release and its node_modules need room), at most 64 TiB. */
	diskLimitMb: z
		.number()
		.int()
		.min(16)
		.max(64 * 1024 * 1024)
		.nullable()
		.default(null)
});

export type AppInput = z.infer<typeof appInput>;

/** One line per path -> list; blank lines dropped. */
export function parseSharedPaths(text: string): string[] {
	return text
		.split('\n')
		.map((l) => l.trim())
		.filter(Boolean);
}
