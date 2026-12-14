import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	containerAction,
	dockerStatus,
	fakeDocker,
	installDocker,
	listContainers,
	prune
} from './docker.js';
import { getJob, resetJobs } from './jobs.js';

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
			containers: { total: 2, running: 1 }
		});
		await containerAction('c0ffee000001', 'stop');
		expect((await listContainers()).find((c) => c.id === 'c0ffee000001')?.state).toBe('exited');
		expect(await prune('containers')).toEqual({ reclaimedBytes: 0, deleted: 2 });
		expect(await listContainers()).toHaveLength(0);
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
