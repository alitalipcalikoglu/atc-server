import { describe, expect, it } from 'vitest';
import { envProblems } from './app-actions.js';

describe('envProblems', () => {
	it('accepts plain KEY=value lines, comments and blanks', () => {
		expect(envProblems('A=1\n# note\n\nB="two words"\n')).toEqual({ reserved: [], badLines: [] });
	});

	it('names every reserved key once', () => {
		const r = envProblems('PORT=80\nNODE_ENV=dev\nPORT=81\nOK=1');
		expect(r.reserved).toEqual(['PORT', 'NODE_ENV']);
	});

	it('reports the line numbers of lines that are no KEY=value', () => {
		expect(envProblems('A=1\njust text\n=x\n1BAD=2\nB=2').badLines).toEqual([2, 3, 4]);
	});
});
