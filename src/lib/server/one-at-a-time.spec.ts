import { describe, expect, it } from 'vitest';
import { oneAtATime } from './one-at-a-time.js';

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('oneAtATime', () => {
	// regression: two Caddy applies interleaved (files of one, config of the other) and Caddy
	// refused a config whose certificate file the other apply had just removed
	it('never interleaves the steps of two calls', async () => {
		const serial = oneAtATime();
		const steps: string[] = [];
		const apply = (n: string) => async () => {
			steps.push(`sync ${n}`);
			await tick();
			steps.push(`load ${n}`);
		};
		await Promise.all([serial(apply('a')), serial(apply('b'))]);
		expect(steps).toEqual(['sync a', 'load a', 'sync b', 'load b']);
	});

	it('goes on after a failed call and hands back each result', async () => {
		const serial = oneAtATime();
		const failed = serial(() => Promise.reject(new Error('caddy said no')));
		const next = serial(() => Promise.resolve(2));
		await expect(failed).rejects.toThrow('caddy said no');
		expect(await next).toBe(2);
	});
});
