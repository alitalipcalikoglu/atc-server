// The pages Caddy answers with itself: maintenance, and a target that does not answer.
import { escapeHtml } from '#lib/server/platform/html.js';

/** Escaped for the page and for Caddy, which fills in what stands in braces. */
const escapeForCaddy = (s: string): string =>
	escapeHtml(s).replace(/\{/g, '&#123;').replace(/\}/g, '&#125;');

/**
 * The page visitors see while a site is in maintenance: one self-contained full-screen page (no
 * fonts, scripts or images from elsewhere) in Turkish and English. The owner's text, escaped,
 * replaces the default lines; `{http.request.host}` is filled in by Caddy with the site's name.
 */
export function maintenancePage(message: string): string {
	const own = message.trim();
	const lines = (text: string) =>
		escapeForCaddy(text)
			.split(/\r?\n/)
			.filter((l) => l.trim())
			.map((l) => `<p>${l}</p>`)
			.join('');
	const body = own
		? `<div class="msg">${lines(own)}</div>`
		: '<p lang="tr">Sitemizde planlı bakım çalışması yapıyoruz. Kısa süre içinde yeniden yayında olacağız; anlayışınız için teşekkür ederiz.</p>' +
			'<p lang="en" class="en">We are carrying out scheduled maintenance. We will be back online shortly; thank you for your patience.</p>';
	return (
		'<!doctype html><html lang="tr"><head><meta charset="utf-8">' +
		'<meta name="viewport" content="width=device-width,initial-scale=1">' +
		'<meta name="robots" content="noindex"><title>Bakımdayız · Under maintenance</title><style>' +
		':root{color-scheme:dark;--fg:#eef2f7;--muted:#9aa6b5;--accent:#5eead4;--accent2:#818cf8}' +
		'*{box-sizing:border-box}html,body{height:100%;margin:0}' +
		'body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--fg);' +
		'background:#0b1020;display:flex;align-items:center;justify-content:center;padding:2rem 1.25rem;overflow:hidden;position:relative}' +
		'.glow{position:fixed;width:42rem;height:42rem;border-radius:50%;filter:blur(90px);opacity:.35;pointer-events:none;animation:drift 18s ease-in-out infinite alternate}' +
		'.g1{background:var(--accent);top:-18rem;left:-12rem}.g2{background:var(--accent2);bottom:-20rem;right:-12rem;animation-delay:-9s}' +
		'@keyframes drift{to{transform:translate(4rem,3rem) scale(1.1)}}' +
		'main{position:relative;max-width:38rem;width:100%;text-align:center}' +
		'.icon{width:5.5rem;height:5.5rem;margin:0 auto 2rem;border-radius:1.5rem;display:grid;place-items:center;' +
		'background:linear-gradient(135deg,rgba(94,234,212,.18),rgba(129,140,248,.18));border:1px solid rgba(255,255,255,.12)}' +
		'.icon svg{width:2.75rem;height:2.75rem;stroke:var(--accent);animation:spin 6s linear infinite}' +
		'@keyframes spin{to{transform:rotate(360deg)}}' +
		'.badge{display:inline-block;font-size:.8rem;letter-spacing:.08em;color:var(--muted);' +
		'border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:.25rem .85rem;margin-bottom:1.25rem}' +
		'h1{font-size:clamp(2rem,6vw,3.25rem);line-height:1.15;margin:0;font-weight:700;letter-spacing:-.02em;' +
		'background:linear-gradient(90deg,var(--fg),var(--accent));-webkit-background-clip:text;background-clip:text;color:transparent}' +
		'h2{font-size:clamp(1.1rem,3vw,1.4rem);font-weight:500;color:var(--muted);margin:.5rem 0 2rem}' +
		'p{margin:0 0 1rem;font-size:1.05rem}.en{color:var(--muted)}' +
		'.msg{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);border-radius:1rem;padding:1.25rem 1.5rem;text-align:left}' +
		'.msg p:last-child{margin:0}' +
		'.bar{height:4px;width:12rem;margin:2.5rem auto 1.25rem;border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden}' +
		'.bar i{display:block;height:100%;width:40%;border-radius:inherit;background:linear-gradient(90deg,var(--accent),var(--accent2));animation:load 2.4s ease-in-out infinite}' +
		'@keyframes load{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}' +
		'footer{font-size:.85rem;color:var(--muted)}' +
		'@media(prefers-reduced-motion:reduce){*{animation:none!important}}' +
		'</style></head><body><div class="glow g1"></div><div class="glow g2"></div><main>' +
		'<div class="icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
		'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></div>' +
		// written in capitals: text-transform under lang="tr" turns the i of MAINTENANCE into İ
		'<div class="badge">BAKIM · <span lang="en">MAINTENANCE</span></div>' +
		'<h1>Kısa bir aradayız</h1><h2 lang="en">We&#39;ll be right back</h2>' +
		body +
		'<div class="bar" aria-hidden="true"><i></i></div>' +
		'<footer>{http.request.host}</footer></main></body></html>'
	);
}

/** A short page in Turkish and English instead of an empty answer. Self-contained, as the maintenance page is. */
const shortPage = (o: { title: string; heading: string; tr: string; en: string }): string =>
	'<!doctype html><html lang="tr"><head><meta charset="utf-8">' +
	'<meta name="viewport" content="width=device-width,initial-scale=1">' +
	`<meta name="robots" content="noindex"><title>${o.title}</title><style>` +
	':root{color-scheme:dark}html,body{height:100%;margin:0}' +
	'body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#eef2f7;background:#0b1020;' +
	'display:flex;align-items:center;justify-content:center;padding:2rem 1.25rem;text-align:center}' +
	'main{max-width:34rem}h1{font-size:clamp(1.6rem,5vw,2.4rem);line-height:1.2;margin:0 0 1rem}' +
	'p{margin:0 0 .75rem}.en{color:#9aa6b5}' +
	`</style></head><body><main><h1>${o.heading}</h1>` +
	`<p>${o.tr}</p><p lang="en" class="en">${o.en}</p></main></body></html>`;

/** What a visitor sees when the server behind a site does not answer (502, 503, 504). */
export const UPSTREAM_ERROR_PAGE = shortPage({
	title: 'Şu anda ulaşılamıyor · Temporarily unavailable',
	heading: 'Site şu anda yanıt vermiyor',
	tr: 'Sunucu kısa süreliğine ulaşılamaz durumda. Lütfen biraz sonra yeniden deneyin.',
	en: 'The server behind this site does not answer right now. Please try again in a moment.'
});

/** The request limit of a site (429). */
export const TOO_MANY_PAGE = shortPage({
	title: 'Çok fazla istek · Too many requests',
	heading: 'Çok fazla istek gönderildi',
	tr: 'Bu adresten kısa sürede çok fazla istek geldi. Lütfen biraz bekleyip yeniden deneyin.',
	en: 'Too many requests came from this address in a short time. Please wait a moment and try again.'
});

/** A site that is open to its owner alone until the first account is made (403). */
export const GATE_PAGE = shortPage({
	title: 'Henüz açılmadı · Not open yet',
	heading: 'Bu site henüz açılmadı',
	tr: 'Sitenin sahibi ilk kurulumu yapıyor. Sahibi sizseniz siteyi panelden, Siteyi aç düğmesiyle açın.',
	en: 'The owner is still setting this site up. If that is you, open it from the panel with the Open site button.'
});

/** Refused by the firewall of a site, or by the file server (403). */
export const BLOCKED_PAGE = shortPage({
	title: 'İstek kabul edilmedi · Request refused',
	heading: 'Bu istek kabul edilmedi',
	tr: 'Site bu isteği güvenlik nedeniyle geri çevirdi. Bir yanlışlık olduğunu düşünüyorsanız sitenin sahibine yazın.',
	en: 'The site refused this request for security reasons. If you think this is a mistake, contact the owner of the site.'
});
