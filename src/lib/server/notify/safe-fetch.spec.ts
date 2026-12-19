import { afterEach, describe, expect, it, vi } from 'vitest';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: dns.lookup }));

import { checkTarget, safeFetch, UnsafeTargetError } from './safe-fetch.js';

// a name server that never answered held an uptime check or a notification far past its timeout:
// the timeout covered the HTTP request only, not resolving the name
describe('resolving names in time', () => {
	afterEach(() => dns.lookup.mockReset());

	it('gives up on a name that does not resolve within the time', async () => {
		dns.lookup.mockReturnValue(new Promise(() => undefined));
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
