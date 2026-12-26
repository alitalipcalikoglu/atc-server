// Shell-free command line splitting shared by the deploy pipeline and the start-plan parser.
/** Splits a command line into argv: whitespace separated, single/double quotes, backslash escapes. */
export function splitArgs(command: string): string[] {
	const out: string[] = [];
	let cur = '';
	let quote: '"' | "'" | null = null;
	let has = false;
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (quote) {
			if (c === quote) quote = null;
			else if (c === '\\' && quote === '"' && i + 1 < command.length) cur += command[++i];
			else cur += c;
		} else if (c === '"' || c === "'") {
			quote = c;
			has = true;
		} else if (c === '\\' && i + 1 < command.length) cur += command[++i];
		else if (/\s/.test(c)) {
			if (cur || has) out.push(cur);
			cur = '';
			has = false;
		} else cur += c;
	}
	if (cur || has) out.push(cur);
	return out;
}

/**
 * Whether a command line only means what it says in a shell: `&&`, a pipe, a redirect, a variable, or
 * a value given in front of the program. Split into words, `npm run build && npm run seed` handed
 * "&&" and what follows to the build as arguments; it ended well and the second never ran (audit
 * 2026-12-26).
 */
export function needsShell(command: string): boolean {
	if (/^\s*[A-Za-z_]\w*=/.test(command)) return true;
	let quote = '';
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (c === '\\' && quote !== "'") i++;
		else if (quote === c) quote = '';
		else if (quote === "'") continue;
		else if (c === '`' || (c === '$' && /[A-Za-z_{(]/.test(command[i + 1] ?? ''))) return true;
		else if (quote) continue;
		else if (c === '"' || c === "'") quote = c;
		else if (/[&|;<>\n]/.test(c)) return true;
	}
	return false;
}
