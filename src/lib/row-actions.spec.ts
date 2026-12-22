import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn<(url: string, fields: unknown) => Promise<unknown>>();
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('#lib/post-action.js', () => ({
	postAction: (url: string, fields: unknown) => post(url, fields)
}));
vi.mock('#lib/toast.js', () => ({ toast }));
vi.mock('$app/state', () => ({ page: { url: new URL('http://x/sites?tab=certificates') } }));
const { RowActions } = await import('./row-actions.svelte.js');

describe('row actions', () => {
	beforeEach(() => vi.clearAllMocks());

	it('posts to the open tab and says what was done', async () => {
		post.mockResolvedValue({ ok: true, data: { count: 2 } });
		await new RowActions().run('clean', { id: 'a' }, (d) => `${String(d.count)} gone`);
		expect(post).toHaveBeenCalledWith('?tab=certificates&/clean', { id: 'a' });
		expect(toast.success).toHaveBeenCalledWith('2 gone');
	});
	it('stays silent when the page showed the result itself', async () => {
		post.mockResolvedValue({ ok: true, data: {} });
		await new RowActions().run('x', {}, () => undefined);
		expect(toast.success).not.toHaveBeenCalled();
	});
	it('reports an error once: as a toast, or where the page wants it', async () => {
		post.mockResolvedValue({ ok: false, error: 'no', fieldErrors: {} });
		const done = vi.fn();
		const actions = new RowActions();
		await actions.run('x', {}, done);
		expect(toast.error).toHaveBeenCalledExactlyOnceWith('no');
		const failed = vi.fn();
		await actions.run('x', {}, done, { failed });
		expect(failed).toHaveBeenCalledWith('no');
		expect(toast.error).toHaveBeenCalledTimes(1);
		expect(done).not.toHaveBeenCalled();
	});
	it('rows are busy on their own, and free again after a failure', async () => {
		const answers: ((v: unknown) => void)[] = [];
		post.mockImplementation(() => new Promise((r) => answers.push(r)));
		const actions = new RowActions();
		const a = actions.run('x', {}, () => undefined, { key: 'a' });
		const b = actions.run('x', {}, () => undefined, { key: 'b' });
		answers[0]({ ok: false, error: 'no', fieldErrors: {} });
		await a;
		expect([actions.busy('a'), actions.busy('b'), actions.busy()]).toEqual([false, true, true]);
		answers[1]({ ok: true, data: {} });
		await b;
		expect(actions.busy()).toBe(false);
	});
});
