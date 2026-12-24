import { expect, it } from 'vitest';
import { keepNewest } from './cache.js';

// audit 2026-12-23: entries past their time were not served and stayed until 200 newer ones came
it('drops what is past its time, then what was set longest ago', () => {
	const map = new Map([
		['old', { at: 0 }],
		['a', { at: 900 }],
		['b', { at: 950 }],
		['c', { at: 990 }]
	]);
	keepNewest(map, 2, 500, 1000);
	expect([...map.keys()]).toEqual(['b', 'c']);
	const plain = new Map([
		[1, {}],
		[2, {}],
		[3, {}]
	]);
	keepNewest(plain, 2);
	expect([...plain.keys()]).toEqual([2, 3]);
});
