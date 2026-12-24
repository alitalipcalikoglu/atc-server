// audit 2026-12-23: a log that could not be fetched was shown as "this run left no log"
import { describe, expect, it } from 'vitest';
import { fetchLog } from './fetch-log.js';

const answering = (res: Response | Error) =>
	(() => (res instanceof Error ? Promise.reject(res) : Promise.resolve(res))) as typeof fetch;

describe('a log fetched for its window', () => {
	it('is the text when it came, empty or not', async () => {
		expect(await fetchLog('/x', answering(Response.json({ log: 'a\nb' })))).toEqual({
			text: 'a\nb',
			error: null
		});
		expect(await fetchLog('/x', answering(Response.json({ log: '' })))).toEqual({
			text: '',
			error: null
		});
	});

	it.each([
		['the server refuses', new Response('no', { status: 503 }), 'HTTP 503'],
		['the network fails', new TypeError('Failed to fetch'), 'Failed to fetch'],
		['the answer holds no log', Response.json({}), 'yanıtta günlük yok']
	])('says why when %s', async (_case, res, why) => {
		const got = await fetchLog('/x', answering(res));
		expect(got.text).toBe('');
		expect(got.error).toContain(why);
		expect(got.error).toContain('Günlük sunucudan alınamadı');
	});
});
