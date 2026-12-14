import { building } from '$app/env';
import { sequence, type Handle } from '@sveltejs/kit/hooks';
import { getTextDirection } from '#lib/paraglide/runtime.js';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import { migrateOnBoot } from '#lib/server/db/index.js';
import { cspFor, mergeKitScriptSrc } from '#lib/server/security/csp.js';
import { parseTheme, THEME_COOKIE } from '#lib/server/theme.js';

if (!building) migrateOnBoot();

const handleParaglide: Handle = ({ event, resolve }) =>
	paraglideMiddleware(event.request, ({ request, locale }) =>
		resolve(
			{ ...event, request },
			{
				transformPageChunk: ({ html }) =>
					html
						.replace('%paraglide.lang%', locale)
						.replace('%paraglide.dir%', getTextDirection(locale))
			}
		)
	);

const handleThemeAndHeaders: Handle = async ({ event, resolve }) => {
	const theme = parseTheme(event.cookies.get(THEME_COOKIE));
	event.locals.theme = theme;
	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%theme.class%', theme === 'dark' ? 'dark' : '')
	});
	const headers = response.headers;
	headers.set(
		'Content-Security-Policy',
		mergeKitScriptSrc(cspFor(event.url.pathname), headers.get('Content-Security-Policy'))
	);
	headers.set('X-Content-Type-Options', 'nosniff');
	headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	headers.set('X-Frame-Options', 'DENY');
	headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	return response;
};

export const handle: Handle = sequence(handleParaglide, handleThemeAndHeaders);
