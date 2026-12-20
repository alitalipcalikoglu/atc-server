import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import { createSite, siteInput } from './sites.js';
import { JobConflictError, getJob, resetJobs, startJob, type Job } from './jobs.js';
import * as m from '#lib/paraglide/messages.js';
import {
	archiveName,
	archivePath,
	deleteJobKind,
	startDeploy,
	uploadAndDeploy
} from './deploy-jobs.js';
import type { DeployOutcome } from './deploy.js';
import type { AppRow } from './apps.js';
import type { AgentLike } from './agent/client.js';

const db = createDb(':memory:');
runMigrations(db);
vi.mock('./db/index.js', async (importActual) => {
	const actual = await importActual<typeof import('./db/index.js')>();
	return { ...actual, getDb: () => db };
});

const okOutcome: DeployOutcome = {
	id: 1,
	status: 'ok',
	releaseDir: '/srv/sites/blog/releases/x',
	commit: null,
	error: null
};
const settle = () => new Promise((r) => setTimeout(r, 10));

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
		await settle();
		expect(() => startDeploy('site', 'blog', { kind: 'git', actor: 'admin' }, runners)).toThrow(
			JobConflictError
		);
		expect(getJob(job.id)?.lines).toEqual(['cloning']);
		release!();
		await settle();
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
		await settle();
		expect(getJob(job.id)).toMatchObject({ status: 'failed', error: 'health check failed' });
	});

	// a deploy started while the site was being deleted wrote into the folder that went away
	it('refuses a deploy while the site is being deleted', async () => {
		let finish = (): void => undefined;
		startJob(deleteJobKind('site', 'blog'), () => new Promise<void>((r) => (finish = r)));
		expect(() => startDeploy('site', 'blog', { kind: 'git', actor: 'admin' })).toThrow(
			m.deploy_error_deleting()
		);
		finish();
		await settle();
	});

	it('rejects an unknown target', () => {
		expect(() => startDeploy('app', 'nope', { kind: 'git', actor: 'admin' })).toThrow(
			'app not found'
		);
	});

	it('uploads the archive under uploads/ with a timestamp and starts an archive deploy', async () => {
		expect(archivePath('site', 'blog', 'v1.zip', new Date('2026-12-14T16:00:00Z'))).toBe(
			'/srv/sites/blog/uploads/20261214T160000-v1.zip'
		);
		expect(() => archiveName.parse('../x.zip')).toThrow();
		expect(() => archiveName.parse('x.exe')).toThrow();
		const upload = vi.fn(() => Promise.resolve(3));
		const start = vi.fn<typeof startDeploy>(() => ({ id: 'j1' }) as unknown as Job);
		await uploadAndDeploy(
			'site',
			'blog',
			new ReadableStream(),
			{ name: 'v1.zip', size: 3, actor: 'admin' },
			{ upload, start }
		);
		expect(upload).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ size: 3, overwrite: false })
		);
		const [target, id, opts] = start.mock.calls[0];
		expect([target, id, opts.kind]).toEqual(['site', 'blog', 'archive']);
		expect(opts.archivePath).toMatch(/^\/srv\/sites\/blog\/uploads\/\d{8}T\d{6}-v1\.zip$/);
	});
});

// regression: a deploy the panel stopped after switching `current` left the new release running
// unchecked while the database still named the old one; its half-made release stayed behind
