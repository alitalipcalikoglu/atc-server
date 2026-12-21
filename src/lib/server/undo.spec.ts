import { describe, expect, it } from 'vitest';
import { putRow } from './restore-files.js';
import { Undo, type JournalStep } from './undo.js';

const journal = () => {
	const saves: JournalStep[][] = [];
	return {
		saves,
		save: (steps: JournalStep[]) => void saves.push(steps),
		saved: () => Promise.resolve()
	};
};

describe('taking back', () => {
	// regression: the steps taken back were not written down one by one; a panel that ended during
	// the undo took the finished ones back again at its next start
	it('writes each step down as done before the next one runs', async () => {
		const j = journal();
		const undo = new Undo(j);
		const order: string[] = [];
		undo.add('first', { run: () => order.push('first'), step: { op: 'remove', path: '/a' } });
		undo.add('second', {
			run: () => {
				order.push(`second, done so far: ${JSON.stringify(j.saves.at(-1)?.map((s) => !!s.done))}`);
			},
			step: { op: 'remove', path: '/b' }
		});
		undo.add('third', { run: () => order.push('third'), step: { op: 'remove', path: '/c' } });
		expect(await undo.rollback(() => undefined)).toEqual([]);
		expect(order).toEqual(['third', 'second, done so far: [false,false,true]', 'first']);
		expect(j.saves.at(-1)?.map((s) => s.done)).toEqual([true, true, true]);
	});

	it('leaves a step that failed not done', async () => {
		const j = journal();
		const undo = new Undo(j);
		undo.add('ok', { run: () => undefined, step: { op: 'remove', path: '/a' } });
		undo.add('bad', {
			run: () => {
				throw new Error('busy');
			},
			step: { op: 'remove', path: '/b' }
		});
		expect(await undo.rollback(() => undefined)).toEqual(['bad: busy']);
		expect(j.saves.at(-1)?.map((s) => s.done ?? false)).toEqual([true, false]);
	});

	// review: when the step taken back could not be written down, the next ones ran anyway; after
	// a second cut the journal would take back a step already taken back
	it('waits with the rest when a step taken back cannot be written down', async () => {
		const ran: string[] = [];
		let writes = 0;
		const undo = new Undo({
			save: () => undefined,
			saved: () => (++writes === 1 ? Promise.reject(new Error('disk full')) : Promise.resolve())
		});
		for (const name of ['first', 'second', 'third'])
			undo.add(name, { run: () => void ran.push(name), step: { op: 'remove', path: `/${name}` } });
		const failed = await undo.rollback(() => undefined);
		expect(ran).toEqual(['third']);
		expect(failed).toEqual([
			'second: waits, the journal could not be written (disk full)',
			'first: waits, the journal could not be written (disk full)'
		]);
	});

	// regression: a record was changed before the step that takes it back was written down
	it('writes the step for a record down before the record changes', () => {
		const order: string[] = [];
		const undo = new Undo({
			save: () => void order.push('journal'),
			saved: () => Promise.resolve()
		});
		const write = {
			table: 'app' as const,
			insert: () => void order.push('insert'),
			update: () => void order.push('update'),
			remove: () => void order.push('remove')
		};
		putRow(undo, 'record', write, { id: 'a' }, { id: 'a' });
		putRow(undo, 'record', write, undefined, { id: 'b' });
		expect(order).toEqual(['journal', 'update', 'journal', 'insert']);
	});
});
