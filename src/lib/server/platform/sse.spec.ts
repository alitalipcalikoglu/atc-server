import { describe, expect, it, vi } from 'vitest';
import { sessionRounds, SSE_MAX_OPEN, sseResponse, whileWatched } from './sse.js';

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

	// regression: a slow client let every event pile up in the panel's memory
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

	// regression: the lines a job had kept were sent one by one into the queue. A log at its
	// limit filled it at once, the stream ended, and the browser connected again every second
	it('hands a replay to the client as it reads, whole and in order, then what came meanwhile and the end', async () => {
		const lines = Array.from({ length: 400 }, (_, i) => `${i}:${'x'.repeat(100)}`);
		let sender!: Parameters<Parameters<typeof sseResponse>[1]>[0];
		let cleaned = 0;
		const res = sseResponse(
			new Request('http://panel.test/api/jobs/x/stream'),
			(s) => {
				sender = s;
				// far more than the queue holds: 400 lines of 100 bytes against 500
				s.replay(lines.map((l) => ['line', l] as const));
				return () => void cleaned++;
			},
			{ maxQueued: 500 }
		);
		// what comes while the replay still waits goes after it, and the end closes only then
		sender.send('line', 'live');
		sender.send('end', { status: 'done' });
		sender.close();
		const text = await new Response(res.body).text();
		const seen = [...text.matchAll(/event: line\ndata: "([^"]*)"/g)].map((x) => x[1]);
		expect(seen).toEqual([...lines, 'live']);
		expect(text.endsWith('event: end\ndata: {"status":"done"}\n\n')).toBe(true);
		expect(cleaned).toBe(1);
	});

	it('holds a first burst of events behind a full queue up to its limit, not without one', async () => {
		const burst = (count: number) => {
			let send!: (event: string, data: unknown) => void;
			const res = sseResponse(
				new Request('http://panel.test/api/y'),
				(s) => {
					send = s.send;
					return () => {};
				},
				{ maxQueued: 500, maxBacklog: 5000 }
			);
			for (let i = 0; i < count; i++) send('log', { i, pad: 'x'.repeat(80) });
			return { res, send };
		};
		// 30 events of about 110 bytes: past the queue, within the backlog
		const some = burst(30);
		const reader = some.res.body!.getReader();
		let text = '';
		while ((text.match(/event: log/g) ?? []).length < 30) {
			const { value, done } = await reader.read();
			if (done) break;
			text += new TextDecoder().decode(value);
		}
		expect([...text.matchAll(/"i":(\d+)/g)].map((x) => Number(x[1]))).toEqual(
			Array.from({ length: 30 }, (_, i) => i)
		);
		// the stream is still open and takes more
		some.send('log', { i: 30, pad: '' });
		expect(new TextDecoder().decode((await reader.read()).value)).toContain('"i":30');
		await reader.cancel();
		// far past the backlog: the stream ends instead of holding it all
		const many = await new Response(burst(500).res.body).text();
		expect((many.match(/event: log/g) ?? []).length).toBeLessThan(10);
	});

	// regression: keepalives were written past the queue limit of a client that read nothing
	it('adds no keepalive to a full queue and ends a stream whose client stays stalled', async () => {
		vi.useFakeTimers();
		let send!: (event: string, data: unknown) => void;
		let cleaned = false;
		const res = sseResponse(
			new Request('http://panel.test/api/x'),
			(s) => {
				send = s.send;
				return () => void (cleaned = true);
			},
			{ latest: ['stats'], maxQueued: 200, keepaliveMs: 20 }
		);
		send('stats', { big: 'x'.repeat(300) });
		vi.advanceTimersByTime(20);
		// one keepalive interval with a full queue: still open, nothing added
		expect(cleaned).toBe(false);
		vi.advanceTimersByTime(20);
		expect(cleaned).toBe(true);
		vi.useRealTimers();
		const text = await new Response(res.body).text();
		expect(text).not.toContain('keepalive');
	});

	it('keeps sending keepalives to a client that reads', async () => {
		const res = sseResponse(new Request('http://panel.test/api/x'), () => () => {}, {
			keepaliveMs: 10
		});
		const reader = res.body!.getReader();
		const dec = new TextDecoder();
		let seen = '';
		for (let i = 0; i < 3; i++) seen += dec.decode((await reader.read()).value);
		expect(seen).toContain(': keepalive');
		await reader.cancel();
	});

	// review (whole-project analysis): nothing limited how many logs were followed at once
	it('refuses streams past the limit and counts those that ended, however they did', async () => {
		const open = (signal?: AbortSignal) =>
			sseResponse(new Request('http://panel.test/api/x', { signal }), () => () => {});
		expect(() =>
			sseResponse(new Request('http://panel.test/api/x'), () => {
				throw new Error('no such log');
			})
		).toThrow('no such log');
		const gone = new AbortController();
		const all = Array.from({ length: SSE_MAX_OPEN - 1 }, () => open());
		const last = open(gone.signal);
		expect(last.status).toBe(200);
		expect(open().status).toBe(503);
		gone.abort();
		const again = open();
		expect(again.status).toBe(200);
		await Promise.all([...all, again].map((r) => r.body!.cancel()));
		const after = open();
		expect(after.status).toBe(200);
		await after.body!.cancel();
	});
});

// regression: live streams went on after their session was revoked
/** A stream that ends once `open()` says no. */
const whileOpen = (body: ReadableStream<Uint8Array>, open: () => boolean, everyMs: number) =>
	whileWatched(body, (end) => {
		const timer = setInterval(() => {
			if (!open()) end();
		}, everyMs);
		return () => clearInterval(timer);
	});
describe('whileWatched with a session that ends', () => {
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
		// what was produced before the end is bounded by the limit, not by time: the queue (16 KiB)
		// and what may wait behind it (twice that) are 48 lines of this length
		expect(sent).toBeLessThan(60);
		await reader.cancel();
	});
});

// regression: every open stream had a timer and a question of its own about its session
describe('the streams of every sign-in, looked at together', () => {
	const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

	it('asks about all of them in one question and ends those whose sign-in is over', async () => {
		let open = new Set(['a', 'b']);
		const asked: string[][] = [];
		const rounds = sessionRounds((ids) => (asked.push(ids), open), 10);
		const ended: string[] = [];
		const stops = [
			rounds.watch('a', () => ended.push('a1')),
			rounds.watch('a', () => ended.push('a2')),
			rounds.watch('b', () => ended.push('b'))
		];
		await wait(25);
		expect(ended).toEqual([]);
		expect(asked[0]).toEqual(['a', 'b']);
		open = new Set(['b']);
		await wait(25);
		expect(ended.slice(0, 2)).toEqual(['a1', 'a2']);
		expect(ended).not.toContain('b');
		for (const stop of stops) stop();
		expect(rounds.watched).toBe(0);
		const before = asked.length;
		await wait(30);
		expect(asked.length).toBe(before);
	});

	it('ends nothing when the question fails, and ends the stream that is watched', async () => {
		let fail = true;
		const rounds = sessionRounds(() => {
			if (fail) throw new Error('database is locked');
			return new Set<string>();
		}, 10);
		const res = sseResponse(new Request('http://x/'), () => () => undefined);
		const reader = whileWatched(res.body!, (end) => rounds.watch('a', end)).getReader();
		await wait(30);
		expect(rounds.watched).toBe(1);
		fail = false;
		await wait(30);
		// the retry line of the stream's start may wait in it: it is over after that
		let last = await reader.read();
		while (!last.done) last = await reader.read();
		expect(last.done).toBe(true);
		expect(rounds.watched).toBe(0);
	});
});
