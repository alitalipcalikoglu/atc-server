import { page } from '$app/state';

/** `?tab=x&/name` / `?/name`: a form action URL that keeps the current query (the open tab). */
export const actionUrl = (search: string, name: string): string =>
	`${search ? `${search}&` : '?'}/${name}`;

/**
 * The action `name` of the open page, on its open tab. A name that is already a URL
 * (`/backups?/plan`, see `routeAction`) is kept: a dialog can post to the page that owns the action.
 */
export const act = (name: string): string =>
	name.startsWith('/') ? name : actionUrl(page.url.search, name);

/** The action `name` of another page, for a part that page shares with a dialog elsewhere. */
export const routeAction = (path: string, name: string): string => `${path}?/${name}`;
