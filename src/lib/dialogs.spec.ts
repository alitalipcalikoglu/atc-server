import { describe, expect, it } from 'vitest';
import { dialogsOf } from './dialogs.js';

describe('dialogs of a page', () => {
	it('only the active one is open, and only it can close itself', () => {
		let active: { kind: 'edit' | 'delete' } | null = { kind: 'edit' };
		const dialogs = dialogsOf<'edit' | 'delete'>(
			() => active,
			() => (active = null)
		);
		expect([dialogs.edit.open, dialogs.delete.open]).toEqual([true, false]);
		dialogs.delete.open = false;
		expect(active).toEqual({ kind: 'edit' });
		dialogs.edit.open = true;
		expect(active).toEqual({ kind: 'edit' });
		dialogs.edit.open = false;
		expect(active).toBeNull();
	});
});
