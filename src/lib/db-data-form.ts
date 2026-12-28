// The data tab: its addresses, and what of a row's window is sent.
import type { DataField, RowsQuery, Values } from '#lib/db-data.js';
import { withLineEnds } from '#lib/line-ends.js';

export type FieldEdit = { text: string; nothing: boolean };

export const editOf = (field: DataField): FieldEdit => ({
	text: field.value ?? '',
	nothing: field.value === null
});

/** Whether an empty text is a value of its own in the field: not in a number or a date. */
export const takesEmptyText = (field: DataField): boolean =>
	/char|text|enum|\bset\b/i.test(field.type);

/**
 * The fields that differ from what was read, and what those were. Of a new row a field nobody
 * wrote in is left out, so the database fills it; an empty text that was asked for is sent.
 */
export function changedValues(
	fields: readonly DataField[],
	edits: readonly FieldEdit[],
	fresh: boolean
): { values: Values; was: Values } {
	const values: Values = {};
	const was: Values = {};
	fields.forEach((field, i) => {
		const edit = edits[i];
		if (!field.editable || !edit) return;
		const now = edit.nothing ? null : withLineEnds(edit.text, field.value);
		if (now === field.value || (fresh && now === null)) return;
		values[field.name] = now;
		was[field.name] = field.value;
	});
	return { values, was };
}

/** The query of the data tab: one part (`view`) of one table, with its filter, order and page. */
export function dataSearch(
	at: { view?: string; object?: string | null },
	q: Partial<RowsQuery> = {}
): string {
	const params = new URLSearchParams({ tab: 'data' });
	const set = (name: string, value: string | undefined | null) => value && params.set(name, value);
	set('view', at.view === 'records' ? null : at.view);
	set('object', at.object);
	set('sort', q.sort?.column);
	set('order', q.sort?.order);
	set('op', q.filter?.op);
	set('column', q.filter?.column);
	set('value', q.filter?.value);
	set('match', q.match);
	set('cursor', q.cursor);
	if (q.page && q.page > 1) set('page', String(q.page));
	return `?${params.toString()}`;
}
