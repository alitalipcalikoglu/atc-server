// Whether a Node release matches a version range as projects write them (`.nvmrc`, `engines`).
// Shared by the agent (picking a download) and the panel (picking an installed runtime).
export function satisfies(version: string, range: string): boolean {
	// Supports: "22", "22.x", ">=22", ">=22.12", "^22.0.0", "~22.1.0", "22 || 24", "*"
	const [maj, min, pat] = version.replace(/^v/, '').split('.').map(Number) as [
		number,
		number,
		number
	];
	const num = (s: string) =>
		s.split('.').map((x) => (x === 'x' || x === '*' ? undefined : Number(x)));
	return range
		.split('||')
		.map((r) => r.trim())
		.some((r) => {
			if (r === '' || r === '*') return true;
			return r.split(/\s+/).every((part) => {
				const m = /^(>=|<=|>|<|\^|~|=)?v?(\d+(?:\.\d+)?(?:\.\d+)?|\d+\.x|\d+\.\d+\.x)$/.exec(part);
				if (!m) return false;
				const [, op = '', v] = m;
				const [a, b, c] = num(v ?? '');
				const cmp = (a2: number, b2: number, c2: number) =>
					maj !== a2 ? maj - a2 : min !== b2 ? min - b2 : pat - c2;
				const lo = cmp(a ?? 0, b ?? 0, c ?? 0);
				if (op === '>=') return lo >= 0;
				if (op === '>') return lo > 0;
				if (op === '<=') return lo <= 0;
				if (op === '<') return lo < 0;
				if (op === '^') return maj === a && lo >= 0;
				if (op === '~') return maj === a && (b === undefined || min === b) && lo >= 0;
				return maj === a && (b === undefined || min === b) && (c === undefined || pat === c);
			});
		});
}
