// The language of the command-line tools: what `install/atc` or the installer passes on, else what the
// setup wrote into panel.env, else Turkish. A message is written in both languages side by side, so
// that neither can be forgotten (scripts/language.test.mjs).
import { readEnv } from './env.mjs';

/** @typedef {'tr' | 'en'} Lang */

/** @returns {Lang} */
function initial() {
	let lang = process.env.ATC_LANG;
	try {
		lang ||= readEnv('panel').ATC_LANG;
	} catch {
		// the file is for root and the panel alone
	}
	return lang === 'en' ? 'en' : 'tr';
}
/** @type {Lang} */
let current = initial();

export const language = () => current;
/** @param {string | undefined} lang what was asked for by hand; false when there is no such language */
export function useLanguage(lang) {
	if (lang !== 'tr' && lang !== 'en') return false;
	current = lang;
	return true;
}
/** @param {string} tr @param {string} en */
export const say = (tr, en) => (current === 'en' ? en : tr);
