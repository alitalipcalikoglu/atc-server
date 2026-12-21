// Holds the page still under an overlay (the phone menu): `overflow: hidden` alone does not stop
// touch scrolling on iOS (Safari, home-screen apps), so the body is pinned where it was and put
// back at the same place afterwards. Only CSSOM writes: allowed by the CSP. `overflow` is left
// alone: the dialog library sets and restores it itself.
//
// In the installed app on iOS a page that cannot scroll gets the short window (the screen less the
// status bar, measured on the user's iPhone: 894 px instead of 956) and the rest of the screen stays
// black. A pinned body leaves the page nothing to scroll, so there the root keeps a height just
// taller than the screen while the menu is open; the touches still go to the menu and the dimming.
/** Longest wait for the page to become scrollable again after the overlay closes. */
const RESTORE_WAIT_MS = 2000;

export function lockPageScroll(doc: Document = document, win: Window = window): () => void {
	const y = win.scrollY;
	const body = doc.body.style;
	const html = doc.documentElement.style;
	const saved = {
		position: body.position,
		top: body.top,
		width: body.width,
		overscroll: html.overscrollBehavior,
		minHeight: html.minHeight
	};
	if (doc.documentElement.dataset.iosApp !== undefined)
		html.minHeight = 'calc(var(--app-h, 100lvh) + 1px)';
	body.position = 'fixed';
	body.top = `-${y}px`;
	body.width = '100%';
	html.overscrollBehavior = 'none';
	return () => {
		body.position = saved.position;
		body.top = saved.top;
		body.width = saved.width;
		html.overscrollBehavior = saved.overscroll;
		html.minHeight = saved.minHeight;
		// the dialog library lifts its own `overflow: hidden` a moment later (after the closing
		// animation); until then the page cannot scroll, so the place is put back once it can
		const back = (): boolean => {
			win.scrollTo(0, y);
			return win.scrollY === y;
		};
		if (back()) return;
		const watch = new MutationObserver(() => {
			if (back()) watch.disconnect();
		});
		watch.observe(doc.body, { attributes: true, attributeFilter: ['style'] });
		win.setTimeout(() => watch.disconnect(), RESTORE_WAIT_MS);
	};
}
