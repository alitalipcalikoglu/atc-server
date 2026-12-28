import { describe, expect, it } from 'vitest';
import { envToText, isLoaderName, loaderNames, parseEnv } from './env-text.js';

describe('variables as text', () => {
	it('reads comments, quotes and plain values', () => {
		const r = parseEnv('# comment\nA=1\nB="two words"\nbad line\n1X=no\nC=\'q\'\nPORT=99');
		expect(r.env).toEqual({ A: '1', B: 'two words', C: 'q', PORT: '99' });
		expect(r.badLines).toEqual([4, 5]);
		expect(envToText({ A: '1', B: 'two words' })).toBe('A=1\nB="two words"');
	});

	// regression: opening the editor and saving changed values with quotes or backslashes
	it('gives every value back as it was, however often it is saved', () => {
		const env = {
			JSON: '{"a":"b \\"c\\""}',
			PATHS: 'C:\\new\\temp',
			REGEX: '^\\d+\\\\$',
			PEM: '-----BEGIN KEY-----\nab+/=\n-----END KEY-----\n',
			CRLF: 'a\r\nb',
			QUOTES: `it's "both"`,
			WRAPPED: '"quoted"',
			SINGLE: "'q'",
			SPACES: '  around  ',
			TAB: '\tx',
			HASH: 'a#b',
			EQ: 'a=b==',
			EMPTY: '',
			UNICODE: 'çğ \u0001'
		};
		let now: Record<string, string> = env;
		for (let i = 0; i < 3; i++) {
			const r = parseEnv(envToText(now));
			expect(r.badLines).toEqual([]);
			now = r.env;
		}
		expect(now).toEqual(env);
	});

	it('reads a key file pasted over several lines, and counts its lines', () => {
		const r = parseEnv('KEY="-----BEGIN\nabc=\n-----END"\nB=2\nnope\nC=\'x\ny\' # note');
		expect(r.env).toEqual({ KEY: '-----BEGIN\nabc=\n-----END', B: '2', C: 'x\ny' });
		expect(r.badLines).toEqual([5]);
	});

	// regression: the note at the end of a line became part of the value
	it('leaves out a note behind a value and the `export` in front of a name', () => {
		const r = parseEnv('A=value # note\nexport B=1\nC= # nothing\nCOLOR=#fff\nD=a#b');
		expect(r).toEqual({
			env: { A: 'value', B: '1', C: '', COLOR: '#fff', D: 'a#b' },
			badLines: []
		});
	});

	it('does not swallow the next lines after a lone quote', () => {
		expect(parseEnv('A="abc\nB="x"\nC=3').env).toEqual({ A: '"abc', B: 'x', C: '3' });
		expect(parseEnv('A="a" and "b"').env).toEqual({ A: '"a" and "b"' });
	});

	// regression: nothing told the admin that these make every program load a library
	it('names the variables the dynamic loader obeys', () => {
		for (const key of ['LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT', 'LD_BIND_NOW'])
			expect(isLoaderName(key)).toBe(true);
		for (const key of ['LD', 'LD_', 'OLD_PRELOAD', 'XLD_PRELOAD', 'LDFLAGS', 'ld_preload'])
			expect(isLoaderName(key)).toBe(false);
		expect(
			loaderNames(
				'A=1\n# LD_PRELOAD=/commented.so\nLD_PRELOAD=/srv/x.so\nKEY="-----\nLD_AUDIT=in a value\n-----"\nLD_LIBRARY_PATH = /lib'
			)
		).toEqual(['LD_PRELOAD', 'LD_LIBRARY_PATH']);
		expect(loaderNames('')).toEqual([]);
	});
});
