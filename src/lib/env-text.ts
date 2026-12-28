// The variables of an app as text, one KEY=value per line: what the editor shows and reads, and what
// `.env.example` files hold. `parseEnv(envToText(env))` gives `env` back for every value.

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const UNESCAPE: Record<string, string> = { n: '\n', r: '\r', '"': '"', '\\': '\\' };

/** A value in quotes that end on a later line or this one; null when it is not written like that. */
function quoted(text: string): { value: string; length: number } | null {
	const double = /^"((?:[^"\\]|\\[\s\S])*)"[ \t]*(?:#[^\n]*)?(?=\n|$)/.exec(text);
	if (double)
		return {
			value: double[1].replace(/\\([nr"\\])/g, (_, c: string) => UNESCAPE[c]),
			length: double[0].length
		};
	const single = /^'([^']*)'[ \t]*(?:#[^\n]*)?(?=\n|$)/.exec(text);
	return single && { value: single[1], length: single[0].length };
}

/**
 * KEY=value lines (`#` comments, quotes optional) as an object, and the numbers of the lines that are
 * neither. In double quotes `\n`, `\"` and `\\` are read as in dotenv; a quoted value may run over
 * several lines (a key file). Without quotes a value ends before ` #`, as in dotenv. An `export ` in
 * front of the name is passed over.
 */
export function parseEnv(input: string): { env: Record<string, string>; badLines: number[] } {
	const env: Record<string, string> = {};
	const badLines: number[] = [];
	const text = input.replace(/\r\n?/g, '\n');
	let line = 1;
	for (let at = 0; at < text.length;) {
		const newline = text.indexOf('\n', at);
		const end = newline < 0 ? text.length : newline;
		const raw = text.slice(at, end);
		const eq = raw.indexOf('=');
		const key =
			eq > 0
				? raw
						.slice(0, eq)
						.trim()
						.replace(/^export\s+/, '')
				: '';
		if (!raw.trim() || raw.trim().startsWith('#')) at = end + 1;
		else if (!KEY.test(key)) {
			badLines.push(line);
			at = end + 1;
		} else {
			const from = at + eq + 1 + /^[ \t]*/.exec(raw.slice(eq + 1))![0].length;
			const q = quoted(text.slice(from));
			env[key] = q
				? q.value
				: raw
						.slice(eq + 1)
						.replace(/\s+#.*$/, '')
						.trim();
			if (q) {
				line += text.slice(from, from + q.length).split('\n').length - 1;
				at = from + q.length + 1;
			} else at = end + 1;
		}
		line++;
	}
	return { env, badLines };
}

/**
 * The names among the variables that the dynamic loader obeys (`LD_PRELOAD`, `LD_LIBRARY_PATH`,
 * `LD_AUDIT`…): each makes every program the application starts load code from where it says.
 * The editor says so and a repository's example file never proposes one.
 */
export const isLoaderName = (key: string): boolean => /^LD_[A-Za-z0-9_]+$/.test(key);
export const loaderNames = (text: string): string[] =>
	Object.keys(parseEnv(text).env).filter(isLoaderName);

export function envToText(env: Record<string, string>): string {
	return Object.entries(env)
		.map(([k, v]) => {
			if (!/[\s#"'\\]/.test(v)) return `${k}=${v}`;
			const body = v.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
			return `${k}="${body}"`;
		})
		.join('\n');
}
