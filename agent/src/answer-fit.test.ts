import { describe, expect, it } from 'vitest';
import { ANSWER_BYTES, cutLine, newestThatFit, wireBytes } from './answer-fit.ts';
import { LINE_PIECE } from './lines.ts';
import { frameLine, MAX_FRAME_BYTES } from '../../src/lib/shared/agent/protocol.ts';

// audit 2026-12-23: the last 5000 lines of a log with long lines made an answer longer than a frame
describe('the lines of one answer', () => {
	it('are all sent while they fit, in their order', () => {
		const lines = ['one', 'two', 'three'];
		expect(newestThatFit(lines)).toEqual(lines);
		expect(newestThatFit([])).toEqual([]);
	});

	it('are the newest that fit when they do not, counted as bytes on the way', () => {
		const lines = Array.from({ length: 5000 }, (_, i) => `${i}:${'x'.repeat(1000)}`);
		const sent = newestThatFit(lines);
		expect(sent.length).toBeGreaterThan(400);
		expect(sent.length).toBeLessThan(600);
		expect(sent.at(-1)).toBe(lines.at(-1));
		expect(sent[0]).toBe(lines[lines.length - sent.length]);
		expect(wireBytes(sent)).toBeLessThanOrEqual(ANSWER_BYTES + 2);
		// letters of several bytes and characters that are escaped count as what they take
		const wide = Array.from({ length: 2000 }, () => 'ş☕\u0001'.repeat(200));
		expect(wireBytes(newestThatFit(wide))).toBeLessThanOrEqual(ANSWER_BYTES + 2);
		expect(newestThatFit(wide).length).toBeLessThan(wide.length);
	});

	it('include the newest one even when it alone is over the room, and it still fits in a frame', () => {
		// the worst a line can be after the cut: every character takes six bytes on the way
		const worst = cutLine('\u0001'.repeat(LINE_PIECE * 3));
		expect(worst.length).toBe(LINE_PIECE + 1);
		const out = newestThatFit(['older', worst], ANSWER_BYTES / 2);
		const err = newestThatFit(['older', worst], ANSWER_BYTES / 2);
		expect(out).toEqual([worst]);
		const line = frameLine({ id: 'a', ok: true, result: { out, err } });
		expect(line).not.toBeNull();
		expect(Buffer.byteLength(line!)).toBeLessThan(MAX_FRAME_BYTES);
		expect(JSON.parse(line!)).toMatchObject({ ok: true });
	});

	it('leave a line of ordinary length as it is', () => {
		expect(cutLine('short')).toBe('short');
		expect(cutLine('x'.repeat(LINE_PIECE))).toHaveLength(LINE_PIECE);
	});

	it('take objects as well as strings', () => {
		const entries = Array.from({ length: 3000 }, (_, i) => ({
			cursor: `c${i}`,
			message: 'm'.repeat(500)
		}));
		const sent = newestThatFit(entries);
		expect(sent.at(-1)).toBe(entries.at(-1));
		expect(wireBytes(sent)).toBeLessThanOrEqual(ANSWER_BYTES + 2);
	});
});
