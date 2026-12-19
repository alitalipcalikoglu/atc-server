import { describe, expect, it } from 'vitest';
import { diffRows, lineDiff } from './line-diff.js';

describe('line diff', () => {
	it('marks the added and removed lines and keeps the rest', () => {
		const d = lineDiff('a\nb\nc\nd', 'a\nB\nc\nd\ne');
		expect(d).toEqual([
			{ op: 'same', text: 'a' },
			{ op: 'del', text: 'b' },
			{ op: 'add', text: 'B' },
			{ op: 'same', text: 'c' },
			{ op: 'same', text: 'd' },
			{ op: 'add', text: 'e' }
		]);
		expect(lineDiff('x\r\ny', 'x\ny').every((l) => l.op === 'same')).toBe(true);
	});

	it('shows only the changes with context, folding long unchanged runs', () => {
		const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
		const after = before.replace('l10', 'L10');
		const rows = diffRows(lineDiff(before, after), 1);
		expect(rows).toEqual([
			{ op: 'gap', count: 9 },
			{ op: 'same', text: 'l9' },
			{ op: 'del', text: 'l10' },
			{ op: 'add', text: 'L10' },
			{ op: 'same', text: 'l11' },
			{ op: 'gap', count: 8 }
		]);
	});

	it('stays bounded on very long files', () => {
		const big = (p: string) => Array.from({ length: 5000 }, (_, i) => `${p}${i}`).join('\n');
		const d = lineDiff(big('a'), big('b'));
		expect(d.filter((l) => l.op === 'del')).toHaveLength(5000);
		expect(d.filter((l) => l.op === 'add')).toHaveLength(5000);
	});
});
