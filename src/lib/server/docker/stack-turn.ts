// The work that has a stack in hand, whoever began it: the store, the Docker page, or a deploy of
// an app that runs from an image. One question for all of them: each asked about the kinds it knew
// of, and a container could be stopped in the middle of the deploy that was starting it.
import { type Job, JobConflictError, runningJob } from '#lib/server/platform/jobs.js';

export const STORE_JOB = 'store';
export const STACK_JOB = 'docker.stack';

const deploying = (stack: string): Job | undefined => runningJob(`deploy:stack:${stack}`);

/** The job that is still at work on `stack`; none: undefined. */
export const stackWork = (stack: string): Job | undefined =>
	runningJob(`${STORE_JOB}.install:${stack}`) ??
	runningJob(`${STORE_JOB}.update:${stack}`) ??
	runningJob(`${STACK_JOB}:${stack}`) ??
	deploying(stack);

/**
 * Throws while the stack is being deployed. Of the four kinds only this one: an install or an update
 * starts the jobs of its stack itself.
 */
export function needNoDeploy(stack: string): void {
	const running = deploying(stack);
	if (running) throw new JobConflictError(running.kind, running.id);
}
