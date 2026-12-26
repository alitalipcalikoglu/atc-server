import { atRest, holdTurn, settledNow } from '#lib/server/platform/turns-testing.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { retryPause } from '#lib/server/platform/retry.js';
import { eq } from 'drizzle-orm';
import { ENV_KEYS_VAR } from './env-file.js';
import { forgetStandby, keptStandbys, resumeStandbys, routeApp, standbyPort } from './standby.js';
import { appTurnLater, inAppTurn } from './app-turn.js';
import { tendStandbys } from './standby-tend.js';
import {
	releasePort,
	reservePort,
	setAsideFor,
	setAsidePorts
} from '#lib/server/host/host-ports.js';
import { parseStatusList } from '#lib/apps.js';
import { getSetting } from '#lib/server/settings.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { app, deploy, deployRecovery, gitAccount } from '#lib/server/db/schema.js';
import {
	appInput,
	createApp,
	currentRoot,
	getApp,
	setBackupBeforeDeploy,
	setCurrentRelease,
	setStartAfterDeploy,
	setZeroDowntime,
	updateApp
} from '#lib/server/apps/apps.js';
import { lastStartedWith, listDeploys } from '#lib/server/apps/deploy-records.js';
import {
	failedReleases,
	neverGood,
	needRelease,
	nextReleaseName,
	latest,
	releaseName
} from '#lib/server/apps/deploy-release.js';
import { healthCheck } from '#lib/server/apps/deploy-checks.js';
import { nodeBinFor } from '#lib/server/apps/deploy-context.js';
import { pruneStep, recipeToSteps, buildRetry } from '#lib/server/apps/deploy-steps.js';
import { restartCurrent } from '#lib/server/apps/restart.js';
import { runDeploy } from '#lib/server/apps/deploy.js';
import { splitArgs } from '#lib/server/platform/argv.js';
import type { AgentLike } from '#lib/server/agent/client.js';

function freshDb() {
	const db = createDb(':memory:');
	runMigrations(db);
	return db;
}

/**
 * Records calls; `fail` makes one op throw, `stepFail` makes the named job step fail.
 * `crash`: the new release's process dies after its start; `both`: the previous one's too.
 */
function fakeAgent(
	opts: {
		stepFail?: string;
		crash?: boolean | 'both';
		missing?: string;
		/** What a step writes to its error stream. */
		says?: Record<string, string[]>;
		/** The pm2 processes there before the deploy; the app's own by default. */
		running?: string[];
	} = {}
) {
	const calls: { op: string; params: unknown }[] = [];
	const agent: AgentLike = {
		call: ((
			op: string,
			params: Record<string, unknown>,
			o?: { onEvent?: (e: string, d: unknown) => void }
		) => {
			calls.push({ op, params });
			if (op === 'fs.stat' && params.path === opts.missing)
				return Promise.reject(new Error('not found'));
			if (op === 'job.runSteps') {
				const steps = params.steps as { name: string }[];
				const results = [];
				let ok = true;
				for (const s of steps) {
					if (!ok) {
						results.push({ name: s.name, code: null, ms: 0, status: 'skipped' });
						continue;
					}
					o?.onEvent?.('log', {
						step: s.name,
						stream: 'out',
						line: s.name === 'commit' ? 'abc123' : `ran ${s.name}`
					});
					for (const line of opts.says?.[s.name] ?? [])
						o?.onEvent?.('log', { step: s.name, stream: 'err', line });
					const failed = s.name === opts.stepFail;
					results.push({
						name: s.name,
						code: failed ? 1 : 0,
						ms: 5,
						status: failed ? 'failed' : 'ok'
					});
					if (failed) ok = false;
				}
				return Promise.resolve({ ok, steps: results });
			}
			if (op === 'pm2.start') return Promise.resolve({ ok: true, processes: [] });
			if (op === 'net.listener') return Promise.resolve({ listening: 1, strangers: [] });
			// what ran before the deploy, and what it started since
			if (op === 'pm2.list')
				return Promise.resolve({
					processes: [
						...new Set([
							...(opts.running ?? ['app-shop']),
							...calls
								.filter((c) => c.op === 'pm2.start')
								.map((c) => (c.params as { name: string }).name)
						])
					].map((name) => ({ name, status: 'online' }))
				});
			if (op === 'pm2.describe')
				return Promise.resolve({
					processes:
						opts.crash === 'both' ||
						(opts.crash && calls.filter((c) => c.op === 'pm2.start').length === 1)
							? [{ name: params.name, status: 'errored', restarts: 16, unstableRestarts: 16 }]
							: [{ name: params.name, status: 'online', restarts: 0, unstableRestarts: 0 }]
				});
			if (op === 'pm2.logs')
				return Promise.resolve({ out: [], err: ["Error: Cannot find module '.prisma/client'"] });
			if (op === 'fs.extract') return Promise.resolve({ ok: true, entries: 3, bytes: 10 });
			return Promise.resolve({ ok: true });
		}) as AgentLike['call']
	};
	return { agent, calls };
}

retryPause.ms = 0;

const okFetch = (() =>
	Promise.resolve(new Response('ok', { status: 200 }))) as unknown as typeof fetch;
const downFetch = (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch;
const statusFetch = (status: number) =>
	(() => Promise.resolve(new Response('x', { status }))) as unknown as typeof fetch;
/** Down until the process has been started `n` times (the release gone back to answers). */
const upAfterStarts = (calls: { op: string }[], n: number) =>
	((...a: Parameters<typeof fetch>) =>
		calls.filter((c) => c.op === 'pm2.start').length >= n
			? okFetch(...a)
			: downFetch(...a)) as typeof fetch;

describe('deploy helpers', () => {
	// audit 2026-12-26: "&&" and what follows went to the build as arguments, and the step was green
	it('runs a step that only a shell understands in one', () => {
		const argv = (command: string) => {
			const [s] = recipeToSteps([{ name: 's', command, timeoutMs: 1000 }], '/r');
			return [s.cmd, ...s.args];
		};
		for (const line of [
			'npm run build && npm run seed',
			'NODE_ENV=test npm run build',
			'cat a > b',
			'node x.js | tee log',
			'npm run build -- --base "$BASE"',
			'echo `date`'
		])
			expect(argv(line)).toEqual(['bash', '-c', line]);
		for (const line of [
			'node build.js "a && b"',
			"node -e 'x; $y'",
			'node a\\&b --price 5$ --x=y',
			'npx prisma migrate deploy'
		])
			expect(argv(line)[0]).not.toBe('bash');
	});

	it('splits command lines like a shell', () => {
		expect(splitArgs(`npm run build -- --flag "two words" 'single' esc\\ aped`)).toEqual([
			'npm',
			'run',
			'build',
			'--',
			'--flag',
			'two words',
			'single',
			'esc aped'
		]);
		expect(splitArgs('  ')).toEqual([]);
	});
	it('maps recipe steps and node runtimes', () => {
		expect(recipeToSteps([{ name: 'i', command: 'npm test', timeoutMs: 1000 }], '/r')).toEqual([
			{ name: 'i', cmd: 'npm', args: ['test'], cwd: '/r', timeoutMs: 1000, okCodes: [0] }
		]);
		const off = { name: 'x', command: 'npm run x', timeoutMs: 1000, enabled: false };
		const on = { name: 'i', command: 'npm test', timeoutMs: 1000, enabled: true };
		expect(recipeToSteps([off, on], '/r').map((s) => s.name)).toEqual(['i']);
		expect(nodeBinFor({ nodeVersion: 'v22.12.0' }, 'x64')).toBe(
			'/opt/atc-server/runtimes/node-v22.12.0-linux-x64/bin/node'
		);
		expect(nodeBinFor({ nodeVersion: null }, 'x64', '/opt/node')).toBe('/opt/node');
		expect(releaseName(new Date('2026-12-14T15:04:05.123Z'))).toBe('20261214-150405');
	});
	it('installs with npm ci only when the release has a lock file', () => {
		const [step] = recipeToSteps(
			[{ name: 'i', command: 'npm ci --include=dev', timeoutMs: 1000 }],
			'/r'
		);
		const dir = mkdtempSync(join(tmpdir(), 'atc-npm-ci-'));
		try {
			// a stand-in npm that prints its arguments
			writeFileSync(join(dir, 'npm'), '#!/bin/sh\necho "npm $*"\n', { mode: 0o755 });
			const run = () =>
				execFileSync(step.cmd, step.args, {
					cwd: dir,
					env: { PATH: `${dir}:/usr/bin:/bin` },
					encoding: 'utf8'
				});
			// a project without a package.json (Python, plain files) has nothing to install
			expect(run()).toContain('no package.json in this folder: skipped');
			writeFileSync(join(dir, 'package.json'), '{}');
			expect(run()).toContain('npm install --no-audit --no-fund --include=dev');
			writeFileSync(join(dir, 'package-lock.json'), '{}');
			expect(run()).toBe('npm ci --include=dev\n');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	it('installs a pnpm, yarn or bun project with its own tool and leaves its packages alone', () => {
		const [install, prune] = recipeToSteps(
			[
				{ name: 'i', command: 'npm ci --include=dev', timeoutMs: 1000 },
				{ name: 'p', command: 'npm prune --omit=dev', timeoutMs: 1000 }
			],
			'/r'
		);
		const run = (files: Record<string, string>) => {
			const dir = mkdtempSync(join(tmpdir(), 'atc-pm-'));
			try {
				for (const t of ['npm', 'pnpm', 'yarn', 'bun'])
					writeFileSync(join(dir, t), `#!/bin/sh\necho "${t} $*"\n`, { mode: 0o755 });
				for (const [f, text] of Object.entries({ 'package.json': '{}', ...files }))
					writeFileSync(join(dir, f), text);
				return [install, prune].map((s) =>
					execFileSync(s.cmd, s.args, {
						cwd: dir,
						env: { PATH: `${dir}:/usr/bin:/bin` },
						encoding: 'utf8'
					})
						.trim()
						.split('\n')
						.at(-1)
				);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		};
		const kept = (pm: string) => `this project uses ${pm}: dev packages are kept`;
		expect(run({ 'pnpm-lock.yaml': '' })).toEqual([
			'pnpm install --frozen-lockfile --no-prod',
			kept('pnpm')
		]);
		expect(run({ 'yarn.lock': '# yarn lockfile v1' })[0]).toBe(
			'yarn install --frozen-lockfile --production=false'
		);
		expect(run({ 'yarn.lock': '__metadata:\n  version: 8' })).toEqual([
			'yarn install --immutable',
			kept('yarn')
		]);
		expect(run({ 'bun.lock': '{}' })[0]).toBe('bun install --frozen-lockfile');
		const pkg = JSON.stringify({ packageManager: 'pnpm@9.1.0' }, null, 2);
		expect(run({ 'package.json': pkg, 'package-lock.json': '{}' })[0]).toBe(
			'pnpm install --no-frozen-lockfile --no-prod'
		);
		expect(run({ 'package-lock.json': '{}' })).toEqual([
			'npm ci --include=dev',
			'npm prune --omit=dev'
		]);
	});
	it('installs a workspace package from the top of the workspace, anything else in its folder', () => {
		const step = (command: string) =>
			recipeToSteps([{ name: 'i', command, timeoutMs: 1000 }], '/r')[0];
		const root = mkdtempSync(join(tmpdir(), 'atc-ws-'));
		try {
			const release = join(root, 'releases', 'r1');
			const app = join(release, 'apps', 'web');
			mkdirSync(app, { recursive: true });
			const bin = join(root, 'bin');
			mkdirSync(bin);
			for (const t of ['npm', 'pnpm'])
				writeFileSync(join(bin, t), `#!/bin/sh\necho "${t} $* in $PWD"\n`, { mode: 0o755 });
			const run = (command: string) => {
				const s = step(command);
				return execFileSync('bash', s.cmd === 'bash' ? s.args : ['-c', command], {
					cwd: app,
					env: { PATH: `${bin}:/usr/bin:/bin` },
					encoding: 'utf8'
				})
					.trim()
					.split('\n')
					.at(-1);
			};
			expect(run('npm run build --if-present')).toContain('skipped');
			writeFileSync(join(app, 'package.json'), '{"scripts":{"build":"x"}}');
			expect(run('npm run build --if-present')).toBe(`npm run build --if-present in ${app}`);
			// a lock file above that belongs to no workspace is another project's
			writeFileSync(join(release, 'package.json'), '{}');
			writeFileSync(join(release, 'package-lock.json'), '{}');
			expect(run('npm ci --include=dev')).toContain(`in ${app}`);
			writeFileSync(join(release, 'package.json'), '{"workspaces":["apps/*"]}');
			expect(run('npm ci --include=dev')).toBe(`npm ci --include=dev in ${release}`);
			writeFileSync(join(release, 'pnpm-workspace.yaml'), 'packages: [apps/*]');
			writeFileSync(join(release, 'pnpm-lock.yaml'), '');
			rmSync(join(release, 'package-lock.json'));
			expect(run('npm ci --include=dev')).toBe(
				`pnpm install --frozen-lockfile --no-prod in ${release}`
			);
			// what lies above the release is never the project's
			rmSync(join(release, 'pnpm-workspace.yaml'));
			rmSync(join(release, 'pnpm-lock.yaml'));
			writeFileSync(join(release, 'package.json'), '{}');
			writeFileSync(join(root, 'pnpm-workspace.yaml'), '');
			expect(run('npm ci --include=dev')).toContain(`in ${app}`);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
	// regression: any answer below 500 counted, so an app answering 404 or 403 was "healthy"
	it('counts only the healthy codes of the app, 2xx and 3xx unless set otherwise', async () => {
		expect((await healthCheck(4000, '/', 1200, statusFetch(302))).ok).toBe(true);
		const missing = await healthCheck(4000, '/', 1200, statusFetch(404));
		expect(missing).toMatchObject({ ok: false, status: 404 });
		expect((await healthCheck(4000, '/', 1200, statusFetch(403))).ok).toBe(false);
		expect((await healthCheck(4000, '/', 1200, statusFetch(404), undefined, [[200, 499]])).ok).toBe(
			true
		);
		expect(parseStatusList('200-399')).toEqual([[200, 399]]);
		expect(parseStatusList('200, 204,301-302')).toEqual([
			[200, 200],
			[204, 204],
			[301, 302]
		]);
		for (const bad of ['', '2xx', '399-200', '600', '200-', '99'])
			expect(parseStatusList(bad)).toBeNull();
	});
	it('health check succeeds on 2xx and gives up after the timeout', async () => {
		expect((await healthCheck(4000, '/', 2000, okFetch)).ok).toBe(true);
		const r = await healthCheck(4000, '/', 1500, downFetch);
		expect(r.ok).toBe(false);
		expect(r.status).toBeNull();
	});
});

describe('runDeploy', () => {
	// a failed build is tried again after a pause; here without waiting
	buildRetry.ms = 0;
	const now = () => new Date('2026-12-14T15:00:00Z');
	// audit 2026-12-23: the deploy started its process with the row it was queued with; a variable
	// saved while it built was passed over, and its start brought the old value back
	it('starts the process with what is saved when the start comes, not when the deploy began', async () => {
		const db = freshDb();
		const input = {
			name: 'Shop',
			source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
			script: 'index.js'
		};
		const row = createApp(appInput.parse({ ...input, env: { TOKEN: 'old' } }), db);
		const { agent, calls } = fakeAgent();
		await runDeploy(
			row,
			{
				kind: 'git',
				actor: 'admin',
				// saved while the deploy is at its first steps
				emit: (l) => {
					if (l.includes('clone'))
						updateApp(row.id, appInput.parse({ ...input, env: { TOKEN: 'new' } }), db);
				}
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		const start = calls.find((c) => c.op === 'pm2.start')!.params as { env: { TOKEN: string } };
		expect(start.env.TOKEN).toBe('new');
	});

	// audit 2026-12-23: an agent that restarted right after the switch made the start and the going
	// back fail alike; the deploy closed as failed and nothing put the app right afterwards
	it('leaves a note when it cannot go back because the agent went away', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const { agent } = fakeAgent();
		const d = (iso: string, a: AgentLike) => ({
			agent: a,
			db,
			fetch: okFetch,
			now: () => new Date(iso),
			arch: 'x64' as const,
			nodeExec: '/opt/node',
			settleMs: 0
		});
		const first = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			d('2026-12-14T15:00:00Z', agent)
		);
		expect(first.status).toBe('ok');
		// the second deploy: the agent is gone from the moment the link has moved
		let gone = false;
		const leaving: AgentLike = {
			call: ((op: string, params: { steps?: { name: string }[] }, o?: unknown) => {
				if (gone) return Promise.reject(new AgentError('internal', 'agent connection closed'));
				const r = (agent.call as (...a: unknown[]) => Promise<unknown>)(op, params, o);
				if (op === 'job.runSteps' && params.steps?.some((s) => s.name === 'swap')) gone = true;
				return r;
			}) as never
		};
		const second = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			d('2026-12-14T16:00:00Z', leaving)
		);
		expect(second.status).toBe('failed');
		expect(second.unfinished).toEqual({
			releaseDir: '/srv/apps/shop/releases/20261214-160000',
			previous: first.releaseDir,
			wasRunning: true
		});
		// a deploy that fails with the agent there goes back by itself and leaves no note
		const third = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			d('2026-12-14T17:00:00Z', fakeAgent({ stepFail: 'build' }).agent)
		);
		expect(third.unfinished).toBeUndefined();
	});

	// audit 2026-12-23: every failed build ran three times, a type error as much as a host that
	// did not answer
	it('tries a build again for a host that did not answer, not for an error in the code', async () => {
		const builds = async (line: string) => {
			const db = freshDb();
			const row = createApp(
				appInput.parse({
					name: 'Shop',
					source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
					script: 'index.js'
				}),
				db
			);
			const { agent, calls } = fakeAgent({ stepFail: 'build', says: { build: [line] } });
			const out = await runDeploy(
				row,
				{ kind: 'git', actor: 'admin' },
				{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
			);
			expect(out.status).toBe('failed');
			return calls
				.filter((c) => c.op === 'job.runSteps')
				.flatMap((c) => (c.params as { steps: { name: string }[] }).steps)
				.filter((step) => step.name === 'build').length;
		};
		expect(await builds("src/cart.ts(3,1): error TS2322: Type 'string' is not assignable")).toBe(1);
		expect(await builds("Error: Cannot find module 'left-pad'")).toBe(1);
		expect(await builds('FATAL ERROR: Reached heap limit - JavaScript heap out of memory')).toBe(1);
		expect(await builds('request to https://fonts.example/x failed, reason: ETIMEDOUT')).toBe(3);
		// nothing the panel knows: tried again, as before
		expect(await builds('the build tool exited')).toBe(3);
	});

	// audit 2026-12-23: an app without a chosen version ran with the panel's Node file, which a
	// panel update replaces
	it("gives an app without a Node version the panel's one of that moment, and keeps it", async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const d = (pinNode: string, agent: AgentLike) => ({
			agent,
			db,
			fetch: okFetch,
			now,
			arch: 'x64' as const,
			nodeExec: '/opt/node',
			pinNode,
			settleMs: 0
		});
		const first = fakeAgent();
		expect(
			(await runDeploy(row, { kind: 'git', actor: 'a' }, d('v22.11.0', first.agent))).status
		).toBe('ok');
		expect(getApp('shop', db)!.nodeVersion).toBe('v22.11.0');
		expect(first.calls.find((c) => c.op === 'pm2.start')?.params).toMatchObject({
			interpreter: '/opt/atc-server/runtimes/node-v22.11.0-linux-x64/bin/node'
		});
		// the panel was updated to another Node: the app stays where it is
		const later = fakeAgent();
		await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'a' },
			{ ...d('v24.1.0', later.agent), now: () => new Date('2026-12-14T16:00:00Z') }
		);
		expect(getApp('shop', db)!.nodeVersion).toBe('v22.11.0');
		expect(later.calls.find((c) => c.op === 'pm2.start')?.params).toMatchObject({
			interpreter: '/opt/atc-server/runtimes/node-v22.11.0-linux-x64/bin/node'
		});
	});

	it("goes on with the panel's Node when its version cannot be installed", async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const call = agent.call.bind(agent);
		agent.call = ((op: string, params: { path?: string }, o?: unknown) =>
			op === 'runtime.install' || (op === 'fs.stat' && params.path?.includes('/runtimes/'))
				? Promise.reject(new Error('no route to host'))
				: (call as (...a: unknown[]) => Promise<unknown>)(op, params, o)) as never;
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			{
				agent,
				db,
				fetch: okFetch,
				now,
				arch: 'x64',
				nodeExec: '/opt/node',
				pinNode: 'v22.11.0',
				settleMs: 0
			}
		);
		expect(out.status).toBe('ok');
		expect(getApp('shop', db)!.nodeVersion).toBeNull();
		expect(calls.find((c) => c.op === 'pm2.start')?.params).toMatchObject({
			interpreter: '/opt/node'
		});
	});

	it('clones, runs the recipe, switches, starts and records the deploy', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js',
				nodeEnv: 'development',
				env: { A: '1' }
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const lines: string[] = [];
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin', emit: (l) => lines.push(l) },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out).toMatchObject({
			status: 'ok',
			commit: 'abc123',
			releaseDir: '/srv/apps/shop/releases/20261214-150000'
		});
		const steps = calls
			.filter((c) => c.op === 'job.runSteps')
			.flatMap((c) => (c.params as { steps: { name: string }[] }).steps.map((s) => s.name));
		expect(steps.slice(0, 8)).toEqual([
			'clone',
			'commit',
			'submodules',
			'inspect',
			'env-file',
			'install',
			'build',
			'prune'
		]);
		const start = calls.find((c) => c.op === 'pm2.start')!.params as {
			env: Record<string, string>;
			interpreter: string;
			user: string;
		};
		// the app's run mode reaches the process (and the install/build steps through the runner)
		expect(start.env).toEqual({
			// the app's own Node first: a start script may run `next start` and the like
			PATH: '/opt:/opt/atc-server/current/install/pm-bin:/usr/local/bin:/usr/bin:/bin',
			NODE_ENV: 'development',
			PORT: '4000',
			A: '1'
		});
		expect(start).toMatchObject({ interpreter: '/opt/node', user: 'app-shop' });
		expect(getApp('shop', db)!.currentRelease).toBe('/srv/apps/shop/releases/20261214-150000');
		const [dep] = listDeploys('shop', 5, db);
		expect(dep).toMatchObject({ status: 'ok', commit: 'abc123', kind: 'git', actor: 'admin' });
		expect(dep.log).toContain('[install] ran install');
		expect(lines.at(-1)).toBe('== done');
	});
	it('records the commit of a deploy that failed after the clone', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const { agent } = fakeAgent({ stepFail: 'submodules' });
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out).toMatchObject({ status: 'failed', commit: 'abc123' });
	});
	it(
		'rolls back to the previous release when the health check fails',
		{ timeout: 15_000 },
		async () => {
			const db = freshDb();
			createApp(
				appInput.parse({
					name: 'Shop',
					source: { kind: 'archive' },
					script: 'index.js',
					healthTimeoutMs: 5000,
					healthPath: '/health'
				}),
				db
			);
			setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
			const { agent, calls } = fakeAgent();
			const out = await runDeploy(
				getApp('shop', db)!,
				{ kind: 'archive', actor: 'admin', archivePath: '/srv/apps/shop/uploads/a.zip' },
				{
					agent,
					db,
					fetch: upAfterStarts(calls, 2),
					now,
					arch: 'x64',
					nodeExec: '/opt/node',
					settleMs: 0
				}
			);
			expect(out.status).toBe('rolled_back');
			expect(out.error).toContain('health check failed');
			const links = calls
				.filter((c) => c.op === 'job.runSteps')
				.map(
					(c) =>
						(c.params as { steps: { name: string; args: string[] }[] }).steps.find(
							(s) => s.name === 'link'
						)?.args[1]
				)
				.filter(Boolean);
			expect(links).toEqual([
				'/srv/apps/shop/releases/20261214-150000',
				'/srv/apps/shop/releases/old'
			]);
			expect(calls.filter((c) => c.op === 'pm2.start')).toHaveLength(2);
			expect(getApp('shop', db)!.currentRelease).toBe('/srv/apps/shop/releases/old');
			expect(listDeploys('shop', 5, db)[0]).toMatchObject({ status: 'rolled_back' });
		}
	);
	// the version a repository asks for may not be on the server yet
	it('downloads the Node version of the app before the deploy when it is missing', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Api',
				source: { kind: 'git', url: 'git@github.com:acme/api.git', branch: 'main' },
				script: 'index.js',
				nodeVersion: 'v22.11.0'
			}),
			db
		);
		const bin = '/opt/atc-server/runtimes/node-v22.11.0-linux-x64/bin/node';
		const { agent, calls } = fakeAgent({ missing: bin });
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('ok');
		const ops = calls.map((c) => c.op);
		expect(ops.indexOf('runtime.install')).toBeGreaterThan(-1);
		expect(ops.indexOf('runtime.install')).toBeLessThan(ops.indexOf('job.runSteps'));
		expect(calls.find((c) => c.op === 'runtime.install')?.params).toEqual({ version: 'v22.11.0' });
		// installed: the next deploy does not download it again
		const again = fakeAgent();
		await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{
				agent: again.agent,
				db,
				fetch: okFetch,
				now,
				arch: 'x64',
				nodeExec: '/opt/node',
				settleMs: 0
			}
		);
		expect(again.calls.some((c) => c.op === 'runtime.install')).toBe(false);
	});

	it('links shared paths into the release before switching to it', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js',
				sharedPaths: ['uploads', 'prisma/app.db']
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('ok');
		const runs = calls
			.filter((c) => c.op === 'job.runSteps')
			.map((c) => (c.params as { steps: { name: string; args: string[] }[] }).steps);
		expect(runs.map((r) => r[0].name)).toEqual([
			'clone',
			'submodules',
			'inspect',
			'shared',
			'env-file',
			'install',
			'link',
			'prune'
		]);
		const script = runs[3][0].args[1];
		expect(script).toContain("for p in 'uploads' 'prisma/app.db'; do");
		expect(script).toContain("dir='/srv/apps/shop'; rel=");
		expect(script).toContain('mode=fresh');
		expect(script).toContain('ln -sfn "$s" "$r"');
	});
	// audit 2026-12-23: every release was treated as freshly fetched; going back to one that held the
	// app's own files removed them whenever shared/ had the path
	it('tells the script whose copy counts: a fetched release, the running one, one gone back to', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js',
				sharedPaths: ['uploads']
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const at = (iso: string) => ({
			agent,
			db,
			fetch: okFetch,
			now: () => new Date(iso),
			arch: 'x64' as const,
			nodeExec: '/opt/node',
			settleMs: 0
		});
		const scripts = () =>
			calls
				.filter((c) => c.op === 'job.runSteps')
				.flatMap((c) => (c.params as { steps: { name: string; args: string[] }[] }).steps)
				.filter((step) => step.name === 'shared')
				.map((step) => step.args[1]);
		const first = await runDeploy(row, { kind: 'git', actor: 'a' }, at('2026-12-14T15:00:00Z'));
		const second = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			at('2026-12-14T16:00:00Z')
		);
		await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'rollback', actor: 'a', releaseDir: first.releaseDir! },
			at('2026-12-14T17:00:00Z')
		);
		const [one, two, back] = scripts();
		// nothing runs yet: nothing to leave behind
		expect(one).toContain("mode=fresh; live=''");
		// the running release is looked at: what it holds of its own would be left behind
		expect(two).toContain(`mode=fresh; live='${first.releaseDir}'`);
		expect(two).toContain(`keep="$dir/shared/.replaced/"'${second.releaseDir!.split('/').pop()}'`);
		// going back: the old release may hold the app's files; the one that is left is named too
		expect(back).toContain(`rel='${first.releaseDir}'; mode=back; live='${second.releaseDir}'`);
	});
	it('says which path holds the files when the shared step refuses, and touches nothing', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'git@github.com:acme/shop.git', branch: 'main' },
				script: 'index.js',
				sharedPaths: ['uploads', 'data']
			}),
			db
		);
		const first = fakeAgent();
		const live = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			{
				agent: first.agent,
				db,
				fetch: okFetch,
				now,
				arch: 'x64',
				nodeExec: '/opt/node',
				settleMs: 0
			}
		);
		expect(live.status).toBe('ok');
		const { agent, calls } = fakeAgent({
			stepFail: 'shared',
			says: {
				shared: [
					'!! uploads: the running release holds files of its own here, not the kept copy',
					'!! make these paths persistent on the overview of the app first; nothing was changed'
				]
			}
		});
		const out = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			{
				agent,
				db,
				fetch: okFetch,
				now: () => new Date('2026-12-14T16:00:00Z'),
				arch: 'x64',
				nodeExec: '/opt/node',
				settleMs: 0
			}
		);
		expect(out.status).toBe('failed');
		expect(out.error).toBe(
			'uploads: files of the app are still inside the running release; make the path persistent on the overview of the app first, then deploy again'
		);
		expect(calls.some((c) => c.op === 'pm2.start')).toBe(false);
		expect(getApp(row.id, db)!.currentRelease).toBe(live.releaseDir);
		// any other failure of the step keeps its own words
		const other = fakeAgent({ stepFail: 'shared' });
		const plain = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			{
				agent: other.agent,
				db,
				fetch: okFetch,
				now: () => new Date('2026-12-14T17:00:00Z'),
				arch: 'x64',
				nodeExec: '/opt/node',
				settleMs: 0
			}
		);
		expect(plain.error).toBe('step "shared" failed');
	});

	it('fails the deploy and rolls back when the process dies right after start', async () => {
		const db = freshDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				script: 'index.js',
				healthPath: null
			}),
			db
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
		const { agent, calls } = fakeAgent({ crash: true });
		const lines: string[] = [];
		const out = await runDeploy(
			getApp('shop', db)!,
			{
				kind: 'archive',
				actor: 'admin',
				archivePath: '/srv/apps/shop/uploads/a.zip',
				emit: (l) => lines.push(l)
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('rolled_back');
		expect(out.error).toBe('process app-shop restarted 16 times right after start (errored)');
		expect(lines).toContain("[app-shop] Error: Cannot find module '.prisma/client'");
		// never the errors of an earlier start
		expect(calls.find((c) => c.op === 'pm2.logs')!.params).toMatchObject({ sinceStart: true });
		expect(calls.filter((c) => c.op === 'pm2.start')).toHaveLength(2);
		expect(getApp('shop', db)!.currentRelease).toBe('/srv/apps/shop/releases/old');
	});
	// audit 2026-12-23: a question to pm2 that stayed without an answer, and a process pm2 did not
	// have at all, both passed the check; without a health path the deploy was "ok" on no evidence
	it.each([
		[
			'pm2 does not say',
			new Error('timeout'),
			/the state of process app-shop could not be read: timeout/
		],
		['pm2 has no such process', { processes: [] }, /process app-shop is not in pm2 after start/]
	])('does not call a deploy good when %s', async (_case, answer, why) => {
		const db = freshDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				script: 'index.js',
				healthPath: null
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const real = agent.call.bind(agent);
		agent.call = ((op: string, params: unknown, o?: unknown) =>
			op === 'pm2.describe'
				? (calls.push({ op, params }),
					answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer))
				: (real as (...a: unknown[]) => Promise<unknown>)(op, params, o)) as typeof agent.call;
		const out = await runDeploy(
			getApp('shop', db)!,
			{ kind: 'archive', actor: 'admin', archivePath: '/srv/apps/shop/uploads/a.zip' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('failed');
		expect(out.error).toMatch(why);
		// asked again before anything was concluded from the silence
		if (answer instanceof Error)
			expect(calls.filter((c) => c.op === 'pm2.describe')).toHaveLength(3);
	});

	// audit 2026-12-23: a process the new release no longer has stayed in pm2 when its removal
	// failed, running the old code on, under a log line that said "removing" and a deploy "ok"
	it('fails when a process the release no longer has cannot be removed', async () => {
		const db = freshDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				script: 'index.js',
				healthPath: null
			}),
			db
		);
		const { agent } = fakeAgent({ running: ['app-shop', 'app-shop:worker'] });
		const real = agent.call.bind(agent);
		agent.call = ((op: string, params: { name?: string }, o?: unknown) =>
			op === 'pm2.action' && params.name === 'app-shop:worker'
				? Promise.reject(new Error('pm2 daemon is busy'))
				: (real as (...a: unknown[]) => Promise<unknown>)(op, params, o)) as typeof agent.call;
		const lines: string[] = [];
		const out = await runDeploy(
			getApp('shop', db)!,
			{
				kind: 'archive',
				actor: 'admin',
				archivePath: '/srv/apps/shop/uploads/a.zip',
				emit: (l) => lines.push(l)
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(lines).toContain('-- removing app-shop:worker');
		expect(out.status).not.toBe('ok');
		expect(out.error).toContain('process app-shop:worker was not removed: pm2 daemon is busy');
	});

	// regression: going back only switched and started the previous release; it counted as rolled
	// back even when that one did not answer either
	it('says the deploy failed when the release gone back to does not come back healthy', async () => {
		const db = freshDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'archive' },
				script: 'index.js',
				healthPath: null
			}),
			db
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
		const { agent } = fakeAgent({ crash: 'both' });
		const lines: string[] = [];
		const out = await runDeploy(
			getApp('shop', db)!,
			{
				kind: 'archive',
				actor: 'admin',
				archivePath: '/srv/apps/shop/uploads/a.zip',
				emit: (l) => lines.push(l)
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('failed');
		expect(out.error).toContain('the previous release did not come back healthy either');
		expect(lines.some((l) => l.startsWith('!! rollback failed'))).toBe(true);
		expect(listDeploys('shop', 5, db)[0]).toMatchObject({ status: 'failed' });
	});
	it('clones an account repository with its token, out of reach of the app user', async () => {
		const db = freshDb();
		const now2 = now().toISOString();
		db.insert(gitAccount)
			.values({
				id: 'acme',
				provider: 'github',
				login: 'acme',
				tokenEnc: encryptSecret('ghp_secret'),
				tokenKind: 'pat',
				scopes: 'repo',
				status: 'ok',
				createdAt: now2,
				updatedAt: now2
			})
			.run();
		const url = 'git@github.com:acme/shop.git';
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url, branch: 'main', accountId: 'acme', repo: 'acme/shop' },
				script: 'index.js'
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const lines: string[] = [];
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin', emit: (l) => lines.push(l) },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out).toMatchObject({ status: 'ok', commit: 'abc123' });
		type Run = {
			user: string;
			cwd: string;
			env: Record<string, string>;
			steps: { name: string; args: string[] }[];
		};
		const runs = calls.filter((c) => c.op === 'job.runSteps').map((c) => c.params as Run);
		const token = Buffer.from('x-access-token:ghp_secret').toString('base64');
		const holders = runs.filter((r) => JSON.stringify(r).includes(token));
		expect(holders).toHaveLength(1);
		// neither the app's account nor the panel's, which may talk to the root agent (review)
		expect(holders[0].user).toBe('atc-git');
		expect(JSON.stringify(holders[0].steps)).not.toContain(token);
		expect(holders[0].env).toMatchObject({ GIT_CONFIG_GLOBAL: '/dev/null', HOME: '/nonexistent' });
		// it works in a directory of its own; the app user clones from there
		expect(holders[0].cwd).toBe('/srv/atc-git/shop');
		const clone = runs.find((r) => r.steps[0].name === 'clone')!;
		expect(clone).toMatchObject({
			user: 'app-shop',
			// regression: the clone smudged files in Git LFS through the mirror's address, which git-lfs
			// refused; they are copied out of the mirror afterwards
			env: {
				GIT_CONFIG_GLOBAL: '/srv/atc-git/shop/gitconfig',
				GIT_LFS_SKIP_SMUDGE: '1',
				ATC_LFS_STORE: '/srv/atc-git/shop/repo.git/lfs'
			}
		});
		expect(clone.steps[0].args).toContain('https://github.com/acme/shop.git');
		expect(lines.join()).not.toContain(token);
	});
	it('gives the recipe steps the variables of the app', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js',
				env: { SESSION_SECRET: 's3cret' }
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const deps = {
			agent,
			db,
			fetch: okFetch,
			now,
			arch: 'x64',
			nodeExec: '/opt/node',
			settleMs: 0
		} as const;
		const recipeEnv = () =>
			calls
				.filter((c) => c.op === 'job.runSteps')
				.map((c) => c.params as { steps: { name: string }[]; env: Record<string, string> })
				.filter((p) => p.steps.some((s) => s.name === 'build'))
				.map((p) => p.env.SESSION_SECRET);
		await runDeploy(row, { kind: 'git', actor: 'admin' }, deps);
		expect(recipeEnv()).toEqual(['s3cret']);
		const archivePath = '/srv/apps/shop/uploads/a.zip';
		await runDeploy(row, { kind: 'archive', actor: 'admin', archivePath }, deps);
		expect(recipeEnv()).toEqual(['s3cret', 's3cret']);
	});
	it('fails without rollback when a recipe step fails on the first deploy', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const { agent, calls } = fakeAgent({ stepFail: 'build' });
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('failed');
		expect(out.error).toBe('step "build" failed');
		expect(calls.some((c) => c.op === 'pm2.start')).toBe(false);
		expect(getApp('shop', db)!.currentRelease).toBeNull();
		// what was fetched for it goes as well
		expect(calls.find((c) => c.op === 'fs.delete')?.params).toMatchObject({
			paths: ['/srv/apps/shop/releases/20261214-150000']
		});
	});
	// regression: a build that failed "rolled back", which restarted the live app for nothing (and
	// started one that was stopped)
	it('does not touch the live release when a deploy fails before the switch', async () => {
		const db = freshDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
		const { agent, calls } = fakeAgent({ stepFail: 'build' });
		const out = await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'admin' },
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('failed');
		expect(calls.some((c) => c.op === 'pm2.start' || c.op === 'pm2.action')).toBe(false);
		expect(JSON.stringify(calls)).not.toContain('"switch"');
		expect(listDeploys('shop', 1, db)[0].switchedAt).toBeNull();
	});
	it('ends as stopped when the user stops it, and leaves the live release alone', async () => {
		const db = freshDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/old', db);
		const stop = new AbortController();
		const { agent, calls } = fakeAgent();
		const out = await runDeploy(
			getApp('shop', db)!,
			{
				kind: 'git',
				actor: 'admin',
				signal: stop.signal,
				emit: (l) => l.includes('ran build') && stop.abort()
			},
			{ agent, db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 }
		);
		expect(out.status).toBe('cancelled');
		expect(calls.some((c) => c.op === 'pm2.start')).toBe(false);
		expect(getApp('shop', db)!.currentRelease).toBe('/srv/apps/shop/releases/old');
	});
	it('saves the databases before the steps and stops there when that fails', async () => {
		const db = freshDb();
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		setBackupBeforeDeploy('shop', true, db);
		const deps = { db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 };
		const saved = { dumps: [{ database: 'd', name: 'D' }], files: [], folder: null };
		const good = fakeAgent();
		await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'admin' },
			{ ...deps, agent: good.agent, saveDatabases: () => Promise.resolve(saved) }
		);
		expect(JSON.parse(listDeploys('shop', 1, db)[0].dbChange!)).toEqual({ steps: [], ...saved });
		const bad = fakeAgent();
		const out = await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'admin' },
			{
				...deps,
				agent: bad.agent,
				saveDatabases: () => Promise.reject(new Error('dump exited with 1'))
			}
		);
		expect(out).toMatchObject({ status: 'failed', error: 'dump exited with 1' });
		expect(JSON.stringify(bad.calls)).not.toContain('"install"');
	});
	// the user asked: a deploy that is not meant to start the app links the release and stops there
	it('leaves the app as it is when start after deploy is off', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		const deps = { db, fetch: okFetch, now, arch: 'x64', nodeExec: '/opt/node', settleMs: 0 };
		const first = fakeAgent();
		await runDeploy(row, { kind: 'git', actor: 'admin' }, { ...deps, agent: first.agent });
		expect(first.calls.some((c) => c.op === 'pm2.start')).toBe(true);
		expect(lastStartedWith('shop', db)).toBe('index.js');

		setStartAfterDeploy('shop', false, db);
		const off = fakeAgent();
		const out = await runDeploy(
			getApp('shop', db)!,
			{ kind: 'git', actor: 'admin' },
			{ ...deps, agent: off.agent }
		);
		expect(out.status).toBe('ok');
		expect(off.calls.some((c) => c.op === 'pm2.start')).toBe(false);
		expect(getApp('shop', db)!.currentRelease).toBe(out.releaseDir);
		// what the page shows comes from the last deploy that started something
		expect(lastStartedWith('shop', db)).toBe('index.js');
	});
	// regression: "restart" was a plain pm2 restart, so variables saved on the Environment tab never
	// reached the process until the next deploy
	it('a restart starts the current release with the saved environment', async () => {
		const db = freshDb();
		const row = createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js',
				env: { A: '1' }
			}),
			db
		);
		await expect(restartCurrent(row, { agent: fakeAgent().agent, db })).rejects.toThrow(
			'no release'
		);
		setCurrentRelease('shop', '/srv/apps/shop/releases/r1', db);
		const saved = getApp('shop', db)!;
		updateApp(
			'shop',
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop', branch: 'main' },
				script: 'index.js',
				port: saved.port,
				env: { A: '2', B: 'new' }
			}),
			db
		);
		const { agent, calls } = fakeAgent();
		const names = await restartCurrent(getApp('shop', db)!, {
			agent,
			db,
			arch: 'x64',
			nodeExec: '/opt/node'
		});
		expect(names).toEqual(['app-shop']);
		const start = calls.find((c) => c.op === 'pm2.start')!.params as {
			env: Record<string, string>;
			replace: boolean;
		};
		expect(start.env).toMatchObject({ A: '2', B: 'new', PORT: String(saved.port) });
		expect(start.replace).toBe(true);
		expect(calls.some((c) => c.op === 'pm2.save')).toBe(true);
		// audit 2026-12-26: a variable that was deleted came back out of the file of the release
		const wrote = calls.find((c) => JSON.stringify(c.params).includes(ENV_KEYS_VAR))!;
		expect(calls.indexOf(wrote)).toBeLessThan(calls.findIndex((c) => c.op === 'pm2.start'));
		expect(wrote.params).toMatchObject({
			env: { [ENV_KEYS_VAR]: 'A,B' },
			steps: [{ cwd: '/srv/apps/shop/releases/r1' }]
		});
	});
});

describe('a deploy without a gap', () => {
	// what a test before left in memory is not this one's
	beforeEach(() => {
		for (const { id } of setAsidePorts()) forgetStandby(id, freshDb());
	});
	const OLD = '/srv/apps/shop/releases/old';
	const setup = (healthPath: string | null = '/') => {
		const db = freshDb();
		const input = { name: 'Shop', source: { kind: 'archive' }, script: 'index.js', healthPath };
		createApp(appInput.parse({ ...input, healthTimeoutMs: 5000 }), db);
		setCurrentRelease('shop', OLD, db);
		setZeroDowntime('shop', true, db);
		const { agent, calls } = fakeAgent();
		const order: string[] = [];
		const lines: string[] = [];
		const call = agent.call.bind(agent) as (...a: unknown[]) => Promise<unknown>;
		agent.call = ((op: string, p: Record<string, unknown>, o?: unknown) => {
			if (op === 'pm2.start') order.push(`start ${p.name as string}`);
			if (op === 'pm2.action') order.push(`${p.action as string} ${p.name as string}`);
			if (op === 'fs.delete' && JSON.stringify(p).includes('/releases/'))
				order.push('delete release');
			return call(op, p, o);
		}) as typeof agent.call;
		const run = (over: Record<string, unknown> = {}, signal?: AbortSignal) =>
			runDeploy(
				getApp('shop', db)!,
				{
					kind: 'archive',
					actor: 'admin',
					archivePath: '/srv/apps/shop/uploads/a.zip',
					signal,
					emit: (l) => lines.push(l)
				},
				{
					agent,
					db,
					fetch: okFetch,
					arch: 'x64',
					nodeExec: '/opt/node',
					settleMs: 0,
					drainMs: 0,
					freePort: (id: string) => {
						setAsideFor(id, 3999, db);
						return Promise.resolve(3999);
					},
					guard: () => Promise.resolve(null),
					route: (id: string, port: number | null) =>
						routeApp(id, port, () => Promise.resolve(order.push(`route ${port ?? 'own'}`))),
					...over
				}
			);
		return { db, agent, calls, order, lines, run };
	};
	/** Answers per port. */
	const byPort = (answers: Record<number, typeof fetch>) =>
		((url: string | URL, init?: RequestInit) =>
			answers[Number(new URL(url).port)](url, init)) as typeof fetch;

	it('moves the visitors to the checked release while the process of the app is made anew', async () => {
		const { db, calls, order, run } = setup();
		const out = await run();
		expect(out.status).toBe('ok');
		expect(order).toEqual([
			'start app-shop:atc-standby',
			'route 3999',
			'start app-shop',
			'route own',
			'delete app-shop:atc-standby'
		]);
		const [beside, own] = calls
			.filter((c) => c.op === 'pm2.start')
			.map((c) => c.params as { cwd: string; env: { PORT: string } });
		// from the release itself: `current` still leads to the live one
		expect(beside).toMatchObject({ cwd: out.releaseDir, env: { PORT: '3999' } });
		expect(own.cwd).toBe('/srv/apps/shop/current');
		expect(own.env.PORT).toBe(String(getApp('shop', db)!.port));
		expect(out.processNames).toEqual(['app-shop']);
		expect(standbyPort('shop')).toBeUndefined();
	});

	it(
		'leaves the live release and its visitors alone when the new one is not healthy',
		{ timeout: 20_000 },
		async () => {
			const { db, order, run } = setup();
			const out = await run({ fetch: byPort({ 3999: downFetch }) });
			expect(out.status).toBe('failed');
			expect(out.error).toContain('beside the live one');
			expect(order).toEqual([
				'start app-shop:atc-standby',
				'delete app-shop:atc-standby',
				'delete release'
			]);
			expect(getApp('shop', db)!.currentRelease).toBe(OLD);
		}
	);

	it(
		'keeps the visitors on the checked release until the previous one is back',
		{ timeout: 20_000 },
		async () => {
			const { db, order, run } = setup();
			const port = getApp('shop', db)!.port;
			let starts = 0;
			const out = await run({
				fetch: byPort({
					3999: okFetch,
					[port]: (...a: Parameters<typeof fetch>) => {
						starts = order.filter((o) => o === 'start app-shop').length;
						return starts > 1 ? okFetch(...a) : downFetch(...a);
					}
				})
			});
			expect(out.status).toBe('rolled_back');
			// the folder goes last: the stand-in runs from it
			expect(order).toEqual([
				'start app-shop:atc-standby',
				'route 3999',
				'start app-shop',
				'start app-shop',
				'route own',
				'delete app-shop:atc-standby',
				'delete release'
			]);
		}
	);

	// audit 2026-12-26: "stop" in the last check left the note that the app works on its own port,
	// from the release that goes: the visitors were sent to a port the previous one is dead on
	it('keeps the visitors with the stand-in when a stop is followed by a dead previous release', async () => {
		const { db, order, run } = setup();
		const port = getApp('shop', db)!.port;
		const stop = new AbortController();
		let own = 0;
		const answers = byPort({
			3999: okFetch,
			[port]: (...a: Parameters<typeof fetch>) => {
				if (own++ > 0) return downFetch(...a);
				stop.abort();
				return okFetch(...a);
			}
		});
		const out = await run({ fetch: answers }, stop.signal);
		expect(out.error).toContain('stopped by the user');
		expect(order).not.toContain('route own');
		expect(standbyPort('shop')).toBe(3999);
	}, 20_000);

	// audit 2026-12-26
	it('asks the health path that is saved when it starts, not when the build began', async () => {
		const { db, agent, run } = setup('/wrong');
		const asked: string[] = [];
		const call = agent.call.bind(agent) as (...a: unknown[]) => Promise<unknown>;
		agent.call = ((op: string, ...a: unknown[]) => {
			if (op === 'fs.extract')
				db.update(app).set({ healthPath: '/right' }).where(eq(app.id, 'shop')).run();
			return call(op, ...a);
		}) as typeof agent.call;
		const f = ((url: string | URL) => {
			asked.push(new URL(url).pathname);
			return Promise.resolve(new Response('', { status: 200 }));
		}) as typeof fetch;
		expect((await run({ fetch: f })).status).toBe('ok');
		expect([...new Set(asked)]).toEqual(['/right']);
	});

	// audit 2026-12-26: "start after deploy" off, five deploys later its folder was gone
	it('keeps the release the app still runs from when a deploy does not start it', async () => {
		const { db, agent, calls, run } = setup();
		db.update(app).set({ startAfterDeploy: false }).where(eq(app.id, 'shop')).run();
		const call = agent.call.bind(agent) as (...a: unknown[]) => Promise<unknown>;
		agent.call = ((op: string, p: { paths?: string[] }, o: unknown) => {
			if (op === 'pm2.list')
				return Promise.resolve({ processes: [{ name: 'app-shop', status: 'online', pid: 77 }] });
			if (op === 'fs.realpath')
				return Promise.resolve({
					paths: p.paths!.map((x) => x.replace('/proc/77/cwd', '/srv/apps/shop/releases/r1/web'))
				});
			return call(op, p, o);
		}) as typeof agent.call;
		expect((await run()).status).toBe('ok');
		const last = calls.filter((c) => c.op === 'job.runSteps').at(-1)!;
		expect(JSON.stringify(last.params)).toContain("'releases/r1/'");
	});

	it('goes on in place without a health check, and when Caddy does not take the change', async () => {
		const bare = setup(null);
		expect((await bare.run()).status).toBe('ok');
		expect(bare.order).toEqual(['start app-shop']);
		const refused = setup();
		const route = (id: string, port: number | null) =>
			routeApp(id, port, () => Promise.reject(new Error('caddy says no')));
		expect((await refused.run({ route })).status).toBe('ok');
		// the list of the fake pm2 never forgets a name: it is asked to go twice
		expect([...new Set(refused.order)]).toEqual([
			'start app-shop:atc-standby',
			'delete app-shop:atc-standby',
			'start app-shop'
		]);
		expect(standbyPort('shop')).toBeUndefined();
	});

	it('keeps the stand-in while Caddy does not take the way back; the next deploy ends it', async () => {
		const { db, order, lines, run } = setup();
		const oneWay = (id: string, port: number | null) =>
			routeApp(id, port, () =>
				port === null ? Promise.reject(new Error('caddy is away')) : Promise.resolve()
			);
		expect((await run({ route: oneWay })).status).toBe('ok');
		expect(order).toEqual(['start app-shop:atc-standby', 'start app-shop']);
		expect(lines.some((l) => l.includes('app-shop:atc-standby stays'))).toBe(true);
		expect(standbyPort('shop')).toBe(3999);
		order.length = 0;
		// the visitors are with it still: the app is started anew under them, and then it goes
		expect((await run()).status).toBe('ok');
		expect(order).toEqual(['start app-shop', 'route own', 'delete app-shop:atc-standby']);
		expect(standbyPort('shop')).toBeUndefined();
		expect(keptStandbys(db)).toEqual({});
	});

	describe('when neither release answers on the port of the app', () => {
		/** Healthy beside the live one, dead on the port of the app; `own`: what is there now. */
		const dead = async () => {
			const s = setup();
			const port = getApp('shop', s.db)!.port;
			const own = { fetch: downFetch };
			const f = byPort({ 3999: okFetch, [port]: (...a) => own.fetch(...a) });
			const out = await s.run({ fetch: f });
			return { ...s, own, f, out };
		};
		const tend = (s: Awaited<ReturnType<typeof dead>>, over = {}) =>
			tendStandbys({
				agent: s.agent,
				db: s.db,
				fetch: s.f,
				drainMs: 0,
				apartMs: 0,
				guard: () => Promise.resolve(null),
				route: (id, port) =>
					routeApp(id, port, () => Promise.resolve(s.order.push(`route ${port ?? 'own'}`))),
				...over
			});

		// regression: the ends of two deploys looked one right after the other, and two answers within
		// a moment passed for an app that works again
		it('counts two answers only when some time lies between them, and looks once at a time', async () => {
			const s = await dead();
			s.order.length = 0;
			s.own.fetch = okFetch;
			const looks = vi.fn(okFetch);
			const over = { apartMs: 60_000, fetch: looks };
			await Promise.all([tend(s, over), tend(s, over)]);
			expect(looks).toHaveBeenCalledTimes(1);
			for (let i = 0; i < 3; i++) await tend(s, over);
			expect(s.order).toEqual([]);
			expect(standbyPort('shop')).toBe(3999);
			await tend(s);
			expect(s.order).toEqual(['route own', 'delete app-shop:atc-standby']);
		});

		// regression: a deploy began to change the processes while the look took the stand-in away
		it('is not looked at while its processes are at work, and a deploy waits for the look', async () => {
			const s = await dead();
			s.order.length = 0;
			s.own.fetch = okFetch;
			await inAppTurn('shop', () => tend(s));
			await tend(s);
			expect(s.order).toEqual([]);
			let go = () => undefined as void;
			const held = new Promise<void>((r) => (go = r));
			const route = (id: string, port: number | null) =>
				routeApp(id, port, () => held.then(() => void s.order.push(`route ${port ?? 'own'}`)));
			const look = tend(s, { route });
			await vi.waitFor(() => expect(standbyPort('shop')).toBeUndefined());
			const calls = vi.spyOn(s.agent, 'call');
			const deploy = s.run({ fetch: s.f });
			await atRest(() => calls.mock.calls.length);
			expect(s.order).toEqual([]);
			go();
			await look;
			expect((await deploy).status).toBe('ok');
			// the look has ended the old stand-in before the deploy makes its own
			expect(s.order.slice(0, 3)).toEqual([
				'route own',
				'delete app-shop:atc-standby',
				'start app-shop:atc-standby'
			]);
		});

		it('leaves the visitors with the checked one, until the app answers twice', async () => {
			const s = await dead();
			expect(s.out.status).toBe('failed');
			expect(s.out.error).toContain('the visitors stay with the new release');
			expect(s.lines.filter((l) => l.includes('the visitors stay with /'))).toHaveLength(1);
			// neither the way back nor the stand-in or the folder it runs from went
			expect(s.order).toEqual([
				'start app-shop:atc-standby',
				'route 3999',
				'start app-shop',
				'start app-shop'
			]);
			expect(standbyPort('shop')).toBe(3999);
			expect(Object.keys(keptStandbys(s.db))).toEqual(['shop']);
			s.order.length = 0;
			await tend(s);
			s.own.fetch = okFetch;
			await tend(s);
			expect(s.order).toEqual([]);
			await tend(s);
			expect(s.order).toEqual(['route own', 'delete app-shop:atc-standby']);
			expect(standbyPort('shop')).toBeUndefined();
			expect(keptStandbys(s.db)).toEqual({});
		});

		// regression: a program that took the port and answered 200 there would have got the visitors
		it('does not go to another program that answers on the port of the app', async () => {
			const s = await dead();
			const call = s.agent.call.bind(s.agent) as (...a: unknown[]) => Promise<unknown>;
			s.agent.call = ((op: string, ...a: unknown[]) =>
				op === 'net.listener'
					? Promise.resolve({ listening: 1, strangers: ['app-other'] })
					: call(op, ...a)) as never;
			s.own.fetch = okFetch;
			for (let i = 0; i < 3; i++) await tend(s);
			expect(standbyPort('shop')).toBe(3999);
			const out = await s.run({ fetch: s.f });
			expect(out.status).toBe('failed');
			expect(out.error).toContain('answered by a program that is not the app');
			s.db.update(app).set({ healthTimeoutMs: 1000 }).run();
			const again = { agent: s.agent, db: s.db, fetch: s.f, nodeExec: '/opt/node' };
			await expect(restartCurrent(getApp('shop', s.db)!, again)).rejects.toThrow('visitors stay');
			expect(standbyPort('shop')).toBe(3999);
			s.agent.call = call as never;
			await tend(s);
			await tend(s);
			expect(standbyPort('shop')).toBeUndefined();
		});

		// regression: a process pm2 did not let go of was forgotten with its port and its rules, or kept
		// as the one that has the visitors, which the next start of the panel sent back to it
		it('keeps its port while its process cannot be removed, and tries again', async () => {
			const s = await dead();
			s.own.fetch = okFetch;
			const call = s.agent.call.bind(s.agent) as (...a: unknown[]) => Promise<unknown>;
			const stuck = ((op: string, p: { action?: string }, ...a: unknown[]) =>
				op === 'pm2.action' && p.action === 'delete'
					? Promise.reject(new AgentError('exec_failed', 'pm2 is stuck'))
					: call(op, p, ...a)) as never;
			await tend(s, { agent: { call: stuck } });
			await tend(s, { agent: { call: stuck } });
			expect(s.order).toContain('route own');
			expect(standbyPort('shop')).toBeUndefined();
			expect(keptStandbys(s.db)).toEqual({});
			expect(setAsidePorts()).toEqual([{ id: 'shop', port: 3999 }]);
			// the panel starts anew: the visitors stay with the app, the port stays closed
			releasePort('shop', freshDb());
			expect(resumeStandbys(s.db)).toBe(0);
			expect(setAsidePorts()).toEqual([{ id: 'shop', port: 3999 }]);
			expect(standbyPort('shop')).toBeUndefined();
			const guarded: string[] = [];
			const guard = (id: string) => Promise.resolve((guarded.push(id), null));
			await tend(s, { guard });
			expect(setAsidePorts()).toEqual([]);
			expect(guarded).toEqual(['shop']);
			releasePort('shop', freshDb());
			resumeStandbys(s.db);
			expect(setAsidePorts()).toEqual([]);
		});

		// regression: only the memory of the panel knew the port of a deploy it ended in, and the rules
		// of the VPN no longer closed it at the next start while the process was still there
		it('stays closed after a panel that ended in the middle, until the process is gone', async () => {
			const s = setup();
			setAsideFor('shop', 3999, s.db);
			releasePort('shop', freshDb());
			resumeStandbys(s.db);
			expect(setAsidePorts()).toEqual([{ id: 'shop', port: 3999 }]);
			// the cut deploy is put right first
			const cut = {
				appId: 'shop',
				releaseDir: '/srv/apps/shop/releases/new',
				switched: true,
				wasRunning: true,
				state: 'waiting' as const,
				nextAt: '2026-12-26T00:00:00.000Z',
				createdAt: '2026-12-26T00:00:00.000Z'
			};
			s.db.insert(deployRecovery).values(cut).run();
			const deps = {
				agent: s.agent,
				db: s.db,
				fetch: okFetch,
				drainMs: 0,
				guard: () => Promise.resolve(null),
				route: (_: string, port: number | null) =>
					Promise.resolve(void s.order.push(`route ${port ?? 'own'}`))
			};
			await tendStandbys(deps);
			expect(s.order).toEqual([]);
			s.db.delete(deployRecovery).run();
			await tendStandbys(deps);
			// the web server may still lead to it: first the way back
			expect(s.order).toEqual(['route own', 'delete app-shop:atc-standby']);
			expect(setAsidePorts()).toEqual([]);
			expect(getSetting('standby_ports', s.db)).toBeUndefined();
		});

		// regression: a restart that waited for a deploy started the app as it had been before it
		it('is not in the way of a restart, which starts the app as it is at its turn', async () => {
			const s = setup();
			const old = getApp('shop', s.db)!;
			const deps = { agent: s.agent, db: s.db, fetch: okFetch, nodeExec: '/opt/node' };
			const deploy = await holdTurn(appTurnLater, 'shop');
			const restart = restartCurrent(old, deps);
			await settledNow();
			expect(s.order).toEqual([]);
			s.db.update(app).set({ port: 4555 }).run();
			await deploy.free();
			await restart;
			expect(s.order).toEqual(['start app-shop']);
			const start = s.calls.find((c) => c.op === 'pm2.start');
			expect(start?.params).toMatchObject({ env: { PORT: '4555' } });
			const removal = await holdTurn(appTurnLater, 'shop');
			const late = restartCurrent(old, deps);
			s.db.delete(app).run();
			const refused = expect(late).rejects.toThrow('the app is gone');
			await removal.free();
			await refused;
			expect(s.order).toEqual(['start app-shop']);
		});

		// regression: a deploy that failed while it was built looked after the stand-in without a turn
		it('is left to who has the app when a deploy fails before its own turn', async () => {
			const s = await dead();
			const restart = await holdTurn(appTurnLater, 'shop');
			let over = false;
			const call = s.agent.call.bind(s.agent) as (...a: unknown[]) => Promise<unknown>;
			let calls = 0;
			const broken = ((op: string, ...a: unknown[]) => {
				calls++;
				return op === 'job.runSteps' || op === 'fs.extract'
					? Promise.reject(new Error('the build broke'))
					: call(op, ...a);
			}) as never;
			const deploy = s.run({ agent: { call: broken } }).finally(() => (over = true));
			await atRest(() => calls);
			expect(over).toBe(false);
			// the restart sent the visitors back meanwhile: the deploy must not note the stand-in again
			forgetStandby('shop', s.db);
			await restart.free();
			expect((await deploy).status).toBe('failed');
			expect(keptStandbys(s.db)).toEqual({});
			expect(standbyPort('shop')).toBeUndefined();
		});

		it('is remembered by a panel that starts anew', async () => {
			const s = await dead();
			await routeApp('shop', null, () => Promise.resolve());
			releasePort('shop', freshDb());
			expect(resumeStandbys(s.db)).toBe(1);
			expect(standbyPort('shop')).toBe(3999);
			expect(setAsidePorts()).toEqual([{ id: 'shop', port: 3999 }]);
			s.own.fetch = okFetch;
			await tend(s);
			await tend(s);
			expect(standbyPort('shop')).toBeUndefined();
		});

		it('stays through the next deploy that fails, and ends with one that works', async () => {
			const s = await dead();
			s.order.length = 0;
			expect((await s.run({ fetch: s.f })).status).toBe('failed');
			// nothing is tried beside it, and the visitors never leave it
			expect(s.order.filter((o) => o.startsWith('route') || o.includes('standby'))).toEqual([]);
			s.own.fetch = okFetch;
			expect((await s.run({ fetch: s.f })).status).toBe('ok');
			expect(s.order.slice(-2)).toEqual(['route own', 'delete app-shop:atc-standby']);
			expect(standbyPort('shop')).toBeUndefined();
		});

		it('goes when it is no longer there itself, or its app is not', async () => {
			const s = await dead();
			const call = s.agent.call.bind(s.agent) as (...a: unknown[]) => Promise<unknown>;
			const gone = ((op: string, ...a: unknown[]) =>
				op === 'pm2.describe' ? Promise.resolve({ processes: [] }) : call(op, ...a)) as never;
			await tend(s, { agent: { call: gone } });
			expect(standbyPort('shop')).toBeUndefined();
			const other = await dead();
			other.db.delete(app).run();
			await tend(other);
			expect(standbyPort('shop')).toBeUndefined();
		});
	}, 60_000);

	it('starts in place when its port cannot be closed like the one of the app', async () => {
		const { order, lines, run } = setup();
		expect((await run({ guard: () => Promise.resolve('the firewall is off') })).status).toBe('ok');
		expect(order).toEqual(['start app-shop']);
		expect(lines.some((l) => l.includes('the firewall is off'))).toBe(true);
		expect(setAsidePorts()).toEqual([]);
	});

	it.each([
		[
			'another program',
			{ listening: 1, strangers: ['app-other'] },
			'not the app (account app-other)'
		],
		// regression: one of the app beside it, or an answer nobody could check, passed for the app
		['another program beside the app', { listening: 2, strangers: ['app-shop'] }, 'is not the app'],
		['nobody', { listening: 0, strangers: [] }, 'no program listens on port 3999'],
		['somebody the agent cannot tell', null, 'the agent is away']
	])('does not take the answer of %s on its port for the app', async (_, holds, said) => {
		const { agent, order, run } = setup();
		const call = agent.call.bind(agent) as (...a: unknown[]) => Promise<unknown>;
		agent.call = ((op: string, ...a: unknown[]) =>
			op !== 'net.listener'
				? call(op, ...a)
				: holds
					? Promise.resolve(holds)
					: Promise.reject(new Error('the agent is away'))) as never;
		const out = await run();
		expect(out.status).toBe('failed');
		expect(out.error).toContain(said);
		expect(order).not.toContain('route 3999');
	});

	it('gives several apps deployed at once a port each and mixes nothing up', async () => {
		const worlds = ['One', 'Two', 'Three'].map((name) => {
			const db = freshDb();
			const id = name.toLowerCase();
			const input = { name, source: { kind: 'archive' }, script: 'index.js', healthPath: '/' };
			createApp(appInput.parse(input), db);
			setCurrentRelease(id, `/srv/apps/${id}/releases/old`, db);
			setZeroDowntime(id, true, db);
			return { db, id, ...fakeAgent({ running: [`app-${id}`] }) };
		});
		const routed: string[] = [];
		const outs = await Promise.all(
			worlds.map(({ db, id, agent }) =>
				runDeploy(
					getApp(id, db)!,
					{ kind: 'archive', actor: 'admin', archivePath: `/srv/apps/${id}/uploads/a.zip` },
					{
						...{ agent, db, fetch: okFetch, arch: 'x64', nodeExec: '/opt/node' },
						...{ settleMs: 0, drainMs: 0, guard: () => Promise.resolve(null) },
						freePort: (to) => reservePort(to, db),
						route: (to, port) =>
							routeApp(to, port, () => Promise.resolve(routed.push(`${to} ${port ?? 'own'}`)))
					}
				)
			)
		);
		expect(outs.map((o) => o.status)).toEqual(['ok', 'ok', 'ok']);
		const ports = worlds.map(({ id, calls }) => {
			const beside = calls.find(
				(c) => c.op === 'pm2.start' && (c.params as { name: string }).name.endsWith('standby')
			)!.params as { env: { PORT: string } };
			expect(routed.filter((r) => r.startsWith(`${id} `))).toEqual([
				`${id} ${beside.env.PORT}`,
				`${id} own`
			]);
			return beside.env.PORT;
		});
		expect(new Set(ports).size).toBe(3);
		expect(setAsidePorts()).toEqual([]);
	});
});

describe('an app in a folder of its repository', () => {
	const deps = (db: ReturnType<typeof freshDb>, agent: AgentLike, at: string) => ({
		agent,
		db,
		fetch: okFetch,
		now: () => new Date(at),
		arch: 'x64' as const,
		nodeExec: '/opt/node',
		settleMs: 0
	});
	const make = (db: ReturnType<typeof freshDb>, extra: object) =>
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://git.test:8443/acme/shop.git', branch: 'main' },
				rootDir: 'apps/web',
				sharedPaths: ['uploads'],
				...extra
			}),
			db
		);
	const started = (calls: { op: string; params: unknown }[]) =>
		calls.filter((c) => c.op === 'pm2.start').at(-1)!.params as {
			cwd: string;
			script: string;
			args: string[];
			interpreter: string;
			env: Record<string, string>;
		};

	it('builds and starts there; an old release keeps the folder it was made with', async () => {
		const db = freshDb();
		const row = make(db, { script: 'index.js' });
		const { agent, calls } = fakeAgent();
		const first = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			deps(db, agent, '2026-12-14T15:00:00Z')
		);
		expect(first.status).toBe('ok');
		const steps = calls
			.filter((c) => c.op === 'job.runSteps')
			.flatMap(
				(c) => (c.params as { steps: { name: string; cwd?: string; args: string[] }[] }).steps
			);
		expect(steps.find((s) => s.name === 'build')?.cwd).toBe(`${first.releaseDir}/apps/web`);
		expect(steps.find((s) => s.name === 'shared')?.args[1]).toContain(
			`rel='${first.releaseDir}/apps/web'; mode=fresh`
		);
		expect(started(calls)).toMatchObject({
			cwd: '/srv/apps/shop/current/apps/web',
			script: '/srv/apps/shop/current/apps/web/index.js'
		});

		updateApp(
			row.id,
			{ ...appInput.parse({ name: 'Shop', source: { kind: 'archive' } }), script: 'index.js' },
			db
		);
		expect(currentRoot(getApp(row.id, db)!, db)).toBe(`${first.releaseDir}/apps/web`);
		await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'rollback', actor: 'a', releaseDir: first.releaseDir! },
			deps(db, agent, '2026-12-14T16:00:00Z')
		);
		expect(started(calls).cwd).toBe('/srv/apps/shop/current/apps/web');
	});

	it('says which folder is missing and leaves the live release alone', async () => {
		const db = freshDb();
		const row = make(db, { script: 'index.js' });
		const { agent, calls } = fakeAgent({
			missing: '/srv/apps/shop/releases/20261214-150000/apps/web'
		});
		const out = await runDeploy(
			row,
			{ kind: 'git', actor: 'a' },
			deps(db, agent, '2026-12-14T15:00:00Z')
		);
		expect(out).toMatchObject({ status: 'failed' });
		expect(out.error).toContain('"apps/web"');
		expect(calls.some((c) => c.op === 'pm2.start')).toBe(false);
	});

	it('starts with a command, through a shell, with the tools of the project', async () => {
		const db = freshDb();
		const row = make(db, { startCommand: 'python3 app.py --port "$PORT"' });
		const { agent, calls } = fakeAgent();
		await runDeploy(row, { kind: 'git', actor: 'a' }, deps(db, agent, '2026-12-14T15:00:00Z'));
		const s = started(calls);
		expect(s).toMatchObject({
			script: '/bin/bash',
			interpreter: 'none',
			args: ['-c', 'python3 app.py --port "$PORT"']
		});
		expect(s.env.PATH.split(':')[0]).toBe('/srv/apps/shop/current/apps/web/node_modules/.bin');
	});

	it('publishes a folder of the build', async () => {
		const db = freshDb();
		const row = make(db, { staticDir: 'docs/out' });
		const { agent, calls } = fakeAgent();
		await runDeploy(row, { kind: 'git', actor: 'a' }, deps(db, agent, '2026-12-14T15:00:00Z'));
		expect(started(calls)).toMatchObject({ args: ['docs/out'] });
		expect(started(calls).script).toMatch(/static-server\.mjs$/);
		const none = fakeAgent({
			missing: '/srv/apps/shop/releases/20261214-160000/apps/web/docs/out'
		});
		const out = await runDeploy(
			getApp(row.id, db)!,
			{ kind: 'git', actor: 'a' },
			deps(db, none.agent, '2026-12-14T16:00:00Z')
		);
		expect(out).toMatchObject({ status: 'rolled_back' });
		expect(out.error).toContain('"docs/out"');
	});
});

// audit 2026-12-23: going back to a release whose folder the pruning had removed made the folder
// anew, switched to it and replaced the running process before anything failed
describe('a release that is no longer on the disk', () => {
	it('is refused before anything is touched', async () => {
		const gone = '/srv/apps/shop/releases/20261201-000000';
		const { agent, calls } = fakeAgent({ missing: gone });
		await expect(needRelease({ kind: 'rollback', releaseDir: gone }, agent)).rejects.toThrow(
			'no longer on the disk'
		);
		expect(calls.map((c) => c.op)).toEqual(['fs.stat']);
		// a new release has no folder yet, and one that is there passes
		await expect(needRelease({ kind: 'git' }, agent)).resolves.toBeUndefined();
		await expect(
			needRelease({ kind: 'rollback', releaseDir: `${gone}-other` }, agent)
		).resolves.toBeUndefined();
	});
});

// audit 2026-12-23: the name came from the clock alone
describe('nextReleaseName', () => {
	it('is the time, and after the newest release known when the clock is behind it', () => {
		const now = new Date('2026-12-24T10:00:00Z');
		expect(nextReleaseName(now, null)).toBe('20261224-100000');
		expect(nextReleaseName(now, '/srv/apps/shop/releases/20261223-235959')).toBe('20261224-100000');
		expect(nextReleaseName(now, '/srv/apps/shop/releases/20261231-235959')).toBe('20270101-000000');
		expect(nextReleaseName(now, '/srv/apps/shop/releases/20261224-100000')).toBe('20261224-100001');
		// a folder that is no release name decides nothing
		expect(nextReleaseName(now, '/srv/apps/shop/releases/zz-by-hand')).toBe('20261224-100000');
		expect(latest('/a/releases/20261201-000000', '/a/releases/20261202-000000')).toBe(
			'/a/releases/20261202-000000'
		);
		expect(latest(null, '/a/releases/20261202-000000')).toBe('/a/releases/20261202-000000');
	});
});

describe('pruneStep', () => {
	it('keeps the set number of releases, and always the live one and the one before it', () => {
		expect(pruneStep(8).args[1]).toContain('head -n -8 ');
		expect(pruneStep(1).args[1]).toContain('head -n -2 ');
	});
});

describe('failedReleases', () => {
	// audit 2026-12-23: "a failed deploy's folder" was any folder with a failed record and no good
	// one. A going back or a restore that failed works in a release that ran before, also one this
	// server has no good record of (it came with a backup): the next deploy removed that release.
	it('names only what a deploy fetched and nothing ever ran from', () => {
		const db = freshDb();
		const at = (name: string) => `/srv/apps/shop/releases/${name}`;
		const row = (
			kind: 'git' | 'archive' | 'rollback' | 'restore' | 'resume',
			status: string,
			name: string
		) =>
			db
				.insert(deploy)
				.values({
					targetKind: 'app',
					targetId: 'shop',
					kind,
					status: status as 'ok',
					actor: 'a',
					startedAt: '2026-12-01T00:00:00.000Z',
					releaseDir: at(name)
				})
				.run();
		row('git', 'failed', 'fetched-and-failed');
		row('archive', 'cancelled', 'fetched-and-stopped');
		row('git', 'ok', 'good');
		row('rollback', 'failed', 'good');
		// no good record here: the release came with a backup, and going back to it failed once
		row('rollback', 'failed', 'from-a-backup');
		row('restore', 'failed', 'restored');
		row('git', 'failed', 'put-right-later');
		row('resume', 'ok', 'put-right-later');
		row('git', 'running', 'being-made');
		row('git', 'failed', 'live-now');
		expect(failedReleases('app', 'shop', at('live-now'), db).sort()).toEqual([
			'fetched-and-failed',
			'fetched-and-stopped'
		]);
		expect(failedReleases('site', 'shop', null, db)).toEqual([]);
	});

	it('takes a folder nobody has a record of for nobody’s', () => {
		expect(neverGood([])).toBe(false);
		expect(neverGood([{ kind: 'git', status: 'failed' }])).toBe(true);
		expect(
			neverGood([
				{ kind: 'git', status: 'failed' },
				{ kind: 'rollback', status: 'failed' }
			])
		).toBe(false);
	});
});
