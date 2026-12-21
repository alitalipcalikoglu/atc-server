import { describe, expect, it } from 'vitest';
import { lockPageScroll } from './scroll-lock.js';

function page(iosApp: boolean) {
	const body = { style: {} as Record<string, string> };
	const root = { style: {} as Record<string, string>, dataset: iosApp ? { iosApp: '' } : {} };
	const doc = { body, documentElement: root } as unknown as Document;
	const win = { scrollY: 300, scrollTo: () => undefined } as unknown as Window;
	return { doc, win, body: body.style, root: root.style };
}

describe('lockPageScroll', () => {
	it('pins the body where the page was and lets it go again', () => {
		const p = page(false);
		const release = lockPageScroll(p.doc, p.win);
		expect(p.body).toMatchObject({ position: 'fixed', top: '-300px', width: '100%' });
		expect(p.root.minHeight).toBeUndefined();
		release();
		expect(p.body.position).toBeUndefined();
	});

	// regression (user report, iPhone app): with the body pinned the page had nothing to scroll,
	// iOS gave the window the short height and the bottom of the screen went black
	it('keeps the page taller than the screen in the installed iPhone app', () => {
		const p = page(true);
		const release = lockPageScroll(p.doc, p.win);
		expect(p.root.minHeight).toBe('calc(var(--app-h, 100lvh) + 1px)');
		release();
		expect(p.root.minHeight).toBeUndefined();
	});
});
