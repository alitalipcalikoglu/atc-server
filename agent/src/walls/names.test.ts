import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inHosts, watchNames, type Answer } from './names.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('asks again when the answer runs out, and keeps what it saw for a week', async () => {
	const answers: Record<string, Answer[] | Error> = {
		'a.test': [{ address: '203.0.113.1', ttl: 30 }]
	};
	let asked = 0;
	const changed = vi.fn();
	const w = watchNames({
		changed,
		ask: (name) => {
			asked++;
			const a = answers[name];
			return a instanceof Error || !a ? Promise.reject(a ?? new Error('none')) : Promise.resolve(a);
		}
	});
	await w.follow(['a.test', 'a.test']);
	expect([asked, w.addresses('a.test')]).toEqual([1, ['203.0.113.1']]);
	expect(changed).toHaveBeenCalledTimes(1);

	// another address when the first answer has run out: both may be in use
	answers['a.test'] = [{ address: '203.0.113.2', ttl: 30 }];
	await vi.advanceTimersByTimeAsync(29_000);
	expect(asked).toBe(1);
	await vi.advanceTimersByTimeAsync(1_100);
	expect(w.addresses('a.test')).toEqual(['203.0.113.1', '203.0.113.2']);
	// the same answer again changes nothing
	await vi.advanceTimersByTimeAsync(31_000);
	expect(changed).toHaveBeenCalledTimes(2);

	// a name server that is away takes no address away
	answers['a.test'] = new Error('timeout');
	await vi.advanceTimersByTimeAsync(60_000);
	expect(w.unknown()).toEqual(['a.test']);
	expect(w.addresses('a.test')).toHaveLength(2);

	answers['a.test'] = [{ address: '203.0.113.2', ttl: 3600 }];
	await vi.advanceTimersByTimeAsync(8 * 24 * 3600_000);
	expect(w.addresses('a.test')).toEqual(['203.0.113.2']);
	expect(w.unknown()).toEqual([]);

	// a name nobody writes any more is not asked any more
	await w.follow([]);
	const before = asked;
	await vi.advanceTimersByTimeAsync(3600_000);
	expect([asked - before, w.addresses('a.test')]).toEqual([0, []]);
});

it('begins with what an earlier agent saw', async () => {
	const at = Date.now();
	const w = watchNames({
		changed: () => undefined,
		ask: () => Promise.reject(new Error('no network yet')),
		before: { 'a.test': { '203.0.113.9': at } }
	});
	await w.follow(['a.test']);
	expect(w.addresses('a.test')).toEqual(['203.0.113.9']);
	expect(w.seen()).toEqual({ 'a.test': { '203.0.113.9': at } });
	await w.follow([]);
});

// regression: this was asked of the C library, which holds a thread of the agent while DNS is down
it('finds a name that only /etc/hosts knows', () => {
	const text =
		'127.0.0.1 localhost\n# 203.0.113.9 db.test\n203.0.113.7\tDB.test db # ours\n::1 db.test';
	expect(inHosts(text, 'db.test')).toEqual(['203.0.113.7', '::1']);
	expect(inHosts(text, 'ours')).toEqual([]);
});
