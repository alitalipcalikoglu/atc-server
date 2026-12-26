import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { servePm2Requests } from './app-scripts.js';
import { MIRROR_SCRIPT } from '#lib/server/git/git-access.js';

const PM2 = resolve('install/script-bin/pm2');
let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'atc-script-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('pm2 in package.json scripts', () => {
	/** The agent's file operations, on the real file system. */
	const via = {
		call: (op: string, p: { path?: string; paths?: string[] }) => {
			try {
				if (op === 'fs.read')
					return Promise.resolve({ content: readFileSync(p.path ?? '', 'utf8') });
				for (const f of p.paths ?? []) rmSync(f);
				return Promise.resolve({ ok: true });
			} catch (e) {
				return Promise.reject(new Error(String(e)));
			}
		}
	} as unknown as NonNullable<Parameters<typeof servePm2Requests>[4]>;
	const pm2 = (args: string[]) => {
		const child = spawn(PM2, args, {
			env: { PATH: '/usr/bin:/bin', ATC_PM2_REQUEST: join(dir, 'request') }
		});
		let out = '';
		child.stdout.on('data', (d: Buffer) => (out += d.toString()));
		return new Promise<{ code: number | null; out: string }>((r) =>
			child.on('close', (code) => r({ code, out }))
		);
	};

	it('restarts the app through the panel and returns once that is done', async () => {
		const stop = new AbortController();
		const acts: string[] = [];
		const act = async (a: string) => {
			await new Promise((r) => setTimeout(r, 50));
			acts.push(a);
		};
		const serving = servePm2Requests(join(dir, 'request'), stop.signal, act, () => {}, via, 20);
		const r = await pm2(['startOrReload', 'ecosystem.config.cjs', '--update-env']);
		expect(r).toMatchObject({ code: 0 });
		expect(acts).toEqual(['restart']);
		expect((await pm2(['save'])).code).toBe(0);
		expect((await pm2(['delete', 'all'])).code).toBe(1);
		expect(acts).toEqual(['restart']);
		stop.abort();
		await serving;
		expect(existsSync(join(dir, 'request'))).toBe(false);
	});

	it('comes before a pm2 the project itself depends on', () => {
		writeFileSync(join(dir, 'pm2'), '#!/bin/sh\necho own daemon\n', { mode: 0o755 });
		const r = spawnSync(resolve('install/script-shell'), ['-c', 'pm2 save'], {
			env: { PATH: `${dir}:/usr/bin:/bin` },
			encoding: 'utf8'
		});
		expect(r.stdout).toContain('the panel takes care of this');
	});

	it('fails outside the panel instead of waiting', () => {
		expect(spawnSync(PM2, ['restart', 'x'], { env: { PATH: '/usr/bin:/bin' } }).status).toBe(1);
	});
});

describe('repository mirror', () => {
	it('lets a release pull new commits by its GitHub address without credentials', () => {
		const git = (cwd: string, args: string[], env: Record<string, string> = {}) =>
			execFileSync('git', args, {
				cwd,
				env: {
					PATH: '/usr/bin:/bin',
					HOME: dir,
					GIT_AUTHOR_NAME: 'a',
					GIT_AUTHOR_EMAIL: 'a@b.c',
					GIT_COMMITTER_NAME: 'a',
					GIT_COMMITTER_EMAIL: 'a@b.c',
					...env
				},
				encoding: 'utf8'
			}).trim();
		const [remote, mirror] = [join(dir, 'remote'), join(dir, 'mirror')];
		for (const d of [remote, mirror]) mkdirSync(d);
		git(remote, ['init', '-q', '-b', 'main']);
		const commit = (n: string) => {
			writeFileSync(join(remote, 'f'), n);
			git(remote, ['add', '.']);
			git(remote, ['commit', '-qm', n]);
			return git(remote, ['rev-parse', 'HEAD']);
		};
		// stands in for github.com
		const sync = () =>
			execFileSync(
				'bash',
				['-c', MIRROR_SCRIPT, 'mirror', 'acme/shop', 'main', 'https://github.com', '0'],
				{
					cwd: mirror,
					env: {
						PATH: '/usr/bin:/bin',
						HOME: '/nonexistent',
						GIT_CONFIG_COUNT: '1',
						GIT_CONFIG_KEY_0: `url.${remote}.insteadOf`,
						GIT_CONFIG_VALUE_0: 'https://github.com/acme/shop.git'
					}
				}
			);
		commit('one');
		sync();
		const app = { GIT_CONFIG_GLOBAL: join(mirror, 'gitconfig') };
		const url = 'https://github.com/acme/shop.git';
		git(dir, ['clone', '-q', '--depth', '1', '--branch', 'main', url, 'release'], app);
		const release = join(dir, 'release');
		expect(git(release, ['config', 'remote.origin.url'])).toBe(url);
		const two = commit('two');
		sync();
		git(release, ['pull', '-q', '--ff-only'], app);
		expect(git(release, ['rev-parse', 'HEAD'])).toBe(two);
	});
});

// deleting an app while its deploy or a script still wrote into its folder left half of it behind
describe('app work in progress', () => {
	it('names a running deploy or script of the app, and nothing for another app', async () => {
		const { appWorkRunning, scriptJobKind } = await import('./app-scripts.js');
		const { deployJobKind } = await import('./deploy-jobs.js');
		const { resetJobs, startJob } = await import('#lib/server/platform/jobs.js');
		resetJobs();
		let finish = (): void => undefined;
		const open = new Promise<void>((r) => (finish = r));
		startJob(deployJobKind('app', 'shop'), () => open);
		startJob(scriptJobKind('blog'), () => open);
		expect(appWorkRunning('shop')).toBeDefined();
		expect(appWorkRunning('blog')).toBeDefined();
		expect(appWorkRunning('other')).toBeUndefined();
		// a site's deploy blocks deleting that site only
		const { deployRunning } = await import('./deploy-jobs.js');
		startJob(deployJobKind('site', 'docs'), () => open);
		expect(deployRunning('site', 'docs')).toBeDefined();
		expect(deployRunning('site', 'shop')).toBeUndefined();
		finish();
		await new Promise((r) => setTimeout(r, 0));
		expect(appWorkRunning('shop')).toBeUndefined();
		resetJobs();
	});
});
