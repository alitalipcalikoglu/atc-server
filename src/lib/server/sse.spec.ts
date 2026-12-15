import { describe, expect, it } from 'vitest';
import { sseResponse } from './sse.js';

describe('sseResponse', () => {
	it('flushes a first byte at once so EventSource reports open before any event', async () => {
		const res = sseResponse(new Request('http://panel.test/api/x'), () => () => {});
		expect(res.headers.get('content-type')).toBe('text/event-stream');
		const reader = res.body!.getReader();
		const first = await Promise.race([
			reader.read(),
			new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no first chunk')), 500))
		]);
		expect(new TextDecoder().decode(first.value)).toBe(': connected\n\n');
		await reader.cancel();
	});
});
