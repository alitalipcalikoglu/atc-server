import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
	FLOW_HEAD_CHARS,
	FLOW_HEAD_LINES,
	FLOW_PAUSE_BYTES,
	FLOW_TAIL_LINE_CHARS,
	FLOW_TAIL_LINES,
	FLOW_WINDOW_MS,
	caughtUp,
	gapLine,
	holdBack,
	LineMeter
} from './output-flow.ts';

type L = { line: string };
function meter() {
	let now = 1_000_000;
	const out: string[] = [];
	const m = new LineMeter<L>(
		(l) => out.push(l.line),
		(n) => ({ line: gapLine(n) }),
		() => now
	);
	return { m, out, pass: (ms: number) => (now += ms) };
}

// audit 2026-12-23: each line a program wrote was a frame to the panel, however fast they came
describe('output measured on its way to people', () => {
	it('lets output of an ordinary speed through untouched, line by line and at once', () => {
		const { m, out, pass } = meter();
		for (let second = 0; second < 5; second++) {
			for (let i = 0; i < FLOW_HEAD_LINES; i++) m.push({ line: `${second}:${i}` });
			pass(FLOW_WINDOW_MS);
		}
		m.flush();
		expect(out.length).toBe(5 * FLOW_HEAD_LINES);
		expect(out[0]).toBe('0:0');
		expect(out.at(-1)).toBe(`4:${FLOW_HEAD_LINES - 1}`);
	});

	it('keeps the first lines of a second and the newest, and says how many are missing between', () => {
		const { m, out } = meter();
		const total = 250_000;
		for (let i = 0; i < total; i++) m.push({ line: `l${i}` });
		// nothing beyond the quota went on yet: it waits for the end of the window
		expect(out.length).toBe(FLOW_HEAD_LINES);
		m.flush();
		const missing = total - FLOW_HEAD_LINES - FLOW_TAIL_LINES;
		expect(out.length).toBe(FLOW_HEAD_LINES + 1 + FLOW_TAIL_LINES);
		expect(out[FLOW_HEAD_LINES]).toBe(gapLine(missing));
		expect(out[FLOW_HEAD_LINES - 1]).toBe(`l${FLOW_HEAD_LINES - 1}`);
		// the last thing a failing build says is the reason
		expect(out.slice(-3)).toEqual([`l${total - 3}`, `l${total - 2}`, `l${total - 1}`]);
		expect(out[FLOW_HEAD_LINES + 1]).toBe(`l${total - FLOW_TAIL_LINES}`);
	});

	it('hands on what waits when the window ends, without another line to wake it', async () => {
		vi.useFakeTimers();
		try {
			const out: string[] = [];
			const m = new LineMeter<L>(
				(l) => out.push(l.line),
				(n) => ({ line: gapLine(n) })
			);
			for (let i = 0; i < FLOW_HEAD_LINES + 5; i++) m.push({ line: `l${i}` });
			expect(out.length).toBe(FLOW_HEAD_LINES);
			await vi.advanceTimersByTimeAsync(FLOW_WINDOW_MS + 1);
			// five waited, none was displaced: no line about missing ones
			expect(out.length).toBe(FLOW_HEAD_LINES + 5);
			expect(out.at(-1)).toBe(`l${FLOW_HEAD_LINES + 4}`);
			// and the next window has its own quota
			m.push({ line: 'next' });
			expect(out.at(-1)).toBe('next');
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('counts characters too: a few very long lines are a flood as well', () => {
		const { m, out } = meter();
		const long = 'x'.repeat(64 * 1024);
		for (let i = 0; i < 10; i++) m.push({ line: long });
		expect(out.length).toBe(FLOW_HEAD_CHARS / long.length);
		m.push({ line: 'short' });
		m.flush();
		// in order, and the long ones that waited were cut
		expect(out.at(-1)).toBe('short');
		expect(out.slice(4, -1).every((l) => l.length === FLOW_TAIL_LINE_CHARS)).toBe(true);
		expect(out.length).toBe(11);
	});

	it('holds a bounded number of lines however many arrive', () => {
		const { m } = meter();
		for (let i = 0; i < 100_000; i++) m.push({ line: 'y'.repeat(5000) });
		const kept = (m as unknown as { tail: L[] }).tail;
		expect(kept.length).toBe(FLOW_TAIL_LINES);
		expect(kept.every((l) => l.line.length === FLOW_TAIL_LINE_CHARS)).toBe(true);
		m.flush();
	});
});

describe('a source that waits for the panel', () => {
	function setup() {
		const sock = new EventEmitter();
		let backlog = 0;
		const ac = new AbortController();
		const source = { pause: vi.fn(), resume: vi.fn() };
		const check = holdBack(
			{
				backlog: () => backlog,
				onDrain: (fn) => void sock.once('drain', fn),
				signal: ac.signal
			},
			source
		);
		return { sock, source, check, ac, set: (n: number) => (backlog = n) };
	}

	it('stops while too much waits for the panel and goes on when it was read', () => {
		const { sock, source, check, set } = setup();
		set(FLOW_PAUSE_BYTES);
		check();
		expect(source.pause).not.toHaveBeenCalled();
		set(FLOW_PAUSE_BYTES + 1);
		check();
		check();
		expect(source.pause).toHaveBeenCalledTimes(1);
		expect(sock.listenerCount('drain')).toBe(1);
		sock.emit('drain');
		expect(source.resume).toHaveBeenCalledTimes(1);
		// and again the next time
		check();
		expect(source.pause).toHaveBeenCalledTimes(2);
	});

	it('goes on when the operation is ended: nobody will read the socket any more', () => {
		const { source, check, ac, set } = setup();
		set(FLOW_PAUSE_BYTES * 2);
		check();
		expect(source.pause).toHaveBeenCalledTimes(1);
		ac.abort();
		expect(source.resume).toHaveBeenCalledTimes(1);
		check();
		expect(source.pause).toHaveBeenCalledTimes(1);
	});

	it('makes a loop wait the same way, and lets it go when the operation is over', async () => {
		const sock = new EventEmitter();
		const ac = new AbortController();
		let backlog = 0;
		const flow = {
			backlog: () => backlog,
			onDrain: (fn: () => void) => void sock.once('drain', fn),
			signal: ac.signal
		};
		expect(caughtUp(flow)).toBeUndefined();
		backlog = FLOW_PAUSE_BYTES + 1;
		let done = 0;
		void caughtUp(flow)?.then(() => done++);
		void caughtUp(flow)?.then(() => done++);
		await Promise.resolve();
		expect(done).toBe(0);
		sock.emit('drain');
		await new Promise((r) => setImmediate(r));
		expect(done).toBe(2);
		void caughtUp(flow)?.then(() => done++);
		ac.abort();
		await new Promise((r) => setImmediate(r));
		expect(done).toBe(3);
		expect(caughtUp(flow)).toBeUndefined();
	});

	it('leaves a caller alone that cannot say what waits', () => {
		const source = { pause: vi.fn(), resume: vi.fn() };
		const check = holdBack({ signal: new AbortController().signal }, source);
		check();
		expect(source.pause).not.toHaveBeenCalled();
	});
});
