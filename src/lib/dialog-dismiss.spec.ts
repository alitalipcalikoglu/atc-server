import { describe, expect, it } from 'vitest';
import { DOUBLE_CLICK_MS, outsideDoubleClick } from './dialog-dismiss.js';

function clicker() {
	let t = 1000;
	const handler = outsideDoubleClick(() => t);
	return (advance: number) => {
		t += advance;
		let prevented = false;
		handler({ preventDefault: () => (prevented = true) });
		return prevented;
	};
}

describe('outsideDoubleClick', () => {
	it('keeps the dialog open on a single outside click', () => {
		const click = clicker();
		expect(click(0)).toBe(true);
	});

	it('lets a second click within the window close it, then starts over', () => {
		const click = clicker();
		expect(click(0)).toBe(true);
		expect(click(DOUBLE_CLICK_MS)).toBe(false);
		// the pair is consumed: the next click is a first click again
		expect(click(10)).toBe(true);
	});

	it('treats slow clicks as separate single clicks', () => {
		const click = clicker();
		expect(click(0)).toBe(true);
		expect(click(DOUBLE_CLICK_MS + 1)).toBe(true);
	});
});
