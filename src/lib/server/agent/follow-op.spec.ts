// audit 2026-12-23: a log stream the agent had ended stayed open towards the browser, silent
import { describe, expect, it, vi } from 'vitest';

vi.mock('#lib/server/config.js', () => ({ config: { AGENT_SOCKET: '/nonexistent.sock' } }));
const { followOp } = await import('./stream.js');
type Open = Parameters<typeof followOp>[4];

const source = () => {
	let ok: (v: unknown) => void = () => undefined;
	let no: (e: Error) => void = () => undefined;
	const done = new Promise((resolve, reject) => {
		ok = resolve;
		no = reject;
	});
	done.catch(() => undefined);
	const close = vi.fn();
	return { open: (() => ({ done, close })) as unknown as Open, ok, no, close };
};
const settled = () => new Promise((r) => setTimeout(r, 0));

describe('a stream followed for a page', () => {
	it('says when the agent ended it, and why when it failed', async () => {
		const ends: unknown[] = [];
		const a = source();
		followOp(
			'journal.follow',
			{},
			() => undefined,
			(e) => ends.push(e),
			a.open
		);
		a.ok({ ended: true });
		const b = source();
		followOp(
			'journal.follow',
			{},
			() => undefined,
			(e) => ends.push(e),
			b.open
		);
		b.no(new Error('agent connection closed'));
		await settled();
		expect(ends).toEqual([
			{ reason: 'ended' },
			{ reason: 'failed', message: 'agent connection closed' }
		]);
	});

	it('says nothing after the page closed it', async () => {
		const ends: unknown[] = [];
		const a = source();
		const close = followOp(
			'journal.follow',
			{},
			() => undefined,
			(e) => ends.push(e),
			a.open
		);
		close();
		expect(a.close).toHaveBeenCalledTimes(1);
		a.no(new Error('agent connection closed'));
		await settled();
		expect(ends).toEqual([]);
	});
});
