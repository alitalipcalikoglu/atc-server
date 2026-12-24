// Text that was typed and not saved. An editor says here whether it holds any; leaving the page
// (another page or tab of it, the back gesture, a reload, closing the browser tab) asks first.
// The file editor asked only when its own window was closed: a back gesture on a phone took a
// long edit with it without a word (audit 2026-12-23).

const guards = new Set<() => boolean>();

/** Registers an editor; returns the function that takes it out again (its unmount). */
export function guardUnsaved(dirty: () => boolean): () => void {
	guards.add(dirty);
	return () => void guards.delete(dirty);
}

/** Whether any editor on the page holds text that was not saved. */
export const hasUnsaved = (): boolean => [...guards].some((dirty) => dirty());

/** What leaving does: nothing to ask, the browser's own question, or the panel's. */
export function leaveQuestion(nav: {
	unsaved: boolean;
	allowed: boolean;
	willUnload: boolean;
	hasTarget: boolean;
}): 'go' | 'browser' | 'ask' {
	if (nav.allowed || !nav.unsaved) return 'go';
	// a reload or a closed tab can only be asked about by the browser, in its own words
	if (nav.willUnload || !nav.hasTarget) return 'browser';
	return 'ask';
}
