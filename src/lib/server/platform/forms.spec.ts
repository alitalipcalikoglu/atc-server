import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseForm } from './forms.js';

const schema = z.object({ name: z.string().trim().min(1, 'required').max(5, 'too long') }).strict();

function post(fields: Record<string, string>): Request {
	return new Request('http://localhost/', { method: 'POST', body: new URLSearchParams(fields) });
}

describe('parseForm', () => {
	it('returns parsed data', async () => {
		const r = await parseForm(post({ name: '  abc ' }), schema);
		expect(r.data).toEqual({ name: 'abc' });
		expect(r.fieldErrors).toBeUndefined();
	});

	it('returns field errors and the submitted values', async () => {
		const r = await parseForm(post({ name: 'abcdefgh' }), schema);
		expect(r.data).toBeUndefined();
		expect(r.fieldErrors).toEqual({ name: 'too long' });
		expect(r.values).toEqual({ name: 'abcdefgh' });
	});

	it('reports a missing field', async () => {
		const r = await parseForm(post({}), schema);
		expect(r.fieldErrors).toHaveProperty('name');
	});

	it('rejects unknown fields', async () => {
		const r = await parseForm(post({ name: 'a', extra: 'x' }), schema);
		expect(r.data).toBeUndefined();
		expect(r.fieldErrors).toBeDefined();
	});
});
