import { afterEach, describe, expect, it, vi } from 'vitest';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: dns.lookup }));

import {
	checkTarget,
	lookupLoad,
	MAX_LOOKUPS,
	MAX_WAITING_LOOKUPS,
	safeFetch,
	UnsafeTargetError
} from './safe-fetch.js';

// a name server that never answered held an uptime check or a notification far past its timeout:
// the timeout covered the HTTP request only, not resolving the name
describe('resolving names in time', () => {
	afterEach(async () => {
		await vi.waitFor(() => expect(lookupLoad().running).toBe(0));
		dns.lookup.mockReset();
	});

	it('gives up on a name that does not resolve within the time', async () => {
		// the resolver gives up much later than the caller
		dns.lookup.mockImplementation(
			() => new Promise((_, no) => setTimeout(() => no(new Error('EAI_AGAIN')), 150))
		);
		const started = Date.now();
		await expect(checkTarget('https://slow.example/', {}, 50)).rejects.toThrow(
			/took longer than 50 ms/
		);
		await expect(
			safeFetch('https://slow.example/', { method: 'GET', timeoutMs: 80 })
		).rejects.toBeInstanceOf(UnsafeTargetError);
		expect(Date.now() - started).toBeLessThan(1000);
	});

	it('resolves a name that answers', async () => {
		dns.lookup.mockResolvedValue([{ address: '93.184.215.14', family: 4 }]);
		await expect(checkTarget('https://fast.example/', {}, 50)).resolves.toMatchObject({
			addresses: ['93.184.215.14']
		});
		dns.lookup.mockRejectedValue(new Error('ENOTFOUND'));
		await expect(checkTarget('https://none.example/', {}, 50)).rejects.toThrow(
			'cannot resolve none.example'
		);
	});
});

// a burst of names that never resolve: each timed-out lookup kept running on one of the process's
// few libuv threads, so they piled up behind the callers' backs
describe('lookups that do not answer', () => {
	afterEach(() => dns.lookup.mockReset());

	it('run a bounded number at once, one per name, and never pile up', async () => {
		const answers: (() => void)[] = [];
		dns.lookup.mockImplementation(
			() => new Promise((ok) => answers.push(() => ok([{ address: '93.184.215.14', family: 4 }])))
		);
		const hosts = Array.from({ length: 40 }, (_, i) => `h${i % 20}.example`);
		const all = await Promise.allSettled(hosts.map((h) => checkTarget(`https://${h}/`, {}, 20)));
		expect(all.every((r) => r.status === 'rejected')).toBe(true);
		// 20 names asked twice each: never more than the cap running, one lookup per name
		expect(dns.lookup).toHaveBeenCalledTimes(MAX_LOOKUPS);
		expect(lookupLoad()).toEqual({ running: MAX_LOOKUPS, names: 20 });
		// past the waiting cap a check fails at once
		const more = Array.from({ length: MAX_WAITING_LOOKUPS }, (_, i) =>
			checkTarget(`https://x${i}.example/`, {}, 10).catch((e: unknown) => e)
		);
		const started = Date.now();
		await expect(checkTarget('https://late.example/', {}, 1000)).rejects.toThrow(/too many names/);
		expect(Date.now() - started).toBeLessThan(100);
		await Promise.all(more);
		// the stuck lookups end: the names nobody waits for any more are skipped, nothing is left
		while (answers.length) {
			answers.shift()?.();
			await new Promise((r) => setTimeout(r, 0));
		}
		expect(dns.lookup).toHaveBeenCalledTimes(MAX_LOOKUPS);
		expect(lookupLoad()).toEqual({ running: 0, names: 0 });
	});
});
