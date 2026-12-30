// Broken input for whatever reads text from outside: pieces of real input cut, doubled, swapped and
// mixed with what a parser trips over. The same seed gives the same input, so a failure can be
// looked at again.
const NASTY = [
	'\0',
	'\n',
	'\r\n',
	'\t',
	' ',
	':',
	'#',
	'-',
	'"',
	"'",
	'`',
	'\\',
	'/',
	'..',
	'../',
	'%',
	'%2e%2e%2f',
	'%zz',
	'{',
	'}',
	'[',
	']',
	'${',
	'$',
	'&a',
	'*a',
	'<<: *a',
	'!!js/function',
	'|',
	'>',
	'@',
	'\ufeff',
	'\u202e',
	'\ud800',
	'İ',
	'ğ',
	'𝒳',
	'0',
	'-1',
	'65536',
	'1e309',
	'NaN',
	'__proto__',
	'constructor',
	'toString',
	'null',
	'true',
	'9'.repeat(40),
	' '.repeat(300),
	'a'.repeat(300),
	'('.repeat(60),
	'[['.repeat(60)
];

/** A small generator of its own (mulberry32): `Math.random` could not be repeated. */
function dice(seed: number): (sides: number) => number {
	let s = seed >>> 0;
	return (sides) => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * sides);
	};
}

/** `count` broken versions of the samples, and the samples themselves. */
export function* brokenInput(
	samples: readonly string[],
	count = 1500,
	seed = 1
): Generator<string> {
	yield* samples;
	yield '';
	const roll = dice(seed);
	const one = (list: readonly string[]): string => list.at(roll(list.length)) ?? '';
	for (let n = 0; n < count; n++) {
		let text = one(samples);
		for (let times = roll(4) + 1; times > 0; times--) {
			const [a, b] = [roll(text.length + 1), roll(text.length + 1)].sort((x, y) => x - y) as [
				number,
				number
			];
			const how = roll(6);
			if (how === 0) text = text.slice(0, a) + text.slice(b);
			else if (how === 1) text = text.slice(0, a);
			else if (how === 2) text = text.slice(0, b) + text.slice(a);
			else if (how === 3) text = text.slice(0, a) + one(samples).slice(roll(40)) + text.slice(b);
			else text = text.slice(0, a) + one(NASTY) + text.slice(a + (how === 4 ? 0 : 1));
		}
		yield text.slice(0, 20_000);
	}
}

/** One read may take this long: far more than any needs, far less than a pattern that runs away. */
const SLOW_MS = 400;
/**
 * Gives every broken input to `read`; what it throws, how long it takes and what `wrong` says of the
 * answer come back as sentences. None: it stood.
 */
export function troubles<T>(
	samples: readonly string[],
	read: (text: string) => T,
	wrong: (answer: T, text: string) => string | null | false = () => null
): string[] {
	const found = new Map<string, string>();
	for (const text of brokenInput(samples)) {
		const from = performance.now();
		let said: string | null | false;
		try {
			said = wrong(read(text), text);
		} catch (e) {
			said = `throws ${e instanceof Error ? `${e.name}: ${e.message.slice(0, 80)}` : String(e)}`;
		}
		const ms = performance.now() - from;
		if (ms > SLOW_MS) said = 'is slow';
		if (said && !found.has(said)) found.set(said, `${said}: ${JSON.stringify(text.slice(0, 200))}`);
	}
	return [...found.values()].slice(0, 8);
}
