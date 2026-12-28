import { pm2Name } from '#lib/server/apps/app-names.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deployJobKind } from './deploy-jobs.js';
import {
	getJob,
	JobConflictError,
	resetJobs,
	startAnyJob as startJob
} from '#lib/server/platform/jobs.js';
import { renewPm2 } from './pm2-renew.js';
import type { AgentLike } from '#lib/server/panel/updates.js';

const answering = (missing: string[]): AgentLike => ({
	call: () => Promise.resolve({ restored: 2, missing } as never)
});

describe('renewPm2', () => {
	afterEach(() => resetJobs());

	it('ends well when every app is back', async () => {
		const job = renewPm2({ agent: answering([]) });
		await vi.waitFor(() => expect(getJob(job.id)?.status).toBe('ok'));
	});

	it('fails and names the apps that did not come back', async () => {
		const job = renewPm2({ agent: answering([pm2Name('shop'), 'by-hand']) });
		await vi.waitFor(() => expect(getJob(job.id)?.status).toBe('failed'));
		expect(getJob(job.id)?.error).toContain('shop, by-hand');
	});

	it('does not start under a deploy', () => {
		startJob(deployJobKind('app', 'shop'), () => new Promise(() => {}));
		expect(() => renewPm2({ agent: answering([]) })).toThrow(JobConflictError);
	});
});
