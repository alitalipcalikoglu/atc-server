// Locales of the Debian family: one list of what exists, `locale-gen` makes them.
import { exec } from '../exec.ts';
import { read } from './files.ts';
import type { Locales } from './types.ts';

/** `/usr/share/i18n/SUPPORTED` → the UTF-8 ones; the others break every modern program. */
export const parseSupportedLocales = (text: string): string[] =>
	text
		.split('\n')
		.map((l) => /^(\S+) UTF-8$/.exec(l.trim())?.[1])
		.filter((l): l is string => !!l);

export const localeGen: Locales = {
	supported: async () => parseSupportedLocales(await read('/usr/share/i18n/SUPPORTED')),
	generate: async (locale) => {
		await exec('locale-gen', [locale], { timeoutMs: 300_000, worker: true });
	}
};
