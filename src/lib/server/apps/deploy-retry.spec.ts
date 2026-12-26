import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILD_TRIES, buildRetry, makeStepRunner } from '#lib/server/apps/deploy-steps.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import type { StepRunner } from '#lib/server/apps/deploy-steps.js';

type JobStep = Parameters<StepRunner>[1][number];

const step = (name: string): JobStep => ({
	name,
	cmd: 'npm',
	args: ['run', name],
	timeoutMs: 1000,
	okCodes: [0]
});
const STEPS = [step('install'), step('build'), step('prune')];

/** An agent whose build fails the first `fails` times, with `status` each time. */
function agentFailing(fails: number, status = 'failed') {
	const runs: string[][] = [];
	const agent = {
		call: vi.fn((_op: string, params: { steps: JobStep[] }) => {
			runs.push(params.steps.map((s) => s.name));
			const bad = params.steps.some((s) => s.name === 'build') && runs.length <= fails;
			return Promise.resolve({
				ok: !bad,
				steps: params.steps.map((s) => ({
					name: s.name,
					status: bad && s.name === 'build' ? status : 'ok'
				}))
			});
		})
	} as unknown as AgentLike;
	return { agent, runs };
}

// regression: a whole restore lost an app because its build could not fetch web fonts once
describe('a failed build', () => {
	afterEach(() => vi.useRealTimers());
	const runner = (agent: AgentLike, lines: string[]) =>
		makeStepRunner({ agent, user: 'u', dir: '/srv/apps/a', emit: (l) => lines.push(l) });

	it('is tried again from the build step after a pause, up to three tries in all', async () => {
		vi.useFakeTimers();
		const { agent, runs } = agentFailing(2);
		const lines: string[] = [];
		const done = runner(agent, lines)('deploy', STEPS);
		await vi.advanceTimersByTimeAsync(buildRetry.ms * 2);
		await expect(done).resolves.toBeNull();
		expect(runs).toEqual([
			['install', 'build', 'prune'],
			['build', 'prune'],
			['build', 'prune']
		]);
		expect(lines.filter((l) => l.includes(`/${BUILD_TRIES}`))).toHaveLength(2);
	});

	it('fails after the third try', async () => {
		vi.useFakeTimers();
		const { agent, runs } = agentFailing(9);
		const done = runner(agent, [])('deploy', STEPS);
		const caught = done.catch((e: Error) => e.message);
		await vi.advanceTimersByTimeAsync(buildRetry.ms * 3);
		expect(await caught).toBe('step "build" failed');
		expect(runs).toHaveLength(BUILD_TRIES);
	});

	it('is not tried again when it timed out, nor another step', async () => {
		const timedOut = agentFailing(9, 'timeout');
		await expect(runner(timedOut.agent, [])('deploy', STEPS)).rejects.toThrow('timeout');
		expect(timedOut.runs).toHaveLength(1);
	});
});
