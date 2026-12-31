// regression: an action whose first read timed out told the user that the container, the
// account or the firewall was not there
import { describe, expect, it, vi } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';

const written = vi.hoisted(() => [] as unknown[][]);
vi.mock('./audit.js', async (actual) => ({
	...(await actual<typeof import('./audit.js')>()),
	audit: (...a: unknown[]) => written.push(a)
}));
import { guarded, invalid, lacking, preRead, readingFirst, SaidError } from './action-kit.js';

describe('what an action reads before it acts', () => {
	const act = (list: Promise<string[]>) =>
		readingFirst('remove', async (name: string) => {
			const names = await preRead('names', list);
			return names.includes(name)
				? { kind: 'remove', ok: true as const }
				: invalid('remove', 'not found');
		});

	it('answers from the list when it came', async () => {
		expect(await act(Promise.resolve(['a']))('a')).toEqual({ kind: 'remove', ok: true });
		expect(await act(Promise.resolve(['a']))('b')).toMatchObject({ ok: false, error: 'not found' });
	});

	it('says that the state could not be read, with the reason, and never "not found"', async () => {
		const out = await act(Promise.reject(new Error('socket hang up')))('a');
		expect(out).toMatchObject({ kind: 'remove', ok: false });
		expect(out.ok === false && out.error).toMatch(
			/okunamadı.*hiçbir şey değiştirilmedi.*socket hang up/
		);
	});

	it('lets every other failure through as it is', async () => {
		const broken = readingFirst('x', () => Promise.reject(new Error('a bug')));
		await expect(broken(null)).rejects.toThrow('a bug');
	});

	// regression: a backup asked for while the agent was starting again read "install restic first"
	it('says of a program that it is missing only when that is the answer', async () => {
		const missing = invalid('run', 'install it first');
		expect(await lacking('restic', Promise.resolve(true), missing)).toBeNull();
		expect(await lacking('restic', Promise.resolve(false), missing)).toEqual(missing);
		const out = await lacking('restic', Promise.reject(new Error('ECONNREFUSED')), missing);
		expect(out).toMatchObject({ kind: 'run', ok: false });
		expect(out?.error).toMatch(/okunamadı.*ECONNREFUSED/);
	});
});

// regression: the audit log kept the sentence of the page, in the language of whoever had saved
it('writes down what happened and answers with what is said of it', async () => {
	const down = new AgentError('internal', 'no socket', { unreachable: true });
	const event = {
		locals: { user: { username: 'ayse' } },
		getClientAddress: () => '203.0.113.9'
	} as unknown as Parameters<typeof guarded>[0];
	const out = await guarded(event, 'sites', 'rules', 's1', () =>
		Promise.reject(new SaidError('Caddy kabul etmedi', { cause: down }))
	);
	expect(out).toMatchObject({ ok: false, error: 'Caddy kabul etmedi', reason: 'unreachable' });
	expect(written.at(-1)).toEqual([
		'ayse',
		'sites.rules.failed',
		's1',
		{ error: 'no socket' },
		'203.0.113.9'
	]);
});
