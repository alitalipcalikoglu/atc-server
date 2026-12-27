// Takes apart what the clients of the SQL servers write.
import type { Cell } from '#lib/db-data.js';

export type Table = { columns: string[]; rows: Cell[][] };

/**
 * CSV as `psql --csv` writes it. `nothing` is the word it was told to write for a null, which stands
 * without quotes. Of an answer that was cut (`cut`) the last row is left out: it may not be whole.
 */
export function readCsv(text: string, nothing: string, cut = false): Table {
	const rows: Cell[][] = [];
	let row: Cell[] = [];
	let i = 0;
	while (i < text.length) {
		let value: Cell;
		if (text[i] === '"') {
			let from = ++i;
			let whole = '';
			for (;;) {
				const end = text.indexOf('"', i);
				if (end < 0) {
					i = text.length;
					whole += text.slice(from);
					break;
				}
				if (text[end + 1] === '"') {
					whole += text.slice(from, end + 1);
					from = i = end + 2;
					continue;
				}
				whole += text.slice(from, end);
				i = end + 1;
				break;
			}
			value = whole;
		} else {
			const at = i;
			while (i < text.length && text[i] !== ',' && text[i] !== '\n') i++;
			value = text.slice(at, i);
			if (value === nothing) value = null;
		}
		row.push(value);
		if (text[i] === ',') {
			i++;
			// a comma at the very end: one more, empty value
			if (i < text.length) continue;
			row.push('');
		}
		rows.push(row);
		row = [];
		i++;
	}
	if (cut) rows.pop();
	const [head = [], ...rest] = rows;
	return { columns: head.map((c) => c ?? ''), rows: rest };
}

const ENTITIES: Record<string, string> = {
	'&lt;': '<',
	'&gt;': '>',
	'&amp;': '&',
	'&quot;': '"'
};
const plain = (text: string): string => text.replace(/&(?:lt|gt|amp|quot);/g, (e) => ENTITIES[e]);

const PART =
	/<resultset\b[^>]*>|<\/row>|<field name="([^"]*)"(?: xsi:nil="true" \/>|>([^<]*)<\/field>)/g;

/**
 * The result sets of `mysql --xml`: the one format of that client in which a null differs from the
 * word NULL. A set without rows names no columns.
 */
export function readXml(text: string): Table[] {
	const sets: Table[] = [];
	let row: Cell[] = [];
	let names: string[] = [];
	for (const [part, name, value] of text.matchAll(PART)) {
		if (part.startsWith('<resultset')) {
			sets.push({ columns: [], rows: [] });
			row = [];
			names = [];
		} else if (part === '</row>') {
			const set = sets.at(-1);
			if (set) {
				if (!set.columns.length) set.columns = names;
				set.rows.push(row);
			}
			row = [];
			names = [];
		} else {
			names.push(plain(name ?? ''));
			row.push(value === undefined ? null : plain(value));
		}
	}
	return sets;
}
