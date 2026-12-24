// What Caddy sends to the panel with every request to a site that has a password: which site it
// is, the name and the hash of the password. The panel signed it when it wrote Caddy's
// configuration, so the answer never depends on what the database says at that moment, and nobody
// but Caddy (whose configuration only root and caddy read) has anything the panel would check a
// password against. Plain JavaScript: the panel, its tests and install/caddy-standalone.mjs (which
// runs when the panel is taken off the server) read the same rule.
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Where Caddy asks (caddy/config.ts); answered in hooks.server.ts before anything else runs. */
export const SITE_AUTH_PATH = '/api/site-auth';
/** As Caddy asks it: the `?` leaves the visitor's query behind. */
export const SITE_AUTH_URI = `${SITE_AUTH_PATH}?`;
export const SITE_RULE_HEADER = 'x-atc-site-rule';
/** Longer than any rule the panel signs: not looked at. */
const RULE_MAX = 2048;
/** Rules whose signature was checked before; a site has one. */
const KNOWN_MAX = 2000;

/** @typedef {{ site: string, user: string, hash: string }} SiteRule */

/**
 * The key the rules are signed with, made from APP_KEY so no other secret has to be kept.
 * @param {string} appKey
 * @returns {string}
 */
export function siteRuleKey(appKey) {
	return createHmac('sha256', Buffer.from(appKey, 'base64'))
		.update('atc-server site password v1')
		.digest('base64url');
}

/**
 * @param {string} payload
 * @param {string} key
 */
const mac = (payload, key) => createHmac('sha256', key).update(payload).digest();

/**
 * base64url on both sides of a dot: nothing in it means anything to Caddy (no `{}`).
 * @param {SiteRule} rule
 * @param {string} key
 * @returns {string}
 */
export function signSiteRule(rule, key) {
	const payload = Buffer.from(JSON.stringify([rule.site, rule.user, rule.hash])).toString(
		'base64url'
	);
	return `${payload}.${mac(payload, key).toString('base64url')}`;
}

/**
 * What a sent rule says, whoever signed it: for the configuration root wrote itself. Null when it
 * does not read.
 * @param {string} sent
 * @returns {SiteRule | null}
 */
export function ruleText(sent) {
	try {
		const [site, user, hash] = JSON.parse(
			Buffer.from(sent.split('.')[0] ?? '', 'base64url').toString('utf8')
		);
		if (typeof site !== 'string' || typeof user !== 'string' || typeof hash !== 'string')
			return null;
		return { site, user, hash };
	} catch {
		return null;
	}
}

/** @type {Map<string, SiteRule>} */
const known = new Map();
let knownFor = '';

/**
 * The rule that was sent, when the panel signed it; null for anything else.
 * @param {string | null} sent
 * @param {string} key
 * @returns {SiteRule | null}
 */
export function readSiteRule(sent, key) {
	if (!sent || sent.length > RULE_MAX) return null;
	// what one key signed is nothing under another
	if (knownFor !== key) {
		known.clear();
		knownFor = key;
	}
	const before = known.get(sent);
	if (before) return before;
	const dot = sent.indexOf('.');
	if (dot < 1) return null;
	const signature = Buffer.from(sent.slice(dot + 1), 'base64url');
	const expected = mac(sent.slice(0, dot), key);
	if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
	const rule = ruleText(sent);
	if (!rule) return null;
	if (known.size >= KNOWN_MAX) known.delete(known.keys().next().value ?? '');
	known.set(sent, rule);
	return rule;
}
