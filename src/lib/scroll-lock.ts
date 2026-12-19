// Holds the page still under an overlay (the phone menu): `overflow: hidden` alone does not stop
// touch scrolling on iOS (Safari, home-screen apps), so the body is pinned where it was and put
// back at the same place afterwards. Only CSSOM writes: allowed by the CSP. `overflow` is left
// alone: the dialog library sets and restores it itself.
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
		overscroll: html.overscrollBehavior
	};
	body.position = 'fixed';
	body.top = `-${y}px`;
	body.width = '100%';
	html.overscrollBehavior = 'none';
	return () => {
		body.position = saved.position;
		body.top = saved.top;
		body.width = saved.width;
		html.overscrollBehavior = saved.overscroll;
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
