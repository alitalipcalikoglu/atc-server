// regression: when the way back of a failed change failed too, the caller heard one of the
// two reasons and the server was left in a state nobody had been told about
import { describe, expect, it } from 'vitest';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { currentSignal, withSignal } from './cancel.ts';
import { notUndone, undoAll } from './undone.ts';

describe('the way back of a change that failed', () => {
	const first = new AgentError('conflict', 'the name is taken', { reason: 'taken' });

	it('gives the first failure as it is when every step worked', async () => {
		const ran: string[] = [];
		const step = (what: string) => ({ what, run: () => Promise.resolve(ran.push(what)) });
		expect(await undoAll(first, [step('a'), step('b')])).toBe(first);
		expect(ran).toEqual(['a', 'b']);
	});

	it('tries every step whatever the ones before did, and names those that failed', async () => {
		const ran: string[] = [];
		const e = (await undoAll(first, [
			{ what: 'the old network', run: () => Promise.reject(new Error('address pool in use')) },
			{ what: 'the file', run: () => Promise.resolve(ran.push('file')) },
			{ what: 'the unit', run: () => Promise.reject(new Error('read-only file system')) }
		])) as AgentError;
		expect(ran).toEqual(['file']);
		// the code and the detail of the first failure stay: the panel words it from those
		expect(e.code).toBe('conflict');
		expect(e.message).toBe(
			'the name is taken; and not put back: the old network (address pool in use), the unit (read-only file system)'
		);
		expect(e.detail).toEqual({
			reason: 'taken',
			notUndone: [
				{ what: 'the old network', error: 'address pool in use' },
				{ what: 'the unit', error: 'read-only file system' }
			]
		});
	});

	// regression: after a cancel the way back ran under the cancelled signal, and no command of it began
	it('goes back under a signal of its own when the change was cancelled', async () => {
		const gone = new AbortController();
		gone.abort();
		let seen: boolean | undefined;
		await withSignal(gone.signal, () =>
			undoAll(first, [
				{
					what: 'the rule',
					run: () => {
						seen = currentSignal()?.aborted;
						return Promise.resolve();
					}
				}
			])
		);
		expect(seen).toBe(false);
	});

	it('makes an error of any failure', () => {
		const e = notUndone(new Error('boom'), [{ what: 'x', err: 'y' }]);
		expect(e.code).toBe('exec_failed');
		expect(e.message).toBe('boom; and not put back: x (y)');
	});
});
