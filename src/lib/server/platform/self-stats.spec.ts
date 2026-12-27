import { describe, expect, it } from 'vitest';
import {
	apiTimes,
	cacheHitRate,
	noteCache,
	pageTimes,
	requestWindow
} from '#lib/server/platform/self-stats.js';

describe('panel self timings', () => {
	it('sorts answers into pages and REST API, leaves streams and its own API out', () => {
		expect(requestWindow('/server', 'text/html')).toBe(pageTimes);
		expect(requestWindow('/server/__data.json', 'application/json')).toBe(pageTimes);
		expect(requestWindow('/api/v1/server', 'application/json')).toBe(apiTimes);
		expect(requestWindow('/api/stats/stream', 'text/event-stream')).toBeNull();
		expect(requestWindow('/api/jobs', 'application/json')).toBeNull();
	});

	it('gives the share of cache answers served from memory', () => {
		const before = cacheHitRate();
		noteCache(true);
		noteCache(true);
		noteCache(true);
		noteCache(false);
		const after = cacheHitRate();
		expect(after.hits - before.hits).toBe(3);
		expect(after.misses - before.misses).toBe(1);
		expect(after.pct).not.toBeNull();
	});
});
