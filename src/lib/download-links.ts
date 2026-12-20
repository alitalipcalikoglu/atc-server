// Links to files the panel serves (`/api/…`: an export, a download). SvelteKit takes a click on one
// for the start of a navigation that then never ends, because the browser stays on the page: the
// loading bar would run for good. `download` tells it, and the browser, that it is a file.

const FILE = /^\/(?:[a-z]{2}\/)?api\//;

/** Whether a link leads to a file of this panel that stays in this tab. */
export const isFileLink = (
	a: Pick<HTMLAnchorElement, 'href' | 'target'>,
	origin: string
): boolean => {
	if (a.target && a.target !== '_self') return false;
	const url = new URL(a.href, origin);
	return url.origin === origin && FILE.test(url.pathname);
};

/** For the click phase before SvelteKit's own listener. The server still names the file. */
export function markFileLink(event: MouseEvent): void {
	const a = event.target instanceof Element ? event.target.closest('a') : null;
	if (a?.href && !a.hasAttribute('download') && isFileLink(a, location.origin))
		a.setAttribute('download', '');
}
