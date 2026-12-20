// The installed app opens its start page (or a shortcut) with `?launch=pwa`: only that first page
// draws the launch screen. The mark leaves the address at once, so a refresh or a later page never
// shows it again (the screen covering every reload looked like the app closing and opening).
const PARAM = 'launch';
const VALUE = 'pwa';

/** The address the manifest opens: `path` with the launch mark. */
export const launchUrl = (path: string): string =>
	`${path}${path.includes('?') ? '&' : '?'}${PARAM}=${VALUE}`;

export const isLaunch = (url: URL): boolean => url.searchParams.get(PARAM) === VALUE;

/** The same address without the launch mark. */
export function withoutLaunch(url: URL): URL {
	const u = new URL(url);
	u.searchParams.delete(PARAM);
	return u;
}
