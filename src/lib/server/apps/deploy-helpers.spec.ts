// The parts of a deploy that need no app: commands, install steps, the health check, release names.
import { okFetch, downFetch, statusFetch } from './deploy-testing.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseStatusList } from '#lib/apps.js';
import { deploy } from '#lib/server/db/schema.js';
import {
	failedReleases,
	neverGood,
	nextReleaseName,
	latest,
	releaseName
} from '#lib/server/apps/deploy-release.js';
import { healthCheck } from '#lib/server/apps/deploy-checks.js';
import { nodeBinFor } from '#lib/server/apps/deploy-context.js';
import { pruneStep, recipeToSteps } from '#lib/server/apps/deploy-steps.js';
import { splitArgs } from '#lib/server/platform/argv.js';
import { testDb } from '#lib/server/db/db-testing.js';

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
		const db = testDb();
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
