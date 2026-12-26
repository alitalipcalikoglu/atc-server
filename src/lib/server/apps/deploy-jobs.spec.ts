import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import {
	JobConflictError,
	getJob,
	resetJobs,
	startJob,
	type Job
} from '#lib/server/platform/jobs.js';
import { entered, jobsEnded } from '#lib/server/platform/jobs-testing.js';
import * as m from '#lib/paraglide/messages.js';
import {
	archiveName,
	archivePath,
	deleteJobKind,
	startDeploy,
	sweepDeployUploads,
	uploadAndDeploy
} from './deploy-jobs.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { DeployOutcome } from '#lib/server/apps/deploy-context.js';

const db = createDb(':memory:');
runMigrations(db);
vi.mock('#lib/server/db/index.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/db/index.js')>();
	return { ...actual, getDb: () => db };
});

const okOutcome: DeployOutcome = {
	id: 1,
	status: 'ok',
	releaseDir: '/srv/sites/blog/releases/x',
	commit: null,
	error: null
};

describe('deploy jobs', () => {
	beforeEach(() => {
		createSite(siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }), db);
	});
	afterEach(() => {
		resetJobs();
		db.run('DELETE FROM site');
	});

	it('runs one deploy per target and ends the job with the outcome', async () => {
		let release: (() => void) | undefined;
		const runners = {
			app: vi.fn(),
			site: vi.fn(async (_row: unknown, _o: unknown, emit: (l: string) => void) => {
				emit('cloning');
				await new Promise<void>((r) => (release = r));
				return okOutcome;
			})
		};
		const job = startDeploy('site', 'blog', { kind: 'git', actor: 'admin' }, runners);
		await entered(runners.site);
		expect(() => startDeploy('site', 'blog', { kind: 'git', actor: 'admin' }, runners)).toThrow(
			JobConflictError
		);
		expect(getJob(job.id)?.lines).toEqual(['cloning']);
		release!();
		await jobsEnded();
		expect(getJob(job.id)).toMatchObject({ status: 'ok', result: okOutcome });
	});

	it('marks a rolled back deploy as a failed job with the pipeline error', async () => {
		const runners = {
			app: vi.fn(),
			site: vi.fn(() =>
				Promise.resolve({
					...okOutcome,
					status: 'rolled_back' as const,
					error: 'health check failed'
				})
			)
		};
		const job = startDeploy('site', 'blog', { kind: 'git', actor: 'admin' }, runners);
		await jobsEnded();
		expect(getJob(job.id)).toMatchObject({ status: 'failed', error: 'health check failed' });
	});

	// a deploy started while the site was being deleted wrote into the folder that went away
	it('refuses a deploy while the site is being deleted', async () => {
		let finish = (): void => undefined;
		const deleting = vi.fn(() => new Promise<void>((r) => (finish = r)));
		startJob(deleteJobKind('site', 'blog'), deleting);
		expect(() => startDeploy('site', 'blog', { kind: 'git', actor: 'admin' })).toThrow(
			m.deploy_error_deleting()
		);
		// the job's work starts a turn after the job: ended before that, it was never let go
		await entered(deleting);
		finish();
		await jobsEnded();
	});

	it('rejects an unknown target', () => {
		expect(() => startDeploy('app', 'nope', { kind: 'git', actor: 'admin' })).toThrow(
			'app not found'
		);
	});

	// audit 2026-12-23: the archive waited in `uploads` of the app's own folder, where the app's
	// account could change it for a link before root opened it
	describe('an uploaded archive', () => {
		const DIR = '/var/cache/atc-server/deploy-uploads/site-blog';
		type Call = { op: string; params: Record<string, unknown> };
		function fakeAgent(listed: { name: string; type: string; mtime: string }[] = []) {
			const calls: Call[] = [];
			const agent = {
				call: vi.fn((op: string, params: Record<string, unknown>) => {
					calls.push({ op, params });
					return Promise.resolve(op === 'fs.list' ? { entries: listed } : { ok: true });
				})
			} as unknown as AgentLike;
			return { agent, calls };
		}

		it('waits in a folder only root enters, made before the first byte arrives', async () => {
			expect(archivePath('site', 'blog', 'v1.zip', new Date('2026-12-14T16:00:00Z'))).toBe(
				`${DIR}/20261214T160000-v1.zip`
			);
			expect(archivePath('app', 'shop', 'a.tgz', new Date('2026-12-14T16:00:00Z'))).toBe(
				'/var/cache/atc-server/deploy-uploads/app-shop/20261214T160000-a.tgz'
			);
			expect(() => archiveName.parse('../x.zip')).toThrow();
			expect(() => archiveName.parse('x.exe')).toThrow();
			const { agent, calls } = fakeAgent();
			const upload = vi.fn(() => {
				calls.push({ op: 'upload', params: {} });
				return Promise.resolve(3);
			});
			const start = vi.fn<typeof startDeploy>(() => ({ id: 'j1' }) as unknown as Job);
			await uploadAndDeploy(
				'site',
				'blog',
				new ReadableStream(),
				{ name: 'v1.zip', size: 3, actor: 'admin' },
				{ upload, start, agent, ready: () => undefined }
			);
			expect(calls.map((c) => c.op)).toEqual([
				'fs.mkdir',
				'fs.chmod',
				'fs.chmod',
				'fs.list',
				'upload'
			]);
			expect(calls[0]?.params).toEqual({ path: DIR, mode: 0o700 });
			expect(calls.slice(1, 3).map((c) => c.params)).toEqual([
				{ path: '/var/cache/atc-server/deploy-uploads', mode: 0o700, recursive: false },
				{ path: DIR, mode: 0o700, recursive: false }
			]);
			expect(upload).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ size: 3, overwrite: false })
			);
			const [target, id, opts] = start.mock.calls[0];
			expect([target, id, opts.kind]).toEqual(['site', 'blog', 'archive']);
			expect(opts.archivePath).toMatch(
				/^\/var\/cache\/atc-server\/deploy-uploads\/site-blog\/\d{8}T\d{6}-v1\.zip$/
			);
		});

		it('is removed when no deploy takes it, and with it what an earlier one left', async () => {
			const day = 24 * 3_600_000;
			const { agent, calls } = fakeAgent([
				{ name: 'old.zip', type: 'file', mtime: new Date(Date.now() - 2 * day).toISOString() },
				{ name: 'new.zip', type: 'file', mtime: new Date().toISOString() },
				{ name: 'folder', type: 'dir', mtime: new Date(0).toISOString() }
			]);
			const start = vi.fn<typeof startDeploy>(() => {
				throw new JobConflictError('deploy:site:blog', 'j0');
			});
			await expect(
				uploadAndDeploy(
					'site',
					'blog',
					new ReadableStream(),
					{ name: 'v2.zip', size: 3, actor: 'admin' },
					{ upload: () => Promise.resolve(3), start, agent, ready: () => undefined }
				)
			).rejects.toBeInstanceOf(JobConflictError);
			const deleted = calls.filter((c) => c.op === 'fs.delete').map((c) => c.params);
			expect(deleted[0]).toEqual({ paths: [`${DIR}/old.zip`], recursive: false });
			expect(deleted[1]).toEqual({
				paths: [expect.stringMatching(/site-blog\/\d{8}T\d{6}-v2\.zip$/)],
				recursive: false
			});
			expect(deleted).toHaveLength(2);
		});

		// audit 2026-12-23: the whole archive was received, and only then was it told that a
		// deploy runs or that the target is gone
		it('is not read at all when no deploy can begin', async () => {
			const { agent, calls } = fakeAgent();
			const upload = vi.fn(() => Promise.resolve(3));
			const send = (id: string) =>
				uploadAndDeploy(
					'site',
					id,
					new ReadableStream(),
					{ name: 'v1.zip', size: 3, actor: 'admin' },
					{ upload, agent }
				);
			await expect(send('nobody')).rejects.toThrow('site not found');
			let release: (() => void) | undefined;
			const runners = {
				app: vi.fn(),
				site: vi.fn(async () => {
					await new Promise<void>((r) => (release = r));
					return okOutcome;
				})
			};
			startDeploy('site', 'blog', { kind: 'git', actor: 'admin' }, runners);
			await entered(runners.site);
			await expect(send('blog')).rejects.toBeInstanceOf(JobConflictError);
			expect(upload).not.toHaveBeenCalled();
			expect(calls).toEqual([]);
			release!();
			await jobsEnded();
		});

		// audit 2026-12-23: an archive whose job was cancelled in the line, or whose panel ended
		// before the job began, stayed until the next upload for the same target
		it('goes at the start of the panel and every night when no deploy waits for it', async () => {
			const file = (name: string) => ({ name, type: 'file', mtime: new Date().toISOString() });
			const dirs = ['site-blog', 'app-shop', 'notes'].map((name) => ({ name, type: 'dir' }));
			const calls: Call[] = [];
			const agent = {
				call: (op: string, params: { path?: string }) => {
					calls.push({ op, params });
					if (op !== 'fs.list') return Promise.resolve({ ok: true });
					return Promise.resolve({
						entries:
							params.path === '/var/cache/atc-server/deploy-uploads'
								? [...dirs, file('stray.zip')]
								: [file('a.zip'), file('b.tgz'), { name: 'sub', type: 'dir' }]
					});
				}
			} as unknown as AgentLike;
			// the deploy of the site waits or runs: its archive is in use
			let release: (() => void) | undefined;
			const runners = {
				app: vi.fn(),
				site: vi.fn(async () => {
					await new Promise<void>((r) => (release = r));
					return okOutcome;
				})
			};
			startDeploy('site', 'blog', { kind: 'git', actor: 'admin' }, runners);
			await entered(runners.site);
			expect(await sweepDeployUploads(agent)).toBe(2);
			const deleted = () => calls.filter((c) => c.op === 'fs.delete').map((c) => c.params);
			expect(deleted()).toEqual([
				{
					paths: ['a.zip', 'b.tgz'].map(
						(n) => `/var/cache/atc-server/deploy-uploads/app-shop/${n}`
					),
					recursive: false
				}
			]);
			release!();
			await jobsEnded();
			calls.length = 0;
			expect(await sweepDeployUploads(agent)).toBe(4);
		});

		it('is removed when its deploy is over, whatever became of it', async () => {
			for (const status of ['ok', 'failed'] as const) {
				const { agent, calls } = fakeAgent();
				const runners = {
					app: vi.fn(),
					site: vi.fn(() => Promise.resolve({ ...okOutcome, status }))
				};
				const archive = `${DIR}/20261214T160000-v1.zip`;
				startDeploy(
					'site',
					'blog',
					{ kind: 'archive', actor: 'admin', archivePath: archive },
					runners,
					agent
				);
				await jobsEnded();
				expect(calls).toEqual([
					{ op: 'fs.delete', params: { paths: [archive], recursive: false } }
				]);
				resetJobs();
			}
			// only ever a file of that folder
			const { agent, calls } = fakeAgent();
			const runners = { app: vi.fn(), site: vi.fn(() => Promise.resolve(okOutcome)) };
			startDeploy(
				'site',
				'blog',
				{ kind: 'archive', actor: 'admin', archivePath: '/srv/sites/blog/site.zip' },
				runners,
				agent
			);
			await jobsEnded();
			expect(calls).toEqual([]);
		});
	});
});

// regression: a deploy the panel stopped after switching `current` left the new release running
// unchecked while the database still named the old one; its half-made release stayed behind
