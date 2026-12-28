// The language a page opens in is the one its address names (`/en/…`). An address typed by hand
// names none: the panel opened in Turkish for everybody then, also for whoever had been using it in
// English a day before.
import type { locales } from '#lib/paraglide/runtime.js';

type Locale = (typeof locales)[number];

/** The panel's languages in the order a browser asks for them; English for one that knows neither. */
export function browserLanguage(accept: string | null): Locale | null {
	const wanted = (accept ?? '')
		.split(',')
		.map((part) => {
			const [tag, ...params] = part.trim().split(';');
			const q = params.map((p) => /^\s*q=([\d.]+)$/.exec(p)?.[1]).find(Boolean);
			return { tag: tag.toLowerCase().split('-')[0], q: q === undefined ? 1 : Number(q) };
		})
		.filter((l) => /^[a-z]{2,3}$/.test(l.tag) && l.q > 0)
		.sort((a, b) => b.q - a.q)
		.map((l) => l.tag);
	if (!wanted.length) return null;
	return wanted.find((tag) => tag === 'tr' || tag === 'en') === 'tr' ? 'tr' : 'en';
}

/**
 * Where a page asked for without a language is sent, or null when it is right as it is: the language
 * used last, on a first visit the one of the browser. A link inside the panel is left alone, or the
 * switch to Turkish would lead back to English.
 */
export function languageRedirect(request: Request, last: string | undefined): string | null {
	const { method, headers } = request;
	if (method !== 'GET' || !headers.get('accept')?.includes('text/html')) return null;
	const url = new URL(request.url);
	if (/^\/(en|api|_app)(\/|$)/.test(url.pathname)) return null;
	const from = headers.get('referer');
	if (from && URL.canParse(from) && new URL(from).host === url.host) return null;
	if ((last ?? browserLanguage(headers.get('accept-language'))) !== 'en') return null;
	return `/en${url.pathname === '/' ? '' : url.pathname}${url.search}`;
}
