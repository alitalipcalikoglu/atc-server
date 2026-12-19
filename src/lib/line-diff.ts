// A line diff for showing what changes in a text file (a compose file waiting at its source):
// the longest common subsequence of lines, then only the changed lines with a little context.

export type DiffLine = { op: 'same' | 'add' | 'del'; text: string };
export type DiffRow = DiffLine | { op: 'gap'; count: number };

/** Beyond this many lines on a side the table would be too large: everything is shown as changed. */
const MAX_LINES = 4000;

export function lineDiff(before: string, after: string): DiffLine[] {
	const a = before.replace(/\r\n?/g, '\n').split('\n');
	const b = after.replace(/\r\n?/g, '\n').split('\n');
	// common head and tail first: most changes touch a few lines in the middle
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head++;
	let tail = 0;
	while (
		tail < a.length - head &&
		tail < b.length - head &&
		a[a.length - 1 - tail] === b[b.length - 1 - tail]
	)
		tail++;
	const x = a.slice(head, a.length - tail);
	const y = b.slice(head, b.length - tail);
	const middle: DiffLine[] = [];
	if (x.length > MAX_LINES || y.length > MAX_LINES) {
		middle.push(...x.map((text) => ({ op: 'del' as const, text })));
		middle.push(...y.map((text) => ({ op: 'add' as const, text })));
	} else {
		// lengths of the common subsequence of x[i..] and y[j..]
		const w = y.length + 1;
		const t = new Uint16Array((x.length + 1) * w);
		for (let i = x.length - 1; i >= 0; i--)
			for (let j = y.length - 1; j >= 0; j--)
				t[i * w + j] =
					x[i] === y[j]
						? t[(i + 1) * w + j + 1] + 1
						: Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
		let i = 0;
		let j = 0;
		while (i < x.length && j < y.length) {
			if (x[i] === y[j]) {
				middle.push({ op: 'same', text: x[i] });
				i++;
				j++;
			} else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) middle.push({ op: 'del', text: x[i++] });
			else middle.push({ op: 'add', text: y[j++] });
		}
		while (i < x.length) middle.push({ op: 'del', text: x[i++] });
		while (j < y.length) middle.push({ op: 'add', text: y[j++] });
	}
	return [
		...a.slice(0, head).map((text) => ({ op: 'same' as const, text })),
		...middle,
		...a.slice(a.length - tail).map((text) => ({ op: 'same' as const, text }))
	];
}

/** The changed lines with `context` unchanged lines around them; longer runs become one gap. */
export function diffRows(lines: DiffLine[], context = 2): DiffRow[] {
	const near = lines.map((l) => l.op !== 'same');
	const keep = lines.map((_, i) => {
		for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++)
			if (near[k]) return true;
		return false;
	});
	const out: DiffRow[] = [];
	let gap = 0;
	lines.forEach((l, i) => {
		if (keep[i]) {
			if (gap) out.push({ op: 'gap', count: gap });
			gap = 0;
			out.push(l);
		} else gap++;
	});
	if (gap) out.push({ op: 'gap', count: gap });
	return out;
}
