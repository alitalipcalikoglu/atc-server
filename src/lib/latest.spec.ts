// audit 2026-12-23: a late answer to an earlier request took the place of the newer one
import { describe, expect, it } from 'vitest';
import { Latest } from './latest.js';

const later = <T>(): {
	promise: Promise<T>;
	resolve: (v: T) => void;
	reject: (e: Error) => void;
} => {
	let resolve!: (v: T) => void;
	let reject!: (e: Error) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

describe('only the newest request counts', () => {
	it('drops the answer of a request that was overtaken, however late it comes', async () => {
		const latest = new Latest();
		const first = later<string>();
		const second = later<string>();
		let shown = '';
		const show = (r: { value: string } | null): void => {
			if (r) shown = r.value;
		};
		const a = latest.run(() => first.promise).then(show);
		const b = latest.run(() => second.promise).then(show);
		second.resolve('/srv/new');
		await b;
		first.resolve('/srv/old');
		await a;
		expect(shown).toBe('/srv/new');
	});

	it('aborts the request before and swallows its error, not the newest one’s', async () => {
		const latest = new Latest();
		const signals: AbortSignal[] = [];
		const first = later<string>();
		const a = latest.run((signal) => {
			signals.push(signal);
			return first.promise;
		});
		const b = latest.run(() => Promise.reject(new Error('search failed')));
		expect(signals[0].aborted).toBe(true);
		first.reject(new Error('aborted'));
		await expect(a).resolves.toBeNull();
		await expect(b).rejects.toThrow('search failed');
	});

	it('counts nothing after a cancel, and says whether a request is on its way', async () => {
		const latest = new Latest();
		const first = later<number>();
		const a = latest.run(() => first.promise);
		expect(latest.busy).toBe(true);
		latest.cancel();
		expect(latest.busy).toBe(false);
		first.resolve(1);
		await expect(a).resolves.toBeNull();
		await expect(latest.run(() => Promise.resolve(2))).resolves.toEqual({ value: 2 });
		expect(latest.busy).toBe(false);
	});
});
