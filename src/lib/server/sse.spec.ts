import { describe, expect, it } from 'vitest';
import { sseResponse, whileOpen } from './sse.js';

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

// regression: live streams went on after their session was revoked
describe('whileOpen', () => {
	it('passes data on, then ends the stream and its source once the session is over', async () => {
		let open = true;
		let stopped = 0;
		const res = sseResponse(new Request('http://panel.test/api/x'), ({ send }) => {
			send('line', 1);
			return () => void stopped++;
		});
		const reader = whileOpen(res.body!, () => open, 10).getReader();
		let text = '';
		while (!text.includes('event: line'))
			text += new TextDecoder().decode((await reader.read()).value);
		expect(stopped).toBe(0);
		open = false;
		while (!(await reader.read()).done);
		expect(stopped).toBe(1);
	});

	it('stops the source when the browser leaves', async () => {
		let stopped = 0;
		const res = sseResponse(new Request('http://panel.test/api/x'), () => () => void stopped++);
		await whileOpen(res.body!, () => true, 10).cancel();
		expect(stopped).toBe(1);
	});
});
