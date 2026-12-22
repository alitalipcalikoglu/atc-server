// Locales of the Debian family: one list of what exists, `locale-gen` makes them. Ubuntu's takes a
// name; Debian's ignores it and makes what /etc/locale.gen lists.
import { exec } from '../exec.ts';
import { read, write } from './files.ts';
import type { Locales } from './types.ts';

/** `/usr/share/i18n/SUPPORTED` → the UTF-8 ones; the others break every modern program. */
export const parseSupportedLocales = (text: string): string[] =>
	text
		.split('\n')
		.map((l) => /^(\S+) UTF-8$/.exec(l.trim())?.[1])
		.filter((l): l is string => !!l);

const supported = async (): Promise<string[]> =>
	parseSupportedLocales(await read('/usr/share/i18n/SUPPORTED'));

/**
 * Debian 13 refuses `localectl set-locale` to everyone, root included (its own D-Bus policy,
 * systemd-localed-read-only.conf); the family's own tool writes the file localectl reads.
 */
const use = async (locale: string): Promise<void> => {
	await exec('update-locale', [`LANG=${locale}`], { timeoutMs: 30_000 });
};

export const localeGen: Locales = {
	supported,
	use,
	generate: async (locale) => {
		await exec('locale-gen', [locale], { timeoutMs: 300_000, worker: true });
	}
};

const LIST = '/etc/locale.gen';
/** /etc/locale.gen with the locale switched on: its commented line, or a new one. */
export function withLocale(list: string, locale: string): string {
	const entry = `${locale} UTF-8`;
	const lines = list.replace(/\n+$/, '').split('\n');
	if (lines.some((l) => l.trim() === entry)) return list;
	const i = lines.findIndex((l) => l.replace(/^#\s*/, '').trim() === entry);
	if (i >= 0) lines[i] = entry;
	else lines.push(entry);
	return lines.join('\n').replace(/^\n/, '') + '\n';
}

export const localeGenFromList: Locales = {
	supported,
	use,
	generate: async (locale) => {
		await write(LIST, withLocale(await read(LIST), locale));
		await exec('locale-gen', [], { timeoutMs: 300_000, worker: true });
	}
};
