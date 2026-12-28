// What the signed-in account may do, for the components: a read-only one is shown no button that would
// be refused. This only tidies the page; the server refuses by itself (server/auth/access.ts).
import { page } from '$app/state';
import { tabsOf } from '#lib/page-rule.js';

/** Whether the account may change the server. */
export const mayChange = (): boolean => !page.data.openPages;

/** Settings hold the own account: whoever may open that page may use what is on it. */
export const showsActions = (): boolean => mayChange() || page.route.id === '/(app)/settings';

/** The tabs of the page that the account opens. */
export const tabsShown = <T extends string>(tabs: readonly T[]): readonly T[] =>
	page.data.openPages ? tabsOf(page.data.openPages[page.route.id ?? ''], tabs) : tabs;

/** Whether the menu offers a page. */
export const menuShows = (path: string): boolean =>
	!page.data.openPages || `/(app)${path === '/' ? '' : path}` in page.data.openPages;
