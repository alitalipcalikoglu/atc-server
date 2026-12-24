import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchLoop } from './watch-loop.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A loop over a list of what each look finds: a number, or 'fail'. */
function loop(answers: (number | 'fail')[]) {
	let looks = 0;
	const w = watchLoop({
		look: () => {
			const a = answers[Math.min(looks, answers.length - 1)] ?? 0;
			looks++;
			return a === 'fail' ? Promise.reject(new Error('pm2 is not running')) : Promise.resolve(a);
		},
		everyMs: 30_000,
		idleRounds: 3,
		maxEveryMs: 240_000
	});
	return { w, looks: () => looks };
}

describe('a loop that watches while there is something to watch', () => {
	it('looks at its pace for as long as it finds something', async () => {
		const { w, looks } = loop([2]);
		expect(w.armed()).toBe(false);
		w.arm();
		w.arm();
		expect(looks()).toBe(0);
		await vi.advanceTimersByTimeAsync(30_000 * 5);
		expect(looks()).toBe(5);
		expect(w.armed()).toBe(true);
		w.stop();
		await vi.advanceTimersByTimeAsync(30_000 * 5);
		expect(looks()).toBe(5);
	});

	// regression (audit 2026-12-23): the first look after the agent started found no app yet (pm2 was
	// still bringing them back), the loop ended and no limit was held
	it('gives what it watches time to come up, and ends only after looks in a row that found nothing', async () => {
		const { w, looks } = loop([0, 0, 1, 0, 0, 0, 5]);
		w.arm();
		await vi.advanceTimersByTimeAsync(30_000 * 3);
		expect(w.armed()).toBe(true);
		await vi.advanceTimersByTimeAsync(30_000 * 3);
		expect(looks()).toBe(6);
		expect(w.armed()).toBe(false);
		await vi.advanceTimersByTimeAsync(30_000 * 10);
		expect(looks()).toBe(6);
		// started again by whoever knows there is something new to watch
		w.arm();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(looks()).toBe(7);
		expect(w.armed()).toBe(true);
	});

	it('goes on through looks that fail, slower each time up to a limit, and back at its pace after', async () => {
		const { w, looks } = loop(['fail', 'fail', 'fail', 'fail', 'fail', 1, 1]);
		w.arm();
		// 30 s, then 60, 120, 240, 240
		await vi.advanceTimersByTimeAsync(30_000);
		expect(looks()).toBe(1);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(looks()).toBe(2);
		await vi.advanceTimersByTimeAsync(120_000 + 240_000);
		expect(looks()).toBe(4);
		await vi.advanceTimersByTimeAsync(240_000);
		expect(looks()).toBe(5);
		expect(w.armed()).toBe(true);
		await vi.advanceTimersByTimeAsync(240_000);
		expect(looks()).toBe(6);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(looks()).toBe(7);
	});

	it('gets its patience back when it is armed again while it runs', async () => {
		const { w, looks } = loop([0]);
		w.arm();
		await vi.advanceTimersByTimeAsync(30_000 * 2);
		w.arm();
		await vi.advanceTimersByTimeAsync(30_000 * 2);
		expect(w.armed()).toBe(true);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(w.armed()).toBe(false);
		expect(looks()).toBe(5);
	});
});
