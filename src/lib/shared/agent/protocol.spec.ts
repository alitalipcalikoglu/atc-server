import { describe, expect, it } from 'vitest';
import { FrameReader, frameLine, MAX_FRAME_BYTES, serverFrame } from './protocol.ts';

function read(chunks: readonly string[]): { lines: string[]; ok: boolean } {
	const lines: string[] = [];
	const reader = new FrameReader();
	let ok = true;
	for (const c of chunks) ok = ok && reader.push(c, (l) => lines.push(l));
	return { lines, ok };
}

describe('frames read from a socket', () => {
	it('come out one by one, however the socket cut them', () => {
		const text = '{"a":1}\n\n  \n{"b":2}\n{"c":3}';
		expect(read([text, '\n'])).toEqual({ lines: ['{"a":1}', '{"b":2}', '{"c":3}'], ok: true });
		expect(read(text.split('')).lines).toEqual(['{"a":1}', '{"b":2}']);
	});

	// audit 2026-12-23: everything that had arrived was measured before it was cut into frames. A
	// frame near the limit that came with the start of the next one counted as one frame too long,
	// and the connection was closed over it, with every other request that ran on it
	it('takes a frame near the limit that arrives together with the next one', () => {
		const big = 'x'.repeat(MAX_FRAME_BYTES - 10);
		const next = 'y'.repeat(5000);
		const { lines, ok } = read([big.slice(0, 900_000), `${big.slice(900_000)}\n${next}\n`]);
		expect(ok).toBe(true);
		expect(lines.map((l) => l.length)).toEqual([big.length, next.length]);
		// the same with the second one still on its way
		expect(read([`${big}\n${next}`]).ok).toBe(true);
	});

	it('gives up on a frame that is longer than one may be, with or without its end', () => {
		expect(read(['x'.repeat(MAX_FRAME_BYTES + 1)]).ok).toBe(false);
		expect(read([`${'x'.repeat(MAX_FRAME_BYTES + 1)}\n`])).toEqual({ lines: [], ok: false });
		// in pieces too: what waits is never more than a frame
		const pieces = Array.from({ length: 20 }, () => 'x'.repeat(64 * 1024));
		expect(read(pieces).ok).toBe(false);
		expect(read([`${'x'.repeat(MAX_FRAME_BYTES)}\n`]).ok).toBe(true);
	});
});

describe('the line a frame of the agent travels as', () => {
	it('is the frame and a line end', () => {
		const frame = { id: 'a', event: 'log' as const, data: { line: 'çay ☕' } };
		expect(frameLine(frame)).toBe(`${JSON.stringify(frame)}\n`);
		// characters of several bytes count as what they are on the wire
		const wide = { id: 'a', event: 'log' as const, data: { line: '☕'.repeat(300_000) } };
		expect(frameLine(wide)).toBe(`${JSON.stringify(wide)}\n`);
	});

	// the panel closes the connection over a longer one, and with it everything else it had running
	it('never is longer than the panel takes', () => {
		let told = 0;
		const tooLong = () => void told++;
		// a megabyte of bytes that each take six characters on the way
		const line = '\u0000'.repeat(200_000);
		expect(frameLine({ id: 'a', event: 'log', data: { line } }, tooLong)).toBeNull();
		const answer = frameLine(
			{ id: 'a', ok: true, result: { text: 'x'.repeat(MAX_FRAME_BYTES) } },
			tooLong
		);
		expect(told).toBe(2);
		expect(answer?.endsWith('\n')).toBe(true);
		expect(serverFrame.parse(JSON.parse(answer ?? ''))).toMatchObject({
			id: 'a',
			ok: false,
			error: { code: 'internal' }
		});
		for (const chars of [MAX_FRAME_BYTES - 200, 400_000]) {
			const sent = frameLine({ id: 'a', event: 'log', data: { line: '☕'.repeat(chars / 3) } });
			if (sent !== null) expect(Buffer.byteLength(sent)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
		}
	});
});
