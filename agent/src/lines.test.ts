import { describe, expect, it } from 'vitest';
import { LINE_PIECE, Lines } from './lines.ts';

function read(pieces: readonly string[], opts?: ConstructorParameters<typeof Lines>[1]): string[] {
	const out: string[] = [];
	const lines = new Lines((l) => out.push(l), opts);
	for (const p of pieces) lines.push(p);
	lines.end();
	return out;
}

describe('a stream cut into lines', () => {
	it('gives each line once, however the pieces fall', () => {
		const text = 'one\ntwo\r\nthree\n\nfive';
		const want = ['one', 'two', 'three', '', 'five'];
		expect(read([text])).toEqual(want);
		expect(read(text.split(''))).toEqual(want);
		for (let cut = 1; cut < text.length; cut++)
			expect(read([text.slice(0, cut), text.slice(cut)]), String(cut)).toEqual(want);
		expect(read(['a\n'])).toEqual(['a']);
		expect(read([''])).toEqual([]);
		// a carriage return inside a line is part of it
		expect(read(['a\rb\n'])).toEqual(['a\rb']);
	});

	it('takes another separator as it is told', () => {
		expect(read(['a\0b\r\0', 'c'], { sep: '\0' })).toEqual(['a', 'b\r', 'c']);
	});

	it('ends a line at a lone carriage return when asked to, as a terminal draws it', () => {
		const want = ['10%', '50%', '100%', 'done', 'next'];
		const text = '10%\r50%\r100%\r\ndone\nnext';
		expect(read([text], { cr: true })).toEqual(want);
		for (let cut = 1; cut < text.length; cut++)
			expect(read([text.slice(0, cut), text.slice(cut)], { cr: true }), String(cut)).toEqual(want);
		expect(read(text.split(''), { cr: true })).toEqual(want);
		// a blank line after one that ended in \r\n is still a blank line
		expect(read(['a\r\n\nb'], { cr: true })).toEqual(['a', '', 'b']);
	});

	it('puts a character together that the pipe cut in two', () => {
		const out: string[] = [];
		const lines = new Lines((l) => out.push(l));
		const bytes = Buffer.from('çay ☕ 🫖\nşeker');
		for (const b of bytes) lines.pushBytes(Buffer.from([b]));
		lines.end();
		expect(out).toEqual(['çay ☕ 🫖', 'şeker']);
	});

	// audit 2026-12-23: a program that never ended its line was kept whole, and looked through
	// again with every piece that came
	it('never keeps more than a piece of a line that does not end', () => {
		const out: string[] = [];
		const lines = new Lines((l) => out.push(l));
		const chunk = 'x'.repeat(1000);
		let kept = 0;
		for (let i = 0; i < 50_000; i++) {
			lines.push(chunk);
			kept = Math.max(kept, (lines as unknown as { tail: string }).tail.length);
		}
		// fifty megabytes went through; what waited was never more than one piece
		expect(kept).toBeLessThanOrEqual(LINE_PIECE);
		expect(out.length).toBe(Math.floor((50_000 * 1000 - 1) / LINE_PIECE));
		expect(out.every((p) => p.length === LINE_PIECE)).toBe(true);
		lines.end();
		expect(out.join('').length).toBe(50_000 * 1000);
	});

	it('hands a long line on in pieces, and its end as the last of them', () => {
		const long = 'a'.repeat(25);
		expect(read([`${long}\nshort\n`], { max: 10 })).toEqual([
			'a'.repeat(10),
			'a'.repeat(10),
			'a'.repeat(5),
			'short'
		]);
		expect(read([long.slice(0, 12), long.slice(12), '\r\nb'], { max: 10 })).toEqual([
			'a'.repeat(10),
			'a'.repeat(10),
			'a'.repeat(5),
			'b'
		]);
		// exactly the bound is one line
		expect(read([`${'a'.repeat(10)}\n`], { max: 10 })).toEqual(['a'.repeat(10)]);
		// a character of two halves stays whole
		const pieces = read([`${'a'.repeat(9)}🫖${'b'.repeat(5)}`], { max: 10 });
		expect(pieces.join('')).toBe(`${'a'.repeat(9)}🫖${'b'.repeat(5)}`);
		expect(pieces[0]).toBe('a'.repeat(9));
	});

	it('looks at what arrives once: its time grows with the bytes, not with what waits', () => {
		const time = (count: number): number => {
			const lines = new Lines(() => undefined, { max: 16 * 1024 * 1024 });
			const chunk = 'x'.repeat(100);
			const started = process.hrtime.bigint();
			for (let i = 0; i < count; i++) lines.push(chunk);
			return Number(process.hrtime.bigint() - started) / 1e6;
		};
		time(2_000);
		const small = Math.max(time(20_000), 0.5);
		const large = time(80_000);
		// four times the input: looking through everything again each time would take sixteen times
		expect(large / small).toBeLessThan(10);
	});
});
