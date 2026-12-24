// What the end of a paged list does with a page that did not come. It asked again at once, as
// long as it stayed in view, and each try opened another error toast: a server that was down for
// a minute filled the screen with them (audit 2026-12-23).

/** What a loader answers: `false` (or an error) when the page did not come. */
export type PageLoad = () => Promise<void | boolean>;

/** Loads one page; true when it came. An error is "did not come", never an unhandled rejection. */
export async function pageCame(load: PageLoad): Promise<boolean> {
	try {
		return (await load()) !== false;
	} catch {
		return false;
	}
}

/**
 * Whether the next page is asked for by itself when the end of the list comes into view. After a
 * page that did not come only the button asks again: somebody decides to.
 */
export const asksByItself = (s: { more: boolean; busy: boolean; failed: boolean }): boolean =>
	s.more && !s.busy && !s.failed;
