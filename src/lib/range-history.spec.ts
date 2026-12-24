// audit 2026-12-23: a range that could not be read emptied the chart and said "no data"
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/loading.svelte.js', () => ({ track: <T>(p: Promise<T>) => p }));

import { RangeHistory } from './range-history.svelte.js';

const answer = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), { status });

describe('the measurements of a chart’s range', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('keeps what is shown when the next range cannot be read, and says so', async () => {
		const points = [{ at: '2026-12-24T10:00:00.000Z', cpu: 3 }];
		const fetched = vi
			.fn()
			.mockResolvedValueOnce(answer({ points }))
			.mockResolvedValueOnce(answer({ error: 'busy' }, 503))
			.mockRejectedValueOnce(new TypeError('fetch failed'))
			.mockResolvedValueOnce(answer({ points: [] }));
		vi.stubGlobal('fetch', fetched);
		const history = new RangeHistory<'24h' | '7d'>('24h');
		await history.load('/api/apps/a1/usage', '24h');
		expect(history.shown).toMatchObject({ range: '24h', points });
		expect(history.failed).toBe(false);

		await history.load('/api/apps/a1/usage', '7d');
		expect(history.failed).toBe(true);
		expect(history.shown).toMatchObject({ range: '24h', points });
		expect(history.loading).toBe(false);

		await history.again();
		expect(history.failed).toBe(true);
		expect(history.shown?.points).toEqual(points);

		// read, and empty: that is "nothing measured"
		await history.again();
		expect(history.failed).toBe(false);
		expect(history.shown).toMatchObject({ range: '7d', points: [] });
		expect(fetched.mock.calls.map((c) => String(c[0]))).toEqual([
			'/api/apps/a1/usage?range=24h',
			'/api/apps/a1/usage?range=7d',
			'/api/apps/a1/usage?range=7d',
			'/api/apps/a1/usage?range=7d'
		]);
	});
});
