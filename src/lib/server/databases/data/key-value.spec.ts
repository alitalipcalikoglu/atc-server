import { expect, it } from 'vitest';
import { argument, bytesOf, mended } from './key-value.js';

it('writes a text as one argument, and reads the escaped form of the client', () => {
	expect(argument('a"b\\c\r\n\u0000ç')).toBe('"a\\"b\\\\c\\x0d\\x0a\\x00ç"');
	expect([...bytesOf('a\\xff\\n\\"\\\\\\t')]).toEqual([97, 255, 10, 34, 92, 9]);
	expect(bytesOf('\\xc3\\xa7').toString('utf8')).toBe('ç');
});

// regression: `--quoted-json` leaves a quote inside a text as it is, which is no JSON
it('mends a quote the client left open, and nothing else', () => {
	const said = (line: string): unknown => JSON.parse(mended(line));
	expect(said(String.raw`["a\\"b","c\\\\","d\\xff"]`)).toEqual(['a\\"b', 'c\\\\', 'd\\xff']);
	expect(said(String.raw`["a\\\"b"]`)).toEqual(['a\\"b']);
	expect(said('["plain",1,null]')).toEqual(['plain', 1, null]);
});
