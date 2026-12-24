// audit 2026-12-23: the live stream had pages load their data again without a lower bound
import { describe, expect, it } from 'vitest';
import { createReloadGate, MAX_GAP_MS, MIN_GAP_MS } from './reload-gate.js';

describe('how often the live stream reloads a scope', () => {
	it('lets the first reload through and keeps a gap after it', () => {
		const gate = createReloadGate();
		expect(gate.wait('apps', 1000)).toBe(0);
		gate.done('apps', 1000);
		expect(gate.wait('apps', 1500)).toBe(MIN_GAP_MS - 500);
		expect(gate.wait('apps', 1000 + MIN_GAP_MS)).toBe(0);
		// another scope has its own gap
		expect(gate.wait('sites', 1500)).toBe(0);
	});

	it('doubles the gap while reloads come as soon as it allows, up to the limit', () => {
		const gate = createReloadGate();
		let now = 0;
		const gaps: number[] = [];
		for (let i = 0; i < 7; i++) {
			now += gate.wait('app', now);
			gate.done('app', now);
			gaps.push(gate.gap('app'));
		}
		expect(gaps).toEqual([3000, 6000, 12_000, 24_000, MAX_GAP_MS, MAX_GAP_MS, MAX_GAP_MS]);
	});

	it('goes back to the short gap after a quiet time', () => {
		const gate = createReloadGate();
		gate.done('app', 0);
		gate.done('app', 3000);
		expect(gate.gap('app')).toBe(6000);
		// later than the gap, sooner than twice it: neither a storm nor quiet
		gate.done('app', 3000 + 8000);
		expect(gate.gap('app')).toBe(6000);
		gate.done('app', 11_000 + 12_000);
		expect(gate.gap('app')).toBe(MIN_GAP_MS);
	});
});
