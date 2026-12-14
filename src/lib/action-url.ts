/** `?tab=x&/name` / `?/name`: a form action URL that keeps the current query (the open tab). */
export const actionUrl = (search: string, name: string): string =>
	`${search ? `${search}&` : '?'}/${name}`;
