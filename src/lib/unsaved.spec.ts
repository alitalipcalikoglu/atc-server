// audit 2026-12-23: text that was not saved was lost without a question when the page was left
import { describe, expect, it } from 'vitest';
import { guardUnsaved, hasUnsaved, leaveQuestion } from './unsaved.js';

describe('text that was not saved', () => {
	it('is known for as long as its editor is on the page', () => {
		let text = 'PORT=3000';
		const saved = 'PORT=3000';
		const remove = guardUnsaved(() => text !== saved);
		expect(hasUnsaved()).toBe(false);
		text = 'PORT=4000';
		expect(hasUnsaved()).toBe(true);
		const other = guardUnsaved(() => false);
		expect(hasUnsaved()).toBe(true);
		remove();
		expect(hasUnsaved()).toBe(false);
		other();
	});

	it('asks before the page is left, and only then', () => {
		const nav = { unsaved: true, allowed: false, willUnload: false, hasTarget: true };
		expect(leaveQuestion(nav)).toBe('ask');
		expect(leaveQuestion({ ...nav, unsaved: false })).toBe('go');
		// the answer was "leave": the navigation that follows is not asked about again
		expect(leaveQuestion({ ...nav, allowed: true })).toBe('go');
		expect(leaveQuestion({ ...nav, willUnload: true })).toBe('browser');
		expect(leaveQuestion({ ...nav, hasTarget: false })).toBe('browser');
	});
});
