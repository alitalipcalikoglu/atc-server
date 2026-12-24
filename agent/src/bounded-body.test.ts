import { describe, expect, it } from 'vitest';
import { jsonBounded, readBounded, textBounded } from './bounded-body.ts';

/** An answer that sends `chunks` pieces of `size` bytes and counts how many were asked for. */
function endless(size: number, chunks: number, headers: Record<string, string> = {}) {
	const state = { sent: 0, cancelled: false };
	const body = new ReadableStream<Uint8Array>(
		{
			pull(c) {
				if (state.sent >= chunks) return c.close();
				state.sent++;
				c.enqueue(new Uint8Array(size).fill(97));
			},
			cancel() {
				state.cancelled = true;
			}
		},
		{ highWaterMark: 0 }
	);
	return { res: new Response(body, { headers }), state };
}

// audit 2026-12-23: the answer of a registry was read whole before its length was looked at
describe('an answer read into memory', () => {
	it('is whole when it is within the bound', async () => {
		expect((await readBounded(new Response('abc'), 3, 'answer')).toString()).toBe('abc');
		expect(await textBounded(new Response('çay'), 16, 'answer')).toBe('çay');
		expect(await jsonBounded(new Response('{"a":1}'), 16, 'answer')).toEqual({ a: 1 });
		expect((await readBounded(new Response(null), 16, 'answer')).length).toBe(0);
	});

	it('stops at the bound and waits for no more of it', async () => {
		const MB = 1024 * 1024;
		// five megabytes in pieces of 64 KiB against a bound of four
		const { res, state } = endless(64 * 1024, 80);
		await expect(jsonBounded(res, 4 * MB, 'registry answer')).rejects.toThrow(
			'registry answer: larger than 4194304 bytes'
		);
		expect(state.cancelled).toBe(true);
		// one piece past the bound at most was taken, never the whole answer
		expect(state.sent).toBeLessThanOrEqual(66);
	});

	it('reads nothing of an answer that says it is larger', async () => {
		const { res, state } = endless(1024, 10, { 'content-length': '10240' });
		await expect(readBounded(res, 1024, 'list')).rejects.toThrow('list: larger than 1024 bytes');
		expect(state.sent).toBe(0);
		expect(state.cancelled).toBe(true);
	});

	it('says so when what came is not JSON', async () => {
		await expect(jsonBounded(new Response('<html>'), 64, 'registry answer')).rejects.toThrow(
			'registry answer: not valid JSON'
		);
	});
});
