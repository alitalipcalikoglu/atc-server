// audit 2026-12-23: the watching tasks swallowed their own failures
import { describe, expect, it } from 'vitest';
import { readOr, runSteps, StepsFailed } from './steps.js';

describe('a task of several steps', () => {
	it('runs every step, also after one failed, and fails at the end with their names', async () => {
		const ran: string[] = [];
		const task = runSteps({
			certs: () => {
				ran.push('certs');
				throw new Error('caddy does not answer');
			},
			updates: () => Promise.resolve(void ran.push('updates')),
			clock: () => Promise.reject(new Error('timed out')),
			backups: () => void ran.push('backups')
		});
		await expect(task).rejects.toBeInstanceOf(StepsFailed);
		await expect(task).rejects.toThrow('certs: caddy does not answer; clock: timed out');
		expect(ran).toEqual(['certs', 'updates', 'backups']);
	});

	it('ends well when every step did, one after the other or together', async () => {
		const order: string[] = [];
		const slow = (name: string, ms: number) => () =>
			new Promise<void>((done) => setTimeout(() => done(void order.push(name)), ms));
		await expect(runSteps({ a: slow('a', 20), b: slow('b', 1) })).resolves.toBeUndefined();
		await runSteps({ c: slow('c', 20), d: slow('d', 1) }, { together: true });
		expect(order).toEqual(['a', 'b', 'd', 'c']);
	});

	it('takes "could not be read" as a failure of the step', async () => {
		expect(readOr(0, 'the count')).toBe(0);
		await expect(
			runSteps({ services: () => readOr(null, 'the list of services') })
		).rejects.toThrow('services: the list of services could not be read');
	});
});
