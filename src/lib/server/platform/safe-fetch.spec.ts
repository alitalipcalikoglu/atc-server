import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { NameError } from '#lib/server/platform/names.js';

const names = vi.hoisted(() => ({ resolveName: vi.fn() }));
vi.mock('#lib/server/platform/names.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/platform/names.js')>()),
	resolveName: names.resolveName
}));

import {
	checkTarget,
	isPublicAddress,
	safeFetch,
	UnsafeTargetError
} from '#lib/server/platform/safe-fetch.js';

const LOCAL = { allowHttp: true, allowPrivate: true };

// a name that did not resolve counted as a forbidden address: the message was dropped for good and
// a browser's push subscription deleted, for one minute without DNS
it('a name that does not resolve is a passing failure, not a forbidden target', async () => {
	names.resolveName.mockRejectedValue(new NameError('no name server answered', true));
	const e: unknown = await checkTarget('https://hook.example/').catch((x: unknown) => x);
	expect(e).toBeInstanceOf(NameError);
	expect(e).not.toBeInstanceOf(UnsafeTargetError);
	names.resolveName.mockResolvedValue(['10.0.0.5']);
	await expect(checkTarget('https://hook.example/')).rejects.toBeInstanceOf(UnsafeTargetError);
});

// regression: an IPv6 address with a local IPv4 one in its last bytes passed as public
it('takes no IPv6 address that stands for a local IPv4 one', () => {
	for (const ip of [
		'::127.0.0.1',
		'::7f00:1',
		'0:0:0:0:0:0:7f00:1',
		'::ffff:0:7f00:1',
		'::ffff:127.0.0.1',
		'64:ff9b::7f00:1',
		'::',
		'::1'
	])
		expect(isPublicAddress(ip), ip).toBe(false);
	for (const ip of ['2606:4700:4700::1111', '::ffff:1.1.1.1', '1.1.1.1'])
		expect(isPublicAddress(ip), ip).toBe(true);
});

describe('ending a request', () => {
	// the panel stopped waiting, the request went on: the receiver kept its connection
	it('closes the connection of an answer that never ends', async () => {
		names.resolveName.mockResolvedValue(['127.0.0.1']);
		let closed = 0;
		const server = createServer((_, res) => {
			res.writeHead(200);
			const drip = setInterval(() => res.write('.'), 10);
			res.on('close', () => {
				clearInterval(drip);
				closed++;
			});
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		const url = `http://hook.example:${(server.address() as AddressInfo).port}/`;
		const stop = new AbortController();
		const run = safeFetch(url, { signal: stop.signal, timeoutMs: 10_000 }, LOCAL);
		setTimeout(() => stop.abort(), 80);
		await expect(run).rejects.toThrow(/abort/i);
		await vi.waitFor(() => expect(closed).toBe(1));
		// the cap ends an endless answer too
		const cut = await safeFetch(url, { method: 'GET', maxBytes: 3 }, LOCAL);
		expect(cut.truncated).toBe(true);
		await vi.waitFor(() => expect(closed).toBe(2));
		server.close();
	});
});
