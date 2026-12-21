// Access and redirect rules of a site: parsed from the form's text blocks, stored as JSON in
// `site.rules` and turned into Caddy routes by src/lib/server/caddy/config.ts.
import { isIP } from 'node:net';
import argon2 from 'argon2';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
	canonicalPairs,
	EMPTY_RULES,
	siteRulesSchema,
	UPSTREAM,
	type SiteRules
} from '#lib/server/caddy/config.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { site } from '#lib/server/db/schema.js';
import type { SiteRulesView } from '#lib/site-rules.js';

export type { SiteRules };
type Row = Pick<typeof site.$inferSelect, 'rules'>;

/** The stored rules of a site; a damaged value reads as "no rules". */
export function siteRules(row: Row): SiteRules {
	if (!row.rules) return EMPTY_RULES;
	try {
		return siteRulesSchema.parse(JSON.parse(row.rules));
	} catch {
		return EMPTY_RULES;
	}
}

export function saveSiteRules(id: string, rules: SiteRules, db: Db = getDb()): void {
	const empty = JSON.stringify(rules) === JSON.stringify(EMPTY_RULES);
	db.update(site)
		.set({ rules: empty ? null : JSON.stringify(rules), updatedAt: new Date().toISOString() })
		.where(eq(site.id, id))
		.run();
}

/** What the page shows: the password hash never leaves the server. */
export function rulesView(row: Row): SiteRulesView {
	const r = siteRules(row);
	return {
		canonical: r.canonical,
		https: r.https,
		redirects: r.redirects.map((x) => `${x.from} ${x.to} ${x.status}`).join('\n'),
		authUser: r.auth?.user ?? null,
		allow: r.allow.join('\n'),
		maintenance: r.maintenance,
		headers: r.headers.map((h) => `${h.name}: ${h.value}`).join('\n'),
		paths: r.paths.map((p) => `${p.path} ${p.to}${p.strip ? '/' : ''}`).join('\n')
	};
}

/** A parse result: the value, or the 1-based line that is wrong and why. */
export type Parsed<T> = { ok: true; value: T } | { ok: false; line: number; problem: LineProblem };
export type LineProblem =
	| 'format'
	| 'path'
	| 'path_prefix'
	| 'target'
	| 'status'
	| 'address'
	| 'header_name'
	| 'header_value'
	| 'header_reserved'
	| 'upstream'
	| 'app'
	| 'duplicate'
	| 'too_many';

const lines = (text: string): [number, string][] =>
	text
		.split(/\r?\n/)
		.map((l, i): [number, string] => [i + 1, l.trim()])
		.filter(([, l]) => l !== '' && !l.startsWith('#'));

/** No placeholders (Caddy would expand `{…}`), no spaces, no control characters. */
const PLAIN = /^[^\s{}\\\p{Cc}]+$/u;
const PATH = /^\/[^\s{}\\\p{Cc}?#]*$/u;

/** `/old /new 301` per line; the target may be a path or an http(s) address; 301 when left out. */
export function parseRedirects(text: string, max = 100): Parsed<SiteRules['redirects']> {
	const out: SiteRules['redirects'] = [];
	for (const [n, l] of lines(text)) {
		const parts = l.split(/\s+/);
		if (parts.length < 2 || parts.length > 3) return { ok: false, line: n, problem: 'format' };
		const [from, to, code = '301'] = parts;
		if (!PATH.test(from) || from.length > 512 || from.slice(0, -1).includes('*'))
			return { ok: false, line: n, problem: 'path' };
		const target =
			to.length <= 2048 &&
			PLAIN.test(to) &&
			(PATH.test(to.split(/[?#]/)[0]) || /^https?:\/\/[^/\s]+/i.test(to));
		if (!target) return { ok: false, line: n, problem: 'target' };
		if (code !== '301' && code !== '302') return { ok: false, line: n, problem: 'status' };
		if (out.length >= max) return { ok: false, line: n, problem: 'too_many' };
		out.push({ from, to, status: code === '301' ? 301 : 302 });
	}
	return { ok: true, value: out };
}

/** One address or network (`203.0.113.7`, `10.0.0.0/8`, `2001:db8::/32`) per line. */
export function parseAllow(text: string, max = 200): Parsed<string[]> {
	const out: string[] = [];
	for (const [n, l] of lines(text)) {
		const [ip, prefix, extra] = l.split('/');
		const v = isIP(ip ?? '');
		const bits = v === 4 ? 32 : 128;
		const okPrefix = prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= bits);
		if (!v || !okPrefix || extra !== undefined) return { ok: false, line: n, problem: 'address' };
		if (out.length >= max) return { ok: false, line: n, problem: 'too_many' };
		out.push(l.toLowerCase());
	}
	return { ok: true, value: out };
}

/** Headers the server or the connection owns: setting them would break responses. */
const RESERVED = new Set([
	'connection',
	'content-length',
	'content-encoding',
	'transfer-encoding',
	'keep-alive',
	'upgrade',
	'te',
	'trailer',
	'host',
	'location',
	'www-authenticate'
]);

/** `Name: value` per line. */
export function parseHeaders(text: string, max = 30): Parsed<SiteRules['headers']> {
	const out: SiteRules['headers'] = [];
	for (const [n, l] of lines(text)) {
		const i = l.indexOf(':');
		if (i <= 0) return { ok: false, line: n, problem: 'format' };
		const name = l.slice(0, i).trim();
		const value = l.slice(i + 1).trim();
		if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) return { ok: false, line: n, problem: 'header_name' };
		if (RESERVED.has(name.toLowerCase())) return { ok: false, line: n, problem: 'header_reserved' };
		if (!value || value.length > 1000 || /[{}\p{Cc}]/u.test(value))
			return { ok: false, line: n, problem: 'header_value' };
		if (out.length >= max) return { ok: false, line: n, problem: 'too_many' };
		out.push({ name, value });
	}
	return { ok: true, value: out };
}

/** A path rule's target that is an app of this panel. */
export const APP_TARGET = /^app:([a-z0-9][a-z0-9-]{0,62})$/;

/**
 * `/api 127.0.0.1:4000` per line; the target is an address, an `https://` address or `app:<id>`. As in
 * nginx, a target that ends in `/` gets the request without the path in front (`/api/x` → `/x`).
 */
export function parsePaths(
	text: string,
	apps: readonly string[],
	max = 50
): Parsed<SiteRules['paths']> {
	const out: SiteRules['paths'] = [];
	for (const [n, l] of lines(text)) {
		const parts = l.split(/\s+/);
		if (parts.length !== 2) return { ok: false, line: n, problem: 'format' };
		// `/api`, `/api/` and `/api/*` are the same rule: the path and everything under it
		const path = parts[0].replace(/\/\*?$/, '');
		if (!PATH.test(path) || path.length > 512 || path.includes('*') || /\/\.{0,2}(\/|$)/.test(path))
			return { ok: false, line: n, problem: 'path_prefix' };
		const strip = parts[1].endsWith('/');
		let to = parts[1]
			.replace(/\/$/, '')
			.toLowerCase()
			.replace(/^http:\/\//, '');
		if (/^https:\/\/[a-z0-9.-]+$/.test(to)) to += ':443';
		const id = APP_TARGET.exec(to)?.[1];
		if (to.startsWith('app:') && (!id || !apps.includes(id)))
			return { ok: false, line: n, problem: 'app' };
		const port = Number(to.slice(to.lastIndexOf(':') + 1));
		if (!id && (!UPSTREAM.test(to) || port < 1 || port > 65_535))
			return { ok: false, line: n, problem: 'upstream' };
		if (out.some((p) => p.path === path)) return { ok: false, line: n, problem: 'duplicate' };
		if (out.length >= max) return { ok: false, line: n, problem: 'too_many' };
		out.push({ path, to, strip });
	}
	return { ok: true, value: out };
}

/** The www ↔ bare choice needs both names among the site's domains. */
export const canonicalMissing = (domains: readonly string[], canonical: SiteRules['canonical']) =>
	canonical !== 'none' && canonicalPairs(domains, canonical).length === 0;

export const basicAuthInput = z.object({
	user: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.regex(/^[^:\s{}]+$/),
	password: z.string().min(8).max(128)
});

/** argon2id at a cost Caddy can check for each visitor without stalling (it caches the result). */
export const hashSitePassword = (password: string): Promise<string> =>
	argon2.hash(password, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });

export const maintenanceMessage = z.string().trim().max(2000);
