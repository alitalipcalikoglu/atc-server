// Choices of the Server › Settings tab.
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';

type Option = { value: string; label: string };

/** Half hours of a day, and the saved time when it is another minute. */
export function timeOptions(saved: string | null): Option[] {
	const times = Array.from(
		{ length: 48 },
		(_, i) => `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`
	);
	if (saved && !times.includes(saved)) times.push(saved);
	return times.sort().map((t) => ({ value: t, label: t }));
}

/** Three sensible values, and the saved one when the admin chose another. */
export function swappinessOptions(saved: number): Option[] {
	const list: Option[] = [
		{ value: '10', label: m.server_settings_swappiness_low() },
		{ value: '60', label: m.server_settings_swappiness_default() },
		{ value: '100', label: m.server_settings_swappiness_high() }
	];
	if (!list.some((o) => o.value === String(saved)))
		list.push({ value: String(saved), label: m.server_settings_swappiness_own({ value: saved }) });
	return list;
}

/** `tr_TR.UTF-8` → "Türkçe (Türkiye)" in the panel's language; unknown codes stay as they are. */
export function localeName(code: string, ui: string = getLocale()): string {
	const [, lang, land, variant] =
		/^([a-z]{2,3})(?:_([A-Z]{2}))?(?:\.[^@]+)?(?:@(\w+))?$/.exec(code) ?? [];
	if (!lang) return code;
	const name = (type: 'language' | 'region', value: string): string => {
		try {
			return new Intl.DisplayNames(ui, { type }).of(value) ?? value;
		} catch {
			return value;
		}
	};
	const where = [land && name('region', land), variant].filter(Boolean).join(', ');
	return where ? `${name('language', lang)} (${where})` : name('language', lang);
}

export const localeOptions = (codes: readonly string[]): (Option & { hint: string })[] =>
	codes
		.map((c) => ({
			value: c,
			label: c === 'C.UTF-8' ? m.server_settings_locale_neutral() : localeName(c),
			hint: c
		}))
		.sort((a, b) => a.label.localeCompare(b.label, getLocale()));
