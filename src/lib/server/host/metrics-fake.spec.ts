import { describe, expect, it } from 'vitest';
import { appendLive, statsToPoint } from '#lib/shared/stats.js';
import { fakeDisks, fakeHistory, fakeNow, fakeStats } from './metrics-fake.js';

describe('fake stats', () => {
	it('is deterministic for the same sample number', () => {
		expect(fakeStats(7)).toEqual(fakeStats(7));
	});

	it('changes between consecutive samples so live tiles visibly move', () => {
		expect(fakeStats(1).cpu.usagePct).not.toBe(fakeStats(2).cpu.usagePct);
		expect(fakeStats(1).uptimeSec).not.toBe(fakeStats(2).uptimeSec);
	});

	it('keeps values inside sane bounds', () => {
		for (let n = 0; n < 200; n++) {
			const s = fakeStats(n);
			expect(s.cpu.usagePct).toBeGreaterThanOrEqual(0);
			expect(s.cpu.usagePct).toBeLessThanOrEqual(100);
			expect(s.memory.usedBytes).toBeLessThan(s.memory.totalBytes);
		}
	});

	it('builds a history of ascending points ending before now', () => {
		const now = Date.parse('2026-12-14T12:00:00Z');
		const h = fakeHistory('24h', now, 30);
		expect(h).toHaveLength(30);
		const times = h.map((p) => Date.parse(p.at));
		expect([...times].sort((a, b) => a - b)).toEqual(times);
		expect(times.at(-1)).toBeLessThan(now);
		expect(h.at(-1)?.at).not.toBe(h[0]?.at);
	});

	it('lists a root disk that fits its totals', () => {
		const root = fakeDisks.find((d) => d.mount === '/');
		expect(root).toBeDefined();
		expect(root!.usedBytes + root!.availableBytes).toBe(root!.totalBytes);
		expect(fakeNow().at).toMatch(/Z$/);
	});
});

describe('appendLive', () => {
	const base = statsToPoint(fakeStats(0, new Date('2026-12-14T12:00:00Z')));
	it('appends newer samples, ignores older ones and trims the window', () => {
		const later = statsToPoint(fakeStats(1, new Date('2026-12-14T12:00:05Z')));
		expect(appendLive([base], later, 3_600_000)).toHaveLength(2);
		expect(appendLive([later], base, 3_600_000)).toEqual([later]);
		const far = statsToPoint(fakeStats(2, new Date('2026-12-14T14:00:00Z')));
		expect(appendLive([base, later], far, 3_600_000)).toEqual([far]);
	});
});
