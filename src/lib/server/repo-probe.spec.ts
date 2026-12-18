import { describe, expect, it } from 'vitest';
import { parseProbe } from './repo-probe.js';

const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('parseProbe', () => {
	it('takes the file list and only the files it asked for', () => {
		const out = [
			'F package.json',
			'F src/index.js',
			`C package.json ${b64('{"name":"x"}')}`,
			`C .nvmrc ${b64('22\n')}`,
			// a name it did not ask for, and noise, are left out
			`C secrets.txt ${b64('nope')}`,
			'warning: something'
		].join('\n');
		expect(parseProbe(out)).toEqual({
			list: ['package.json', 'src/index.js'],
			files: { 'package.json': '{"name":"x"}', '.nvmrc': '22\n' }
		});
	});
});
