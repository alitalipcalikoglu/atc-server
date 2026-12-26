import { describe, expect, it } from 'vitest';
import { panelUpdateJobs } from './panel-update-job.js';
import { panelUpdateRunId } from '#lib/jobs.js';
import type { AgentLike } from '#lib/server/agent/client.js';

const now = new Date('2026-12-18T12:00:00Z');
const last = { id: 'u1', version: '1.18.0', startedAt: '2026-12-18T11:00:00Z' };
const agent = (status: string, error: string | null = null) =>
	({
		call: () =>
			Promise.resolve({
				id: 'u1',
				status,
				phase: 'build',
				previous: null,
				release: null,
				error,
				at: '2026-12-18T11:05:00Z',
				log: []
			})
	}) as unknown as AgentLike;

describe('panel update in the job tray', () => {
	it('lists a running update as a background job that cannot be stopped', async () => {
		const [job] = await panelUpdateJobs({ agent: agent('running'), now, last });
		expect(job).toMatchObject({ kind: 'panel.update', status: 'running', finishedAt: null });
		expect(job.cancellable).toBe(false);
		expect(panelUpdateRunId(job.id)).toBe('u1');
		expect(panelUpdateRunId('abc')).toBeNull();
	});

	it('keeps an ended update for a while with its outcome, then drops it', async () => {
		const [done] = await panelUpdateJobs({ agent: agent('done'), now, last });
		expect(done).toMatchObject({ status: 'ok', finishedAt: '2026-12-18T11:05:00Z', error: null });
		const [back] = await panelUpdateJobs({ agent: agent('rolled_back', 'unhealthy'), now, last });
		expect(back).toMatchObject({ status: 'failed', error: 'unhealthy' });
		const later = new Date('2026-12-18T18:00:01Z');
		expect(await panelUpdateJobs({ agent: agent('done'), now: later, last })).toEqual([]);
		expect(await panelUpdateJobs({ agent: agent('unknown'), now, last })).toEqual([]);
		expect(await panelUpdateJobs({ agent: agent('running'), now, last: null })).toEqual([]);
	});
});
