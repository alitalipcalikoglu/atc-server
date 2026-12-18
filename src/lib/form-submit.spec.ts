import { describe, expect, it, vi } from 'vitest';
import { FormSubmit, PageSubmit, readResult } from './form-submit.svelte.js';

type Handler = (a: unknown) => Promise<void>;
/** Sends the form and answers with `result`; returns the mocked `update`. */
async function answer(form: FormSubmit | PageSubmit, result: unknown) {
	const update = vi.fn(() => Promise.resolve());
	const handler = (await form.enhance({} as never)) as unknown as Handler;
	expect(form.busy).toBe(true);
	await handler({ result, update });
	expect(form.busy).toBe(false);
	return update;
}
const ok = { type: 'success', status: 200, data: { ok: true, id: 'x' } };
const refused = {
	type: 'success',
	status: 200,
	data: { ok: false, error: 'no', fieldErrors: { name: 'bad' } }
};
const down = { type: 'error', error: new TypeError('Failed to fetch') };

describe('form submit', () => {
	it('every failure carries a message', () => {
		expect(readResult(ok as never)).toEqual({ ok: true, data: ok.data });
		expect(readResult(refused as never)).toMatchObject({
			error: 'no',
			fieldErrors: { name: 'bad' }
		});
		for (const r of [down, { type: 'failure', status: 400 }, { type: 'success', status: 200 }]) {
			const a = readResult(r as never);
			expect(a.ok).toBe(false);
			expect(a.ok ? '' : a.error).not.toBe('');
		}
	});
	it('reports a success before the data is fetched again', async () => {
		const order: string[] = [];
		const form = new FormSubmit({ onok: (d) => order.push(String(d.id)) });
		const update = await answer(form, ok);
		expect(order).toEqual(['x']);
		expect(update).toHaveBeenCalledWith({ reset: false, navigate: false });
	});
	it('keeps the errors until the next attempt and does not refresh', async () => {
		const form = new FormSubmit();
		expect(await answer(form, refused)).not.toHaveBeenCalled();
		expect([form.error, form.fieldErrors]).toEqual(['no', { name: 'bad' }]);
		await answer(form, ok);
		expect([form.error, form.fieldErrors]).toEqual([null, {}]);
	});
	// regression: several forms showed nothing at all when the server could not be reached
	it('shows a message and keeps the page when the request fails', async () => {
		const form = new FormSubmit({ refresh: 'always' });
		expect(await answer(form, down)).not.toHaveBeenCalled();
		expect(form.error).toBeTruthy();
	});
	it('a page form keeps the page when the request fails', async () => {
		expect(await answer(new PageSubmit(), down)).not.toHaveBeenCalled();
	});
	it('a page form empties its fields only when asked to', async () => {
		expect(await answer(new PageSubmit(), ok)).toHaveBeenCalledWith({
			reset: false,
			navigate: false
		});
		expect(await answer(new PageSubmit({ reset: true }), ok)).toHaveBeenCalledWith({
			reset: true,
			navigate: false
		});
	});
});
