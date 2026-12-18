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

/** One entry of nodejs.org/dist/index.json (the fields used here). */
export type NodeRelease = { version: string; lts: string | false; date: string };
/** What to install for a range. `lts` is the same version when it is an LTS release, else null. */
export type NodePick = { version: string | null; lts: string | null };

const STABLE = /^v\d+\.\d+\.\d+$/;
/** A release line that shipped nothing for this long is past its end of life. */
const SUPPORTED_MS = 180 * 86_400_000;
const parts = (v: string) => v.slice(1).split('.').map(Number) as [number, number, number];
const newer = (a: NodeRelease, b: NodeRelease) => {
	const [x, y] = [parts(a.version), parts(b.version)];
	return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
};

/**
 * The release to install for a range: the newest patch of the lowest LTS line that satisfies it
 * and still gets releases (nearest to what the project asks for, supported for longest of those
 * it was tested on). Pre-releases (`v27.0.0-alpha…`) never count. With no LTS release in the range
 * the newest stable release is picked and `lts` stays null, so the caller can warn.
 */
export function pickNodeRelease(
	list: readonly NodeRelease[],
	range: string,
	now = Date.now()
): NodePick {
	const stable = list.filter((e) => STABLE.test(e.version));
	const lastShip = new Map<number, number>();
	for (const e of stable) {
		const major = parts(e.version)[0];
		lastShip.set(major, Math.max(lastShip.get(major) ?? 0, Date.parse(e.date) || 0));
	}
	const fits = stable.filter((e) => satisfies(e.version, range)).sort(newer);
	const ltsAll = fits.filter((e) => e.lts !== false);
	const ltsLive = ltsAll.filter(
		(e) => now - (lastShip.get(parts(e.version)[0]) ?? 0) <= SUPPORTED_MS
	);
	const pool = ltsLive.length > 0 ? ltsLive : ltsAll;
	if (pool.length > 0) {
		const lowest = Math.min(...pool.map((e) => parts(e.version)[0]));
		const pick = pool.find((e) => parts(e.version)[0] === lowest)!.version;
		return { version: pick, lts: pick };
	}
	return { version: fits[0]?.version ?? null, lts: null };
}
