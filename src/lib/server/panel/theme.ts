export type Theme = 'light' | 'dark';

export const THEME_COOKIE = 'theme';

/** Dark until the visitor picks the light one. */
export function parseTheme(value: string | undefined): Theme {
	return value === 'light' ? 'light' : 'dark';
}
