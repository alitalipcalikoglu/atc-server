import { describe, expect, it } from 'vitest';
import { pageOf, readLimited } from './http.js';

const streamed = (chunks: number, size: number): { request: Request; pulled: () => number } => {
	let pulled = 0;
	const body = new ReadableStream<Uint8Array>({
		pull(c) {
			if (pulled === chunks) return c.close();
			pulled++;
			c.enqueue(new Uint8Array(size).fill(0x61));
		}
	});
	return {
		request: new Request('http://x/', { method: 'POST', body, duplex: 'half' } as RequestInit),
		pulled: () => pulled
	};
};

describe('readLimited', () => {
	it('reads a body within the limit', async () => {
		const r = new Request('http://x/', { method: 'POST', body: '{"a":1}' });
		expect(await readLimited(r, 100)).toBe('{"a":1}');
	});

	// regression: the whole body was read, then measured
	it('stops reading once a body passes the limit, before it is all in memory', async () => {
		const { request, pulled } = streamed(1000, 1024);
		expect(await readLimited(request, 64 * 1024)).toBeNull();
		expect(pulled()).toBeLessThan(70);
	});

	it('refuses at once a body whose declared length is too large', async () => {
		const r = new Request('http://x/', {
			method: 'POST',
			body: 'x',
			headers: { 'content-length': String(10 * 1024 * 1024) }
		});
		expect(await readLimited(r, 64 * 1024)).toBeNull();
	});
});

describe('pageOf', () => {
	it('answers one page, the total and the next page link', () => {
		const list = Array.from({ length: 250 }, (_, i) => i);
		const url = new URL('https://p.example/api/v1/sites?limit=100');
		const first = pageOf(list, { limit: 100, offset: 0 }, url);
		expect(first.items).toHaveLength(100);
		expect(first.headers['x-total-count']).toBe('250');
		expect(first.headers.link).toBe('</api/v1/sites?limit=100&offset=100>; rel="next"');
		const last = pageOf(list, { limit: 100, offset: 200 }, url);
		expect(last.items).toEqual(list.slice(200));
		expect(last.headers.link).toBeUndefined();
	});
});
