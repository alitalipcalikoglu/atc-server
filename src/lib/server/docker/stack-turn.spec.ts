import { afterEach, expect, it } from 'vitest';
import { resetJobs, startAnyJob } from '#lib/server/platform/jobs.js';
import { needNoDeploy, stackWork } from './stack-turn.js';

afterEach(() => resetJobs());

// removing a store app while it was still installing deleted its rows and files under the job
// regression: a deploy was not asked about, and a container was stopped in the middle of it
it.each(['store.install', 'store.update', 'docker.stack', 'deploy:stack'])(
	'names a %s job that is still at work on a stack, and no other',
	async (line) => {
		let finish = (): void => undefined;
		const open = new Promise<void>((done) => (finish = done));
		const job = startAnyJob(`${line}:blog`, () => open);
		expect(stackWork('blog')?.id).toBe(job.id);
		expect(stackWork('shop')).toBeUndefined();
		if (line === 'deploy:stack') expect(() => needNoDeploy('blog')).toThrow();
		else expect(() => needNoDeploy('blog')).not.toThrow();
		finish();
		await new Promise((done) => setTimeout(done, 0));
		expect(stackWork('blog')).toBeUndefined();
	}
);
