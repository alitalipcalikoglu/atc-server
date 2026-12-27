import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEFTOVERS, runStep } from '#lib/server/panel/boot.js';
import { log } from '#lib/server/log.js';

describe('the work of the start that needs the agent', () => {
	afterEach(() => vi.restoreAllMocks());

	it('waits for the agent, and says what it found', async () => {
		let up = () => {};
		const ready = new Promise<void>((r) => (up = r));
		const run = vi.fn(() => Promise.resolve(3));
		const told = vi.fn();
		const done = runStep({ run, failed: 'not done', told }, ready);
		await new Promise((r) => setTimeout(r, 0));
		expect(run).not.toHaveBeenCalled();
		up();
		await done;
		expect(told).toHaveBeenCalledWith(3);
	});

	it('says what failed, in the work or in the telling, and holds up nothing', async () => {
		const error = vi.spyOn(log, 'error').mockImplementation(() => undefined);
		const down = () => Promise.reject(new Error('agent down'));
		await runStep({ run: down, failed: 'one' }, Promise.resolve());
		const told = () => {
			throw new Error('cannot say it');
		};
		await runStep({ run: () => 1, failed: 'two', told }, Promise.resolve());
		expect(error.mock.calls.map((c) => c[1])).toEqual(['one', 'two']);
	});

	// regression: the timers of the tasks gave up after four tries of their own, so a
	// restored server whose agent came later than that had none of them
	it('has the timers of the tasks among it, and a line of its own for each', () => {
		const lines = LEFTOVERS.map((s) => s.failed);
		expect(lines).toContain('scheduled tasks not written at start');
		expect(new Set(lines).size).toBe(lines.length);
	});
});
