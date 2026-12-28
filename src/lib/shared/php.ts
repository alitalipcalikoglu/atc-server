// The PHP versions apps can run on. Shared by the agent (which packages) and the panel (what to offer).
import { satisfies } from './node-range.ts';

/** Newest first, with the day its security fixes end (php.net/supported-versions). */
export const PHP_VERSIONS = [
	{ version: '8.6', until: '2030-12-31' },
	{ version: '8.5', until: '2029-12-31' },
	{ version: '8.4', until: '2028-12-31' },
	{ version: '8.3', until: '2027-12-31' },
	{ version: '8.2', until: '2026-12-31' },
	{ version: '8.1', until: '2025-12-31' },
	{ version: '8.0', until: '2023-11-26' },
	{ version: '7.4', until: '2022-11-28' }
] as const;
export const PHP_VERSION_IDS = PHP_VERSIONS.map((v) => v.version);
export type PhpVersion = (typeof PHP_VERSIONS)[number]['version'];
/** What a new app is offered: a year old, so the libraries projects use have followed. */
export const PHP_DEFAULT: PhpVersion = '8.5';

/** Whether PHP itself still mends security holes of this version. */
export const phpSupported = (version: PhpVersion, now = new Date()): boolean =>
	(PHP_VERSIONS.find((v) => v.version === version)?.until ?? '') >= now.toISOString().slice(0, 10);

/** A range as Composer writes them, in the words of `satisfies`. */
const asRange = (constraint: string): string =>
	constraint
		.replace(/\s*\|\|?\s*/g, '||')
		.replace(/\s*,\s*/g, ' ')
		.replace(/(>=|<=|>|<|\^|~|=)\s+/g, '$1')
		// Composer's `~8.1` lets every later 8.x in
		.replace(/~(\d+\.\d+)(?![.\d])/g, '^$1')
		.replace(/\*/g, 'x')
		.replace(/(^|\|\|)x(?=$|\|\|)/g, '$1*');

/**
 * The version for a `require.php` of composer.json: the default where it fits, else the newest that
 * fits and is still supported, else the newest that fits; null when none does.
 */
export function pickPhp(constraint: string, now = new Date()): PhpVersion | null {
	const range = asRange(constraint.trim());
	// the last patch there could be: `>=8.2.4` is met by the 8.2 that is installed
	const fits = PHP_VERSION_IDS.filter((v) => satisfies(`${v}.99`, range));
	if (fits.includes(PHP_DEFAULT)) return PHP_DEFAULT;
	return fits.find((v) => phpSupported(v, now)) ?? fits[0] ?? null;
}
