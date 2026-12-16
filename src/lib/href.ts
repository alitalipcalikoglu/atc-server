// The link to a page of the panel in the current language: every in-app `href` and `goto` target.
import { resolve } from '$app/paths';
import { localizeHref, type Locale } from '#lib/paraglide/runtime.js';

/**
 * `resolve()` wants the union of every route pathname; past a size TypeScript cannot match it
 * against the overloads. The value is a plain string at runtime, so one valid literal is enough.
 */
type ResolvablePath = '/theme';

export const href = (path: string, locale?: Locale): string =>
	resolve(localizeHref(path, locale && { locale }) as ResolvablePath);
