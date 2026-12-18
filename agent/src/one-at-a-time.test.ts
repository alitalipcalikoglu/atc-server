import { describe, expect, it } from 'vitest';
import { oneAtATime } from './one-at-a-time.ts';

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('oneAtATime', () => {
	it('runs calls with one key in turn, others alongside, and goes on after a failure', async () => {
		const log: string[] = [];
		const job =
			(name: string, fail = false) =>
			async () => {
				log.push(`start ${name}`);
				await tick();
				log.push(`end ${name}`);
				if (fail) throw new Error(name);
				return name;
			};
		const a1 = oneAtATime('/repo', job('a1', true));
		const a2 = oneAtATime('/repo', job('a2'));
		const b = oneAtATime('/other', job('b'));
		await expect(a1).rejects.toThrow('a1');
		expect(await a2).toBe('a2');
		expect(await b).toBe('b');
		// a2 starts only after a1 ended; b did not wait for either
		expect(log.indexOf('start a2')).toBeGreaterThan(log.indexOf('end a1'));
		expect(log.indexOf('start b')).toBeLessThan(log.indexOf('end a1'));
	});
});
