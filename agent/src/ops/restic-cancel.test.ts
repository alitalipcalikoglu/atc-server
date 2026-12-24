// audit 2026-12-23: the short restic calls were given no signal and did not take the one of their
// operation: a slow repository kept its place among the reads long after the page was left
import { describe, expect, it, vi } from 'vitest';

const spawned = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:child_process', async (actual) => {
	const real = await actual<typeof import('node:child_process')>();
	return {
		...real,
		spawn: (...args: Parameters<typeof real.spawn>) => {
			spawned.count++;
			return real.spawn(...args);
		}
	};
});

await import('./restic.ts');
const { callOp } = await import('./op-call.ts');
const { withSignal } = await import('../cancel.ts');

describe('a restic call of an operation that was stopped', () => {
	it('is not started', async () => {
		const stopped = new AbortController();
		stopped.abort();
		await expect(
			withSignal(stopped.signal, () =>
				callOp('restic.stats', {
					repo: { kind: 'local', path: '/var/backups/none', password: 'not-a-real-one' }
				})
			)
		).rejects.toMatchObject({ code: 'cancelled' });
		expect(spawned.count).toBe(0);
	});
});
