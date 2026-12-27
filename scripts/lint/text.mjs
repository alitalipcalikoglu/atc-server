// Reading a source file as text: what every rule of the lint shares.
import { sep } from 'node:path';

// Third-party shadcn-svelte components and generated paraglide output are exempt.
const EXEMPT = /(^|\/)src\/lib\/(components\/ui|paraglide)\//;

export const norm = (p) => p.split(sep).join('/').replace(/\\/g, '/');

export const isExempt = (p) => EXEMPT.test(norm(p));

export const isComment = (t) => /^(\/\/|\/\*|\*|<!--)/.test(t);

export function allowed(lines, i, rule) {
	const re = new RegExp(`dup-check:\\s*allow\\s+${rule}(?![\\w-])`);
	return re.test(lines[i]) || (i > 0 && re.test(lines[i - 1]));
}

// Opening tag text starting at `start`, up to its '>' outside braces.
export function tagAt(s, start) {
	let depth = 0;
	let quote = null;
	for (let k = start; k < s.length; k++) {
		const c = s[k];
		if (quote) {
			if (c === quote) quote = null;
			continue;
		}
		if (c === '"' || c === "'") quote = c;
		else if (c === '{') depth++;
		else if (c === '}') depth--;
		else if (c === '>' && depth <= 0) return s.slice(start, k + 1);
	}
	return s.slice(start);
}

// Line ranges [start, end] (0-based, inclusive) of blocks opened by openRe and closed by closeRe.
export function blockRanges(lines, openRe, closeRe) {
	const ranges = [];
	for (let i = 0; i < lines.length; i++) {
		if (!openRe.test(lines[i])) continue;
		let end = i;
		if (!/\/>\s*$/.test(lines[i])) {
			while (end < lines.length - 1 && !closeRe.test(lines[end])) end++;
		}
		ranges.push([i, end]);
		i = end;
	}
	return ranges;
}

// Removes {...} expressions, including nested braces, so only literal text is left.
export function stripExprs(s) {
	let prev;
	do {
		prev = s;
		s = s.replace(/\{[^{}]*\}/g, '');
	} while (s !== prev);
	return s;
}

/**
 * The index after the bracket that closes the one at `open`. Text in quotes and patterns between
 * slashes are passed over: a bracket in `'a)'` or in `/\)/` closes nothing.
 */
export function closing(text, open) {
	let depth = 0;
	let quote = null;
	for (let i = open; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === '\\') i++;
			else if (quote === '/' && c === '[') i = text.indexOf(']', i + 1);
			else if (c === quote) quote = null;
			if (i < 0) return -1;
		} else if (c === "'" || c === '"' || c === '`') quote = c;
		// a slash where a value begins opens a pattern; anywhere else it divides
		else if (c === '/' && /[(,=:[!&|?{};]\s*$/.test(text.slice(Math.max(0, i - 40), i)))
			quote = '/';
		else if (c === '(') depth++;
		else if (c === ')' && --depth === 0) return i + 1;
	}
	return -1;
}

export const withoutComments = (text) =>
	text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
