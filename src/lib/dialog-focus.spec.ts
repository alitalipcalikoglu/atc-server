// Runs without a browser: the few things the function asks of a window are given by hand.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusFirstField } from './dialog-focus.js';

const event = () => ({ preventDefault: vi.fn() });
const element = (inside: unknown[] = [], field: unknown = null) => ({
	focus: vi.fn(),
	contains: (n: unknown) => inside.includes(n),
	querySelector: () => field
});
afterEach(() => vi.unstubAllGlobals());

describe('focusFirstField', () => {
	const open = (o: { field?: boolean; touch?: boolean; own?: boolean }) => {
		const field = o.field ? { focus: vi.fn() } : null;
		const active = {};
		const content = element(o.own ? [active] : [], field);
		vi.stubGlobal('document', { activeElement: active });
		const e = event();
		focusFirstField(e, content as unknown as HTMLElement, o.touch ?? false);
		expect(e.preventDefault).toHaveBeenCalledOnce();
		return { field: field?.focus.mock.calls.length ?? 0, window: content.focus.mock.calls.length };
	};
	it('goes to the first field', () =>
		expect(open({ field: true })).toEqual({ field: 1, window: 0 }));
	it('goes to the window when there is none', () =>
		expect(open({})).toEqual({ field: 0, window: 1 }));
	it('opens no keyboard by touch', () =>
		expect(open({ field: true, touch: true })).toEqual({ field: 0, window: 1 }));
	it('leaves a field that asked for it', () =>
		expect(open({ field: true, own: true })).toEqual({ field: 0, window: 0 }));
});
