// Reads a compose file line by line, so that what is changed in it leaves the rest as it was written.

export type Line = { text: string; indent: number; blank: boolean };

export const toLines = (yaml: string): Line[] =>
	yaml
		.replace(/\r\n?/g, '\n')
		.split('\n')
		.map((text) => {
			const body = text.replace(/^\s+/, '');
			return {
				text,
				indent: text.length - body.length,
				blank: body === '' || body.startsWith('#')
			};
		});

const ITEM = /^\s*-(\s|$)/;

/**
 * Index of the line ending the block that starts at `from` (lines deeper than `indent`). The items
 * of a list may stand in the column of their key (`ports:` above `- "80:80"`): YAML reads them as
 * its list, and most files are written so.
 */
export function blockEnd(lines: Line[], from: number, indent: number): number {
	const opens = keyOf(lines[from]) !== null && valueOf(lines[from]) === '';
	const inside = (l: Line) =>
		l.blank || l.indent > indent || (opens && l.indent === indent && ITEM.test(l.text));
	let i = from + 1;
	while (i < lines.length && inside(lines[i])) i++;
	// trailing blank lines belong to what follows
	while (i - 1 > from && lines[i - 1].blank) i--;
	return i;
}

// a key as written, also in quotes (`"worker":`, `'worker':`): YAML reads all three the same
// (before: a quoted service name was not seen, so it was neither pinned nor named as missed)
const KEY = /^\s*(?:"([^"\\]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:(?:\s|$)/;

export const keyOf = (l: Line): string | null => {
	const k = l.blank ? null : KEY.exec(l.text);
	return k ? (k[1] ?? k[2] ?? k[3] ?? null) : null;
};

export const valueOf = (l: Line): string =>
	l.text
		.replace(KEY, '')
		.replace(/\s+#.*$/, '')
		.trim();

export const unquote = (s: string): string => s.trim().replace(/^(['"])(.*)\1$/, '$2');

/** The direct children of the block opened at `start`: key → line index. */
export function children(lines: Line[], start: number, end: number): Map<string, number> {
	const out = new Map<string, number>();
	let indent = -1;
	for (let i = start + 1; i < end; i++) {
		if (lines[i].blank) continue;
		if (indent < 0) indent = lines[i].indent;
		if (lines[i].indent !== indent) continue;
		const k = keyOf(lines[i]);
		if (k) out.set(k, i);
	}
	return out;
}

/** The items of a list block (`- a` lines with their continuation), or a flow list `[a, b]`. */
export function listItems(
	lines: Line[],
	at: number
): { start: number; end: number; text: string }[] {
	const inline = valueOf(lines[at]);
	if (inline.startsWith('['))
		return inline
			.replace(/^\[|\]$/g, '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean)
			.map((text) => ({ start: at, end: at, text }));
	const end = blockEnd(lines, at, lines[at].indent);
	const out: { start: number; end: number; text: string }[] = [];
	for (let i = at + 1; i < end; i++) {
		if (lines[i].blank || !ITEM.test(lines[i].text)) continue;
		const e = blockEnd(lines, i, lines[i].indent);
		out.push({
			start: i,
			end: e,
			text: lines
				.slice(i, e)
				.map((l) => l.text.trim().replace(/\s+#.*$/, ''))
				.join('\n')
				.replace(/^-\s*/, '')
		});
	}
	return out;
}
