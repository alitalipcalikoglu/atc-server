import { page } from '$app/state';

/** `?tab=x&/name` / `?/name`: a form action URL that keeps the current query (the open tab). */
export const actionUrl = (search: string, name: string): string =>
	`${search ? `${search}&` : '?'}/${name}`;

/** The action `name` of the open page, on its open tab. */
export const act = (name: string): string => actionUrl(page.url.search, name);
