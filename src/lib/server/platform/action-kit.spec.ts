// audit 2026-12-23: an action whose first read timed out told the user that the container, the
// account or the firewall was not there
import { describe, expect, it } from 'vitest';
import { invalid, preRead, readingFirst } from './action-kit.js';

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
});
