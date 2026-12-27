import { describe, expect, it, vi } from 'vitest';
import { visitsView } from './visits.js';

const row = {
	at: 1_798_408_336_000,
	ip: '203.0.113.7',
	method: 'GET',
	host: 'a.test',
	uri: '/',
	status: 200,
	size: 2,
	ms: 1,
	agent: '',
	referer: '',
	findings: [],
	blocked: false
};
const asked = (answer: () => Promise<unknown>) => {
	const call = vi.fn(answer);
	return { call, a: { call: call as never } };
};

describe('the access log of a site', () => {
	it('asks for what the URL says and drops what is malformed', async () => {
		const { call, a } = asked(() => Promise.resolve({ rows: [row], cut: false }));
		const v = await visitsView('shop', new URLSearchParams('status=5&q= /x '), a);
		expect(call).toHaveBeenCalledWith('caddy.access.read', {
			site: 'shop',
			status: '5',
			q: '/x',
			limit: 500
		});
		expect(v.rows).toEqual([{ ...row, id: 0, at: '2026-12-27T21:52:16.000Z' }]);
		expect(v).toMatchObject({ cut: false, full: false });
		await visitsView('shop', new URLSearchParams('status=9&q='), a);
		expect(call).toHaveBeenLastCalledWith('caddy.access.read', { site: 'shop', limit: 500 });
	});

	it('asks for what the firewall found', async () => {
		const { call, a } = asked(() => Promise.resolve({ rows: [], cut: false }));
		const v = await visitsView('shop', new URLSearchParams('status=found'), a);
		expect(call).toHaveBeenCalledWith('caddy.access.read', {
			site: 'shop',
			found: true,
			limit: 500
		});
		expect(v.filter.status).toBe('found');
	});

	it('says that the log could not be read', async () => {
		const { a } = asked(() => Promise.reject(new Error('down')));
		expect(await visitsView('shop', new URLSearchParams(), a)).toMatchObject({ rows: null });
	});
});
