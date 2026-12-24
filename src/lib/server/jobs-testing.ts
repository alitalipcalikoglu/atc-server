// For tests of code that starts jobs. A test waited 10 or 20 ms and took the job for finished:
// on a loaded runner the check came first and the test fell at random (audit 2026-12-23). These
// wait for what happened, not for a time.
import { vi } from 'vitest';
import { listJobs } from './jobs.js';

/** Resolves when no job runs any more. */
export const jobsEnded = (): Promise<void> =>
	vi.waitFor(
		() => {
			const running = listJobs().filter((j) => j.status === 'running');
			if (running.length > 0)
				throw new Error(`still running: ${running.map((j) => j.kind).join(', ')}`);
		},
		{ timeout: 10_000, interval: 2 }
	);

/** Resolves when `fn` has been called: the work is under way and waits where the test holds it. */
export const entered = (fn: ReturnType<typeof vi.fn>): Promise<void> =>
	vi.waitFor(
		() => {
			if (fn.mock.calls.length === 0) throw new Error('not called yet');
		},
		{ timeout: 10_000, interval: 2 }
	);
