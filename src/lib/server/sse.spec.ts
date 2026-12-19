import { describe, expect, it, vi } from 'vitest';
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

	// regression (user report): a slow client let every event pile up in the panel's memory
	it('keeps only the newest sample for a lagging client and ends a lagging log stream', async () => {
		let send!: (event: string, data: unknown) => void;
		const res = sseResponse(
			new Request('http://panel.test/api/x'),
			(s) => {
				send = s.send;
				return () => {};
			},
			{ latest: ['stats'], maxQueued: 200 }
		);
		const big = 'x'.repeat(150);
		for (let i = 0; i < 50; i++) send('stats', { i, big });
		const text = await new Response(
			new ReadableStream({
				async start(c) {
					const r = res.body!.getReader();
					// read what is queued now, then stop
					for (let n = 0; n < 4; n++) {
						const { value, done } = await Promise.race([
							r.read(),
							new Promise<{ done: true; value: undefined }>((ok) =>
								setTimeout(() => ok({ done: true, value: undefined }), 50)
							)
						]);
						if (done) break;
						c.enqueue(value);
					}
					c.close();
					await r.cancel();
				}
			})
		).text();
		const seen = [...text.matchAll(/"i":(\d+)/g)].map((x) => Number(x[1]));
		// the first went out, the ones in between were replaced, the newest came last
		expect(seen[0]).toBe(0);
		expect(seen.at(-1)).toBe(49);
		expect(seen.length).toBeLessThan(5);

		let logSend!: (event: string, data: unknown) => void;
		const logs = sseResponse(
			new Request('http://panel.test/api/y'),
			(s) => {
				logSend = s.send;
				return () => {};
			},
			{ maxQueued: 200 }
		);
		for (let i = 0; i < 50; i++) logSend('line', { i, big });
		const all = await new Response(logs.body).text();
		// the stream ended instead of holding 50 lines: the client reconnects and gets the replay
		expect([...all.matchAll(/event: line/g)].length).toBeLessThan(5);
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

	it('holds no buffer of its own: a reader that stops reading makes the source hit its limit', async () => {
		let sent = 0;
		let closedBySource = false;
		const res = sseResponse(
			new Request('http://x/'),
			(sse) => {
				const t = setInterval(() => {
					sent++;
					sse.send('line', 'x'.repeat(1000));
				}, 1);
				return () => {
					clearInterval(t);
					closedBySource = true;
				};
			},
			{ maxQueued: 16 * 1024 }
		);
		const reader = whileOpen(res.body!, () => true, 1000).getReader();
		await reader.read(); // the first byte, then the client stalls
		await vi.waitFor(() => expect(closedBySource).toBe(true), { timeout: 3000 });
		// what was produced before the end is bounded by the limit, not by time
		expect(sent).toBeLessThan(40);
		await reader.cancel();
	});
});
