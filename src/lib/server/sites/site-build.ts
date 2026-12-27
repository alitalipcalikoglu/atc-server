// A static site that is built from its source: the panel runs the project's commands in the new
// release and publishes the folder they write; no process stays behind. The commands are somebody
// else's code (npm scripts of every package), so they never run as `caddy`, which reads the
// certificates and every site: each site has a build account of its own. The release belongs to it
// while it builds, is taken back, and only a copy of the output, made by `caddy`, is published.
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { envSchema, sharedPath, type RecipeStep } from '#lib/server/apps/apps.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { site } from '#lib/server/db/schema.js';
import { appPath, nodeBinFor } from '#lib/server/apps/deploy-context.js';
import { makeStepRunner, recipeToSteps, type JobStep } from '#lib/server/apps/deploy-steps.js';
import { removeGone } from '#lib/server/host/remove-files.js';
import type { SiteRow } from '#lib/server/sites/site-rows.js';
import { buildCommands } from '#lib/site-build.js';
import { errMessage } from '#lib/shared/error-message.js';
import * as m from '#lib/paraglide/messages.js';

export const BUILDS_DIR = '/srv/site-builds';
const COMMAND_MS = 30 * 60_000;

export const siteBuildSchema = z.object({
	/** One command a line. */
	commands: z
		.string()
		.max(4000)
		.transform(buildCommands)
		.pipe(z.array(z.string().max(500)).min(1).max(20)),
	/** The project's folder in the repository; '' is its top. */
	rootDir: z.union([z.literal(''), sharedPath]).default(''),
	/** The folder the commands write, inside the project's folder. Never the project itself. */
	output: sharedPath,
	nodeVersion: z
		.string()
		.regex(/^v\d+\.\d+\.\d+$/)
		.nullable()
		.default(null),
	env: envSchema.default({})
});
export type SiteBuild = z.output<typeof siteBuildSchema>;

/** null: the files of the source are published as they are. */
export function siteBuild(row: Pick<SiteRow, 'build'>): SiteBuild | null {
	if (!row.build) return null;
	return JSON.parse(decryptSecret(row.build)) as SiteBuild;
}

export function setSiteBuild(id: string, build: SiteBuild | null, db: Db = getDb()): void {
	db.update(site)
		.set({
			// whole: its variables can hold the key of a content service
			build: build ? encryptSecret(JSON.stringify(build)) : null,
			updatedAt: new Date().toISOString()
		})
		.where(eq(site.id, id))
		.run();
}

/** Linux allows 32 characters; a longer site id is cut and told apart by its hash. */
export const buildUser = (id: string): string =>
	id.length <= 26
		? `site-${id}`
		: `site-${id.slice(0, 18)}-${createHash('sha256').update(id).digest('hex').slice(0, 7)}`;
export const buildHome = (id: string): string => `${BUILDS_DIR}/${id}`;

/** Each command a step; the one that builds is named so: a passing trouble in it is tried again. */
export const buildSteps = (commands: readonly string[], cwd: string): JobStep[] =>
	recipeToSteps(
		commands.map((command, i): RecipeStep => {
			const name = /\bbuild\b/.test(command)
				? 'build'
				: /^(npm|pnpm|yarn|bun) (ci|i|install)\b/.test(command)
					? 'install'
					: `step ${i + 1}`;
			return { name, command, timeoutMs: COMMAND_MS };
		}),
		cwd
	);

/** The account and its home, which keeps the packages the tools downloaded. */
async function ensureBuilder(id: string, agent: AgentLike): Promise<void> {
	const name = buildUser(id);
	const { users } = await agent.call('users.list', {});
	const account = users.find((u) => u.name === name);
	if (account && account.home !== buildHome(id))
		throw new Error(`the account ${name} is somebody else's: the site cannot be built with it`);
	if (!account) {
		await agent.call('fs.mkdir', { path: BUILDS_DIR }).catch(() => undefined);
		await agent.call(
			'users.create',
			{ name, home: buildHome(id), shell: '/usr/sbin/nologin', system: true },
			{ timeoutMs: 60_000 }
		);
	}
	await agent.call('fs.mkdir', { path: buildHome(id) }).catch(() => undefined);
	await agent.call('fs.chown', { path: buildHome(id), user: name, group: name, recursive: false });
	await agent.call('fs.chmod', { path: buildHome(id), mode: 0o700, recursive: false });
}

/** Ends every process of the build account: `-1` is all it may signal, except the shell itself. */
async function stopBuilder(
	id: string,
	agent: AgentLike,
	emit: (line: string) => void
): Promise<void> {
	await makeStepRunner({ agent, user: buildUser(id), dir: buildHome(id), emit })('publish', [
		{
			name: 'stop',
			cmd: 'bash',
			args: ['-c', 'kill -KILL -1 2>/dev/null || true'],
			timeoutMs: 60_000,
			okCodes: [0]
		}
	]);
}

/** What a build left in the folder of releases when it was cut. */
export const halfBuilt = (releaseDir: string): string[] => [
	`${releaseDir}.site`,
	`${releaseDir}.build`
];

/**
 * Turns the fetched files in `releaseDir` into the ones to publish. `owner` is who releases belong to.
 */
export async function buildRelease(
	id: string,
	build: SiteBuild,
	releaseDir: string,
	ctx: {
		agent: AgentLike;
		owner: string;
		siteDir: string;
		emit: (line: string) => void;
		signal?: AbortSignal;
		arch?: 'x64' | 'arm64';
		nodeExec?: string;
	}
): Promise<void> {
	const { agent, owner, emit, signal } = ctx;
	const user = buildUser(id);
	const nodeBin = nodeBinFor(
		build,
		ctx.arch ?? (process.arch === 'arm64' ? 'arm64' : 'x64'),
		ctx.nodeExec ?? process.execPath
	);
	if (build.nodeVersion && !(await agent.call('fs.stat', { path: nodeBin }).catch(() => null))) {
		emit(`-- Node ${build.nodeVersion} is not installed: downloading it`);
		await agent.call(
			'runtime.install',
			{ version: build.nodeVersion },
			{ timeoutMs: 15 * 60_000, signal }
		);
	}
	const work = build.rootDir ? `${releaseDir}/${build.rootDir}` : releaseDir;
	if (!(await agent.call('fs.stat', { path: work }).catch(() => null)))
		throw new Error(m.sites_error_folder_missing({ folder: build.rootDir }));
	await ensureBuilder(id, agent);
	const own = (who: string) =>
		agent.call('fs.chown', { path: releaseDir, user: who, group: who, recursive: true });
	await own(user);
	emit(`-- building as ${user}`);
	try {
		await makeStepRunner({
			agent,
			user,
			dir: buildHome(id),
			env: { NODE_ENV: 'production', ...build.env },
			path: appPath(nodeBin),
			emit,
			signal
		})('deploy', buildSteps(build.commands, work));
	} catch (err) {
		await stopBuilder(id, agent, emit).catch(() => undefined);
		throw err;
	}
	// From here on nothing of the build can change it: the way in is shut first, for what the account
	// may still start by itself (cron), then what it left running ends, for a process that stands in
	// a folder of the release needs no way in. Only then is the output looked at: a link put on the
	// way to it after the look would have `caddy` copy, and publish, what only `caddy` may read.
	await agent.call('fs.chown', { path: releaseDir, user: owner, group: owner, recursive: false });
	await agent.call('fs.chmod', { path: releaseDir, mode: 0o700, recursive: false });
	await stopBuilder(id, agent, emit);
	await own(owner);
	const output = `${work}/${build.output}`;
	const { paths } = await agent
		.call('fs.realpath', { paths: [releaseDir, output] })
		.catch(() => ({ paths: [] as (string | null)[] }));
	const st = await agent.call('fs.stat', { path: output }).catch(() => null);
	if (st?.type !== 'dir' || !paths[0] || paths[1] !== output.replace(releaseDir, paths[0]))
		throw new Error(m.sites_error_output_missing({ folder: build.output }));
	const [copy, rest] = halfBuilt(releaseDir);
	await makeStepRunner({ agent, user: owner, dir: ctx.siteDir, emit, signal })('publish', [
		{
			name: 'collect',
			cmd: 'bash',
			args: [
				'-c',
				[
					'set -e',
					'rm -rf -- "$3" "$4"',
					'cp -R -P --reflink=auto -- "$2" "$3"',
					'mv -T -- "$1" "$4"',
					'mv -T -- "$3" "$1"',
					'rm -rf -- "$4"'
				].join('\n'),
				'collect',
				releaseDir,
				output,
				copy,
				rest
			],
			timeoutMs: 15 * 60_000,
			okCodes: [0]
		}
	]);
	emit(`-- ${build.output}: the output of the build is what is published`);
}

/** Takes the build account of a deleted site and its home away; nothing to do for one without. */
export async function removeBuilder(
	id: string,
	agent: Pick<AgentLike, 'call'> = realAgent
): Promise<void> {
	const name = buildUser(id);
	const { users } = await agent.call('users.list', {});
	if (users.some((u) => u.name === name && u.home === buildHome(id)))
		await agent
			.call('users.delete', { name, removeHome: false }, { timeoutMs: 60_000 })
			.catch((e: unknown) => {
				throw new Error(`the account ${name} was not removed: ${errMessage(e)}`, { cause: e });
			});
	await removeGone(agent, buildHome(id), { recursive: true, timeoutMs: 600_000 });
}
