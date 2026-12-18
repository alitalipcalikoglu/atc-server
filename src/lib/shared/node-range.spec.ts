import { describe, expect, it } from 'vitest';
import { pickNodeRelease, satisfies, type NodeRelease } from './node-range.js';

const NOW = Date.parse('2026-12-18T00:00:00Z');
// newest first, as nodejs.org/dist/index.json lists them
const DIST: NodeRelease[] = [
	{ version: 'v27.0.0-alpha.0.4.0', lts: false, date: '2026-12-10' },
	{ version: 'v26.3.0', lts: false, date: '2026-12-01' },
	{ version: 'v24.12.0', lts: 'Krypton', date: '2026-12-05' },
	{ version: 'v24.11.0', lts: 'Krypton', date: '2026-11-01' },
	{ version: 'v22.21.0', lts: 'Jod', date: '2026-11-20' },
	{ version: 'v22.17.1', lts: 'Jod', date: '2026-07-01' },
	{ version: 'v22.4.0', lts: false, date: '2024-07-01' },
	{ version: 'v20.19.5', lts: 'Iron', date: '2026-03-20' },
	{ version: 'v18.20.8', lts: 'Hydrogen', date: '2025-03-27' }
];

describe('pickNodeRelease', () => {
	it('picks the nearest LTS line for an open range, never a pre-release', () => {
		expect(pickNodeRelease(DIST, '>=22.17', NOW)).toEqual({ version: 'v22.21.0', lts: 'v22.21.0' });
	});

	it('skips LTS lines past their end of life', () => {
		// 18 and 20 shipped nothing for months: 22 is the nearest one still supported
		expect(pickNodeRelease(DIST, '>=18', NOW)).toEqual({ version: 'v22.21.0', lts: 'v22.21.0' });
	});

	it('still names an old LTS when the range allows nothing newer', () => {
		expect(pickNodeRelease(DIST, '^20', NOW)).toEqual({ version: 'v20.19.5', lts: 'v20.19.5' });
	});

	it('falls back to the newest stable release with no LTS in range, flagged as not LTS', () => {
		expect(pickNodeRelease(DIST, '>=25', NOW)).toEqual({ version: 'v26.3.0', lts: null });
		expect(pickNodeRelease(DIST, '>=27', NOW)).toEqual({ version: null, lts: null });
	});

	it('only ever returns a plain vX.Y.Z the install form accepts', () => {
		for (const range of ['*', '>=22', '>=26', '22 || 24'])
			expect(pickNodeRelease(DIST, range, NOW).version ?? 'v0.0.0').toMatch(/^v\d+\.\d+\.\d+$/);
		expect(satisfies('v22.21.0', '>=22.17')).toBe(true);
	});
});
