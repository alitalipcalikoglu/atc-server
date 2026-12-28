import { describe, expect, it } from 'vitest';
import { browserLanguage, languageRedirect } from './first-language.js';

const ask = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
	new Request(`http://panel.example${path}`, {
		...init,
		headers: { accept: 'text/html,application/xhtml+xml', ...headers }
	});

describe('the language of a page asked for without one', () => {
	it('reads what the browser prefers, and gives English to who reads neither', () => {
		expect(browserLanguage('tr-TR,tr;q=0.9,en-US;q=0.8')).toBe('tr');
		expect(browserLanguage('en-US,en;q=0.9,tr;q=0.8')).toBe('en');
		expect(browserLanguage('en;q=0.3,tr;q=0.7')).toBe('tr');
		expect(browserLanguage('de-DE,de;q=0.9')).toBe('en');
		expect(browserLanguage('de-DE,tr;q=0.5')).toBe('tr');
		for (const none of [null, '', '*']) expect(browserLanguage(none)).toBeNull();
	});

	it('sends a first visit to the language of the browser, with the whole address', () => {
		const en = { 'accept-language': 'en-GB' };
		expect(languageRedirect(ask('/', en), undefined)).toBe('/en');
		expect(languageRedirect(ask('/sites?tab=panel', en), undefined)).toBe('/en/sites?tab=panel');
		expect(languageRedirect(ask('/', { 'accept-language': 'tr' }), undefined)).toBeNull();
		expect(languageRedirect(ask('/'), undefined)).toBeNull();
	});

	// regression: typing the panel's address opened it in Turkish for somebody using it in English
	it('keeps the language used last, whatever the browser says', () => {
		expect(languageRedirect(ask('/'), 'en')).toBe('/en');
		expect(languageRedirect(ask('/', { 'accept-language': 'en' }), 'tr')).toBeNull();
	});

	it('leaves alone a link inside the panel, a named language and what is no page', () => {
		const inside = { referer: 'http://panel.example/en/settings' };
		expect(languageRedirect(ask('/settings', inside), 'en')).toBeNull();
		expect(languageRedirect(ask('/settings', { referer: 'http://mail.example/' }), 'en')).toBe(
			'/en/settings'
		);
		for (const path of ['/en', '/en/sites', '/api/health'])
			expect(languageRedirect(ask(path), 'en'), path).toBeNull();
		expect(languageRedirect(ask('/', { accept: '*/*' }), 'en')).toBeNull();
		expect(languageRedirect(ask('/', {}, { method: 'POST' }), 'en')).toBeNull();
	});
});
