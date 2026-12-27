import { describe, expect, it } from 'vitest';
import { putRow } from '#lib/server/backup/restore-files.js';
import { Undo, type JournalStep } from '#lib/server/backup/undo.js';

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
		await undo.add('first', { op: 'remove', path: '/a' }, () => order.push('first'));
		await undo.add('second', { op: 'remove', path: '/b' }, () => {
			order.push(`second, done so far: ${JSON.stringify(j.saves.at(-1)?.map((s) => !!s.done))}`);
		});
		await undo.add('third', { op: 'remove', path: '/c' }, () => order.push('third'));
		expect(await undo.rollback(() => undefined)).toEqual([]);
		expect(order).toEqual(['third', 'second, done so far: [false,false,true]', 'first']);
		expect(j.saves.at(-1)?.map((s) => s.done)).toEqual([true, true, true]);
	});

	// regression: after a step failed the ones before it ran anyway, though they may need it (a folder
	// put back where a failed removal left the place taken)
	it('leaves a step that failed not done, and the steps before it wait', async () => {
		const j = journal();
		const undo = new Undo(j);
		const ran: string[] = [];
		await undo.add('first', { op: 'remove', path: '/a' }, () => void ran.push('first'));
		await undo.add('bad', { op: 'remove', path: '/b' }, () => {
			throw new Error('busy');
		});
		await undo.add('last', { op: 'remove', path: '/c' }, () => void ran.push('last'));
		expect(await undo.rollback(() => undefined)).toEqual(['bad: busy', 'first: waits for bad']);
		expect(ran).toEqual(['last']);
		expect(j.saves.at(-1)?.map((s) => s.done ?? false)).toEqual([false, false, true]);
	});

	// regression: when the step taken back could not be written down, the next ones ran anyway; after
	// a second cut the journal would take back a step already taken back
	it('waits with the rest when a step taken back cannot be written down', async () => {
		const ran: string[] = [];
		let writes = 0;
		const undo = new Undo({
			save: () => undefined,
			// the adds are written; the first write of the undo fails
			saved: () => (++writes === 4 ? Promise.reject(new Error('disk full')) : Promise.resolve())
		});
		for (const name of ['first', 'second', 'third'])
			await undo.add(name, { op: 'remove', path: `/${name}` }, () => void ran.push(name));
		const failed = await undo.rollback(() => undefined);
		expect(ran).toEqual(['third']);
		expect(failed).toEqual([
			'third: the journal could not be written (disk full)',
			'second: waits, the journal could not be written (disk full)',
			'first: waits, the journal could not be written (disk full)'
		]);
	});

	// regression: when the journal could not be written after the last step, nothing else waited and the
	// take-back came back without a failure
	it('counts a journal that cannot be written after the last step as a failure', async () => {
		let writes = 0;
		const undo = new Undo({
			save: () => undefined,
			saved: () => (++writes === 2 ? Promise.reject(new Error('disk full')) : Promise.resolve())
		});
		await undo.add('only', { op: 'remove', path: '/only' }, () => undefined);
		expect(await undo.rollback(() => undefined)).toEqual([
			'only: the journal could not be written (disk full)'
		]);
	});

	// regression: a step that writes records was written down as done only after them: a cut between the
	// two ran it again at the next start
	it('lets a step write itself down as done together with its change', async () => {
		const j = journal();
		const undo = new Undo(j, (_step, done) => {
			done();
			return Promise.resolve();
		});
		await undo.add('records', { op: 'remove', path: '/a' });
		const before = j.saves.length;
		await undo.rollback(() => undefined);
		expect(j.saves[before]?.map((s) => s.done)).toEqual([true]);
	});

	// regression: a change could start before the step that takes it back was on the disk
	it('resolves an added step only once it is on the disk', async () => {
		let onDisk: () => void = () => {};
		const undo = new Undo({
			save: () => undefined,
			saved: () => new Promise<void>((done) => (onDisk = done))
		});
		let added = false;
		const adding = undo.add('one', { op: 'remove', path: '/a' }).then(() => (added = true));
		await Promise.resolve();
		expect(added).toBe(false);
		onDisk();
		await adding;
		expect(added).toBe(true);
	});

	// the start takes a step back with the same code: a step without its own way runs it
	it('runs a step without its own way through the runner the start uses', async () => {
		const seen: JournalStep[] = [];
		const undo = new Undo(journal(), (step) => {
			seen.push(step);
			return Promise.resolve();
		});
		await undo.add('bring back /a', { op: 'rename', from: '/a.old', to: '/a' });
		expect(await undo.rollback(() => undefined)).toEqual([]);
		expect(seen).toEqual([{ label: 'bring back /a', op: 'rename', from: '/a.old', to: '/a' }]);
	});

	// regression: a record was changed before the step that takes it back was written down
	it('writes the step for a record down before the record changes', async () => {
		const order: string[] = [];
		const undo = new Undo({
			save: () => void order.push('journal'),
			saved: () => Promise.resolve(void order.push('disk'))
		});
		const write = {
			table: 'app' as const,
			insert: () => void order.push('insert'),
			update: () => void order.push('update'),
			remove: () => void order.push('remove')
		};
		await putRow(undo, 'record', write, { id: 'a' }, { id: 'a' });
		await putRow(undo, 'record', write, undefined, { id: 'b' });
		expect(order).toEqual(['journal', 'disk', 'update', 'journal', 'disk', 'insert']);
	});
});
