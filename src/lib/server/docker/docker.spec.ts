import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	containerAction,
	dockerStatus,
	installDocker,
	listContainers,
	listImages,
	prune
} from './docker.js';
import { fakeDocker } from './docker-fake.js';
import { getJob, resetJobs } from '#lib/server/platform/jobs.js';

describe('docker adapter fake seam', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
		resetJobs();
	});

	it('reports status, acts on containers and prunes', async () => {
		fakeDocker().installed = true;
		const s = await dockerStatus();
		expect(s).toMatchObject({
			installed: true,
			running: true,
			containers: { total: 4, running: 2 }
		});
		await containerAction('c0ffee000001', 'stop');
		expect((await listContainers()).find((c) => c.id === 'c0ffee000001')?.state).toBe('exited');
		const take = {
			containers: (await listContainers()).map((c) => c.id),
			images: [],
			unusedImages: (await listImages()).map((i) => i.id),
			volumes: []
		};
		// busybox (4 MB) and the dangling image (90 MB) have no container; the others are in use
		expect(await prune('unusedImages', take)).toEqual({
			reclaimedBytes: 94_000_000,
			deleted: 2,
			kept: 0,
			failed: []
		});
		expect(await prune('containers', take)).toMatchObject({ deleted: 3, failed: [] });
		expect(await listContainers()).toHaveLength(1);
	});

	it('installs docker as a job', async () => {
		fakeDocker().installed = false;
		expect((await dockerStatus()).installed).toBe(false);
		const job = installDocker();
		await new Promise((r) => setTimeout(r, 10));
		expect(getJob(job.id)?.status).toBe('ok');
		expect((await dockerStatus()).installed).toBe(true);
	});
});
