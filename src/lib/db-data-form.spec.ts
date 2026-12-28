import { expect, it } from 'vitest';
import type { DataField } from './db-data.js';
import { changedValues, dataSearch, editOf, takesEmptyText } from './db-data-form.js';

const field = (name: string, value: string | null, editable = true): DataField => ({
	name,
	type: 'text',
	value,
	nullable: true,
	editable
});

it('sends only what was changed, with what it was', () => {
	const fields = [field('a', '1'), field('b', null), field('c', ''), field('d', 'x', false)];
	const edits = fields.map(editOf);
	expect(changedValues(fields, edits, false)).toEqual({ values: {}, was: {} });
	edits[0] = { text: '2', nothing: false };
	edits[1] = { text: '', nothing: false };
	edits[2] = { text: '', nothing: true };
	edits[3] = { text: 'y', nothing: false };
	expect(changedValues(fields, edits, false)).toEqual({
		values: { a: '2', b: '', c: null },
		was: { a: '1', b: null, c: '' }
	});
});

it('keeps the line ends a value had', () => {
	const fields = [field('a', 'x\r\ny'), field('b', 'x\ny')];
	const edits = [
		{ text: 'x\nz', nothing: false },
		{ text: 'x\nz', nothing: false }
	];
	expect(changedValues(fields, edits, false).values).toEqual({ a: 'x\r\nz', b: 'x\nz' });
});

it('leaves the fields of a new row to the database when nobody wrote in them', () => {
	const fields = [field('a', null), field('b', null), field('c', null)];
	// regression: an empty text could not be given at all
	const edits = [{ text: 'x', nothing: false }, editOf(fields[1]), { text: '', nothing: false }];
	expect(changedValues(fields, edits, true).values).toEqual({ a: 'x', c: '' });
	const typed = (type: string) => takesEmptyText({ ...fields[0], type });
	expect(['varchar(20)', 'text', 'character varying', 'int', 'timestamp'].map(typed)).toEqual([
		true,
		true,
		true,
		false,
		false
	]);
});

it('writes the address of a part of the data', () => {
	expect(dataSearch({})).toBe('?tab=data');
	expect(
		dataSearch(
			{ object: 'public.a&b' },
			{
				page: 3,
				sort: { column: 'id', order: 'desc' },
				filter: { column: 'n', op: 'eq', value: '1' }
			}
		)
	).toBe('?tab=data&object=public.a%26b&sort=id&order=desc&op=eq&column=n&value=1&page=3');
});
