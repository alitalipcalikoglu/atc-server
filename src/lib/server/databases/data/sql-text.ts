// Reads SQL a person typed as far as the panel has to: where a statement ends, which word it begins
// with, and whether anything in it is meant for the client and not for the server. What a statement
// may do is decided by the server (a read-only session); this keeps the client's own commands out.

export type SqlDialect = 'postgres' | 'mysql';
export type SqlText = {
	/** The statements, without the `;` between them. */
	statements: string[];
	/** First word of the first statement, in capitals. */
	verb: string;
	/** A backslash outside every value and name: a command of the client. */
	clientCommand: boolean;
	/** A `/*! … *\/` comment, which the server runs. */
	hidden: boolean;
	/** A value, a name or a comment has no end. */
	open: boolean;
};

const DOLLAR = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y;

/** Index after the quote that ends what starts at `from`; -1 without one. */
function closing(text: string, from: number, quote: string, escapes: boolean): number {
	for (let i = from + 1; i < text.length; i++) {
		if (escapes && text[i] === '\\') i++;
		else if (text[i] === quote) {
			if (text[i + 1] !== quote) return i + 1;
			i++;
		}
	}
	return -1;
}

/** Index after a comment block; PostgreSQL counts the ones inside. */
function blockEnd(text: string, from: number, nested: boolean): number {
	let depth = 0;
	for (let i = from; i < text.length; i++) {
		if (text.startsWith('*/', i)) {
			i++;
			if (--depth === 0) return i + 1;
		} else if (text.startsWith('/*', i) && (nested || depth === 0)) {
			i++;
			depth++;
		}
	}
	return -1;
}

export function readSql(text: string, dialect: SqlDialect): SqlText {
	const pg = dialect === 'postgres';
	const out: SqlText = {
		statements: [],
		verb: '',
		clientCommand: false,
		hidden: false,
		open: false
	};
	let start = 0;
	/** Whether the statement has anything but blanks and comments yet. */
	let filled = false;
	const take = (end: number): void => {
		if (filled) out.statements.push(text.slice(start, end).trim());
		filled = false;
	};
	let i = 0;
	const skip = (to: number): void => {
		if (to < 0) out.open = true;
		i = to < 0 ? text.length : to;
	};
	const lineEnd = (): number => {
		const end = text.indexOf('\n', i);
		return end < 0 ? text.length : end + 1;
	};
	while (i < text.length) {
		const c = text[i];
		if (/\s/.test(c)) i++;
		// MySQL takes `--` for a comment only before a blank
		else if (text.startsWith('--', i) && (pg || /^$|\s/.test(text[i + 2] ?? ''))) skip(lineEnd());
		else if (c === '#' && !pg) skip(lineEnd());
		else if (text.startsWith('/*', i)) {
			if (!pg && /[!M]/.test(text[i + 2] ?? '')) out.hidden = true;
			skip(blockEnd(text, i, pg));
		} else if (c === ';') {
			take(i);
			start = ++i;
		} else {
			filled = true;
			if (c === "'") {
				const escapes = !pg || /(?:^|[^\w$])e$/i.test(text.slice(Math.max(0, i - 2), i));
				skip(closing(text, i, c, escapes));
			} else if (c === '"') skip(closing(text, i, c, !pg));
			else if (c === '`' && !pg) skip(closing(text, i, c, false));
			else if (c === '$' && pg && !/[\w$]/.test(text[i - 1] ?? '')) {
				DOLLAR.lastIndex = i;
				const tag = DOLLAR.exec(text)?.[0];
				if (!tag) i++;
				else {
					const end = text.indexOf(tag, i + tag.length);
					skip(end < 0 ? -1 : end + tag.length);
				}
			} else {
				if (c === '\\') out.clientCommand = true;
				if (!out.verb)
					out.verb = (/^[A-Za-z_]+/.exec(text.slice(i, i + 40))?.[0] ?? '').toUpperCase();
				i++;
			}
		}
	}
	take(text.length);
	return out;
}

/** Words a statement that only reads begins with. */
const READS = new Set(['SELECT', 'WITH', 'SHOW', 'EXPLAIN', 'DESCRIBE', 'DESC', 'TABLE', 'VALUES']);
export const onlyReads = (sql: SqlText): boolean => READS.has(sql.verb) && !sql.hidden;

/** A routine of MySQL: the `;` in its body belong to it. */
export const isRoutine = (text: string): boolean =>
	/^\s*create\s+(?:or\s+replace\s+)?(?:definer\s*=\s*\S+\s+)?(?:procedure|function|trigger|event)\b/i.test(
		text
	);
