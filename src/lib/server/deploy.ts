// Deploy pipeline for hosted apps: fetch the source into a new release directory (as the app user),
// run the recipe, switch the `current` symlink, (re)start pm2, check health and roll back when it
// fails. Every server action goes through the agent; `deps` can be swapped in tests.
import { dirname } from 'node:path';
import { eq } from 'drizzle-orm';
import { agent as realAgent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deploy } from '#lib/server/db/schema.js';
import type { OpName, OpParams, OpResult } from '#lib/shared/agent/ops.js';
import {
	appEnv,
	appRecipe,
	appSource,
	KEEP_RELEASES,
	pm2Name,
	setCurrentRelease,
	type AppRow,
	type RecipeStep
} from '#lib/server/apps.js';

export const RUNTIMES_DIR = '/opt/atc-server/runtimes';
const LOG_CAP = 512 * 1024;

export type AgentLike = {
	call<N extends OpName>(
		op: N,
		params: OpParams<N>,
		opts?: {
			timeoutMs?: number;
			onEvent?: (event: string, data: unknown) => void;
			signal?: AbortSignal;
		}
	): Promise<OpResult<N>>;
};
export type DeployDeps = {
	agent: AgentLike;
	fetch: typeof fetch;
	db: Db;
	now: () => Date;
	arch: string;
	nodeExec: string;
};
export type DeployKind = 'git' | 'archive' | 'rollback';
export type DeployOptions = {
	kind: DeployKind;
	actor: string;
	/** archive: an archive already uploaded under <dir>/uploads. */
	archivePath?: string;
	/** rollback: the release directory to switch back to. */
	releaseDir?: string;
	emit?: (line: string) => void;
	signal?: AbortSignal;
};
export type DeployOutcome = {
	id: number;
	status: 'ok' | 'failed' | 'rolled_back';
	releaseDir: string | null;
	commit: string | null;
	error: string | null;
};

/** Splits a command line into argv: whitespace separated, single/double quotes, backslash escapes. */
export function splitArgs(command: string): string[] {
	const out: string[] = [];
	let cur = '';
	let quote: '"' | "'" | null = null;
	let has = false;
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quote) {
			if (c === quote) quote = null;
			else if (c === '\\' && quote === '"' && i + 1 < command.length) cur += command[++i];
			else cur += c;
		} else if (c === '"' || c === "'") {
			quote = c;
			has = true;
		} else if (c === '\\' && i + 1 < command.length) cur += command[++i];
		else if (/\s/.test(c)) {
			if (cur || has) out.push(cur);
			cur = '';
			has = false;
		} else cur += c;
	}
	if (cur || has) out.push(cur);
	return out;
}

export function nodeBinFor(
	row: Pick<AppRow, 'nodeVersion'>,
	arch = process.arch === 'arm64' ? 'arm64' : 'x64',
	fallback = process.execPath
): string {
	return row.nodeVersion
		? `${RUNTIMES_DIR}/node-${row.nodeVersion}-linux-${arch}/bin/node`
		: fallback;
}

type JobStep = {
	name: string;
	cmd: string;
	args: string[];
	cwd?: string;
	timeoutMs: number;
	okCodes: number[];
};

export function recipeToSteps(recipe: RecipeStep[], cwd: string): JobStep[] {
	return recipe.map((r) => {
		const [cmd, ...args] = splitArgs(r.command);
		if (!cmd) throw new Error(`recipe step ${r.name}: empty command`);
		return { name: r.name, cmd, args, cwd, timeoutMs: r.timeoutMs, okCodes: [0] };
	});
}

export const releaseName = (d: Date) =>
	d
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, '')
		.replace('T', '-');

/** Polls the app on loopback until a non-5xx answer arrives or the timeout passes. */
export async function healthCheck(
	port: number,
	path: string,
	timeoutMs: number,
	f: typeof fetch,
	signal?: AbortSignal
): Promise<{ ok: boolean; status: number | null; ms: number }> {
	const started = Date.now();
	let status: number | null = null;
	while (Date.now() - started < timeoutMs && !signal?.aborted) {
		try {
			const r = await f(`http://127.0.0.1:${port}${path}`, {
				redirect: 'manual',
				signal: AbortSignal.timeout(5000)
			});
			status = r.status;
			if (r.status < 500) return { ok: true, status, ms: Date.now() - started };
		} catch {
			status = null;
		}
		await new Promise((res) => setTimeout(res, 1000));
	}
	return { ok: false, status, ms: Date.now() - started };
}

export async function runDeploy(
	row: AppRow,
	opts: DeployOptions,
	deps: Partial<DeployDeps> = {}
): Promise<DeployOutcome> {
	const d: DeployDeps = {
		agent: realAgent,
		fetch: globalThis.fetch,
		db: deps.db ?? getDb(),
		now: () => new Date(),
		arch: process.arch === 'arm64' ? 'arm64' : 'x64',
		nodeExec: process.execPath,
		...deps
	};
	const source = appSource(row);
	const log: string[] = [];
	let logBytes = 0;
	const emit = (line: string) => {
		if (logBytes < LOG_CAP) {
			log.push(line);
			logBytes += line.length + 1;
		}
		opts.emit?.(line);
	};
	const startedAt = d.now().toISOString();
	const previous = row.currentRelease;
	const releaseDir =
		opts.kind === 'rollback' ? opts.releaseDir! : `${row.dir}/releases/${releaseName(d.now())}`;
	const [inserted] = d.db
		.insert(deploy)
		.values({
			targetKind: 'app',
			targetId: row.id,
			kind: opts.kind,
			status: 'running',
			actor: opts.actor,
			startedAt,
			releaseDir,
			ref: source.kind === 'git' ? source.branch : null
		})
		.returning({ id: deploy.id })
		.all();
	const id = inserted.id;
	const nodeBin = nodeBinFor(row, d.arch, d.nodeExec);
	const baseEnv = { NODE_ENV: 'production', PORT: String(row.port) };
	const runSteps = async (
		lockSuffix: string,
		steps: JobStep[],
		env: Record<string, string> = {}
	) => {
		let commitLine: string | null = null;
		const r = await d.agent.call(
			'job.runSteps',
			{
				lockKey: `${row.dir}:${lockSuffix}`,
				user: row.user,
				cwd: row.dir,
				env: { ...baseEnv, ...env },
				path: [dirname(nodeBin)],
				steps,
				stopOnError: true
			},
			{
				timeoutMs: steps.reduce((a, s) => a + s.timeoutMs, 60_000),
				signal: opts.signal,
				onEvent: (event, data) => {
					if (event === 'log') {
						const l = data as { step: string; stream: string; line: string };
						emit(l.stream === 'sys' ? l.line : `[${l.step}] ${l.line}`);
						if (l.step === 'commit' && l.stream === 'out') commitLine = l.line.trim();
					} else if (event === 'progress') {
						const p = data as { step: string; status: string; code?: number | null; ms?: number };
						if (p.status !== 'running')
							emit(
								`-- ${p.step}: ${p.status}${p.code != null ? ` (exit ${p.code}, ${Math.round((p.ms ?? 0) / 1000)} s)` : ''}`
							);
					}
				}
			}
		);
		if (!r.ok) {
			const failed = r.steps.find((s) => s.status !== 'ok' && s.status !== 'skipped');
			throw new Error(`step "${failed?.name ?? '?'}" ${failed?.status ?? 'failed'}`);
		}
		return commitLine as string | null;
	};
	const switchTo = (dir: string) =>
		runSteps('switch', [
			{
				name: 'link',
				cmd: 'ln',
				args: ['-sfn', dir, `${row.dir}/current.new`],
				timeoutMs: 10_000,
				okCodes: [0]
			},
			{
				name: 'swap',
				cmd: 'mv',
				args: ['-T', `${row.dir}/current.new`, `${row.dir}/current`],
				timeoutMs: 10_000,
				okCodes: [0]
			}
		]);
	const start = () =>
		d.agent.call(
			'pm2.start',
			{
				name: pm2Name(row.id),
				script: `${row.dir}/current/${row.script}`,
				cwd: `${row.dir}/current`,
				user: row.user,
				interpreter: nodeBin,
				args: JSON.parse(row.args) as string[],
				nodeArgs: [],
				env: { ...baseEnv, ...appEnv(row) },
				instances: row.instances,
				execMode: row.execMode,
				...(row.maxMemory ? { maxMemoryRestart: row.maxMemory } : {}),
				logDir: `${row.dir}/logs`,
				killTimeoutMs: 5000,
				replace: true
			},
			{ timeoutMs: 120_000 }
		);

	let status: DeployOutcome['status'] = 'ok';
	let error: string | null = null;
	let commit: string | null = null;
	try {
		emit(`== deploy ${opts.kind} -> ${releaseDir}`);
		if (opts.kind === 'git') {
			if (source.kind !== 'git') throw new Error('app has no git source');
			const ssh = `ssh -i ${row.dir}/shared/.ssh/deploy_key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${row.dir}/shared/.ssh/known_hosts`;
			commit = await runSteps(
				'deploy',
				[
					{
						name: 'clone',
						cmd: 'git',
						args: [
							'clone',
							'--depth',
							'50',
							'--branch',
							source.branch,
							'--single-branch',
							'--',
							source.url,
							releaseDir
						],
						timeoutMs: 600_000,
						okCodes: [0]
					},
					{
						name: 'commit',
						cmd: 'git',
						args: ['-C', releaseDir, 'rev-parse', 'HEAD'],
						timeoutMs: 10_000,
						okCodes: [0]
					},
					...recipeToSteps(appRecipe(row), releaseDir)
				],
				{ GIT_SSH_COMMAND: ssh }
			);
		} else if (opts.kind === 'archive') {
			if (!opts.archivePath) throw new Error('archive path missing');
			emit(`-- extract ${opts.archivePath}`);
			const r = await d.agent.call(
				'fs.extract',
				{ archive: opts.archivePath, dest: releaseDir, stripTop: true },
				{
					timeoutMs: 1_800_000,
					signal: opts.signal,
					onEvent: (e, data) => e === 'log' && emit(String((data as { line: string }).line))
				}
			);
			emit(`-- extracted ${r.entries} entries`);
			await d.agent.call(
				'fs.chown',
				{ path: releaseDir, user: row.user, group: row.user, recursive: true },
				{ timeoutMs: 300_000 }
			);
			await d.agent
				.call('fs.delete', { paths: [opts.archivePath], recursive: false })
				.catch(() => undefined);
			await runSteps('deploy', recipeToSteps(appRecipe(row), releaseDir));
		} else {
			emit(`-- rollback to ${releaseDir}`);
		}
		await switchTo(releaseDir);
		emit('-- starting process');
		await start();
		if (row.healthPath) {
			emit(`-- health check ${row.healthPath} (max ${Math.round(row.healthTimeoutMs / 1000)} s)`);
			const h = await healthCheck(
				row.port,
				row.healthPath,
				row.healthTimeoutMs,
				d.fetch,
				opts.signal
			);
			if (!h.ok)
				throw new Error(
					`health check failed (status ${h.status ?? 'none'} after ${Math.round(h.ms / 1000)} s)`
				);
			emit(`-- healthy (${h.status}) after ${Math.round(h.ms / 1000)} s`);
		}
		setCurrentRelease(row.id, releaseDir, d.db);
		if (opts.kind !== 'rollback')
			await runSteps('prune', [
				{
					name: 'prune',
					cmd: 'bash',
					args: [
						'-c',
						`ls -1d releases/*/ 2>/dev/null | sort | head -n -${KEEP_RELEASES} | xargs -r rm -rf`
					],
					timeoutMs: 120_000,
					okCodes: [0]
				}
			]).catch((e: Error) => emit(`-- prune skipped: ${e.message}`));
		emit('== done');
	} catch (e) {
		error = e instanceof Error ? e.message : String(e);
		emit(`!! ${error}`);
		status = 'failed';
		if (previous && previous !== releaseDir && opts.kind !== 'rollback') {
			emit(`-- rolling back to ${previous}`);
			try {
				await switchTo(previous);
				await start();
				status = 'rolled_back';
				emit('-- rollback done');
			} catch (re) {
				emit(`!! rollback failed: ${re instanceof Error ? re.message : String(re)}`);
			}
		}
	}
	d.db
		.update(deploy)
		.set({ status, finishedAt: d.now().toISOString(), commit, log: log.join('\n'), error })
		.where(eq(deploy.id, id))
		.run();
	return { id, status, releaseDir: status === 'ok' ? releaseDir : null, commit, error };
}
