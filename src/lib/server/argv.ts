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
