import { describe, expect, it, vi } from 'vitest';
import { FormSubmit, PageSubmit, readResult } from './form-submit.svelte.js';
import { loading } from './loading.svelte.js';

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
	// regression: a panel that is being updated said so, and the form showed "could not be sent"
	it('shows what a busy panel says', () => {
		const error = { message: 'being updated' };
		expect(readResult({ type: 'error', status: 503, error } as never)).toMatchObject({
			error: 'being updated'
		});
		// what crashed says nothing for the reader
		expect(readResult({ type: 'error', status: 500, error } as never)).not.toMatchObject({
			error: 'being updated'
		});
	});
	// review (whole-project analysis): every answer without a message read "the values are invalid"
	it('blames the values only when the action marked a field', () => {
		const bare = readResult({ type: 'failure', status: 500, data: {} } as never);
		const field = readResult({
			type: 'failure',
			status: 400,
			data: { fieldErrors: { name: 'bad' } }
		} as never);
		expect(bare.ok ? '' : bare.error).not.toBe(field.ok ? '' : field.error);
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
	// regression: deleting an app closed its dialog at once and nothing showed until the list
	// changed seconds later; the loader runs and the dialog waits until the page shows the result
	it('is a tracked request until the page data is fetched again', async () => {
		const seen: string[] = [];
		const form = new FormSubmit({
			onok: () => seen.push(`ok pending=${loading.pending}`),
			onsettled: () => seen.push(`settled pending=${loading.pending}`)
		});
		const handler = (await form.enhance({} as never)) as unknown as Handler;
		expect(loading.pending).toBe(1);
		let refreshed = false;
		await handler({
			result: ok,
			update: () => {
				seen.push(`update busy=${form.busy} pending=${loading.pending}`);
				refreshed = true;
				return Promise.resolve();
			}
		});
		expect(refreshed).toBe(true);
		expect(seen).toEqual(['ok pending=1', 'update busy=true pending=1', 'settled pending=1']);
		expect([form.busy, loading.pending]).toEqual([false, 0]);
	});
	it('a page form and a failed request end the tracking too', async () => {
		await answer(new PageSubmit(), ok);
		await answer(new FormSubmit(), down);
		await answer(new PageSubmit(), down);
		expect(loading.pending).toBe(0);
	});
});
