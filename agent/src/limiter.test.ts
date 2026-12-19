import { describe, expect, it } from 'vitest';
import { Limiter } from './limiter.ts';

// regression (user report): heavy reads ran all at once, and kept running after the panel gave up
describe('Limiter', () => {
	it('runs at most its limit, in order, and drops a cancelled waiter without running it', async () => {
		const l = new Limiter(2);
		const order: string[] = [];
		const gates: (() => void)[] = [];
		const job = (name: string) => () =>
			new Promise<string>((ok) => {
				order.push(name);
				gates.push(() => ok(name));
			});
		const ac = new AbortController();
		const a = l.run(job('a'));
		const b = l.run(job('b'));
		const c = l.run(job('c'), ac.signal);
		const d = l.run(job('d'));
		expect(l.active).toBe(2);
		expect(l.queued).toBe(2);
		ac.abort();
		await expect(c).rejects.toMatchObject({ code: 'cancelled' });
		gates[0]!();
		await a;
		await new Promise((r) => setTimeout(r, 0));
		expect(order).toEqual(['a', 'b', 'd']);
		gates[1]!();
		gates[2]!();
		expect(await Promise.all([b, d])).toEqual(['b', 'd']);
		expect(l.active).toBe(0);
	});

	it('refuses new work at once when the waiting line is full', async () => {
		const l = new Limiter(1, 1);
		let release = (): void => {};
		const first = l.run(() => new Promise<string>((r) => (release = () => r('a'))));
		const second = l.run(() => Promise.resolve('b'));
		await expect(l.run(() => Promise.resolve('c'))).rejects.toMatchObject({ code: 'busy' });
		release();
		expect(await Promise.all([first, second])).toEqual(['a', 'b']);
	});
});
