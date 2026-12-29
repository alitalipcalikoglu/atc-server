// Access and redirect rules of a site: parsed from the form's text blocks, stored as JSON in
// `site.rules` and turned into Caddy routes by src/lib/server/caddy/config.ts.
import { isIP } from 'node:net';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { canonicalPairs } from '#lib/server/caddy/config.js';
import {
	EMPTY_RULES,
	siteRulesSchema,
	isUpstream,
	type SiteRules
} from '#lib/server/caddy/site-schema.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { leadsToPanel, thisPanel, type Panel } from '#lib/server/caddy/panel-target.js';
import { site } from '#lib/server/db/schema.js';
import { LIMIT_MAX_EVENTS, type SiteRulesView } from '#lib/site-rules.js';

export type { SiteRules };
type Row = Pick<typeof site.$inferSelect, 'rules'>;

/**
 * The stored rules of a site; `null` when what is stored cannot be read. That is never "no rules":
 * a site with a password and an address list would open to everybody without a word.
 * A site with unreadable rules stays closed (503) until its rules are set again, its
 * page says so, and no rule is saved over what is there.
 */
export function readSiteRules(row: Row): SiteRules | null {
	if (!row.rules) return EMPTY_RULES;
	try {
		return siteRulesSchema.parse(JSON.parse(row.rules));
	} catch {
		return null;
	}
}

export function saveSiteRules(id: string, rules: SiteRules, db: Db = getDb()): void {
	const empty = JSON.stringify(rules) === JSON.stringify(EMPTY_RULES);
	db.update(site)
		.set({ rules: empty ? null : JSON.stringify(rules), updatedAt: new Date().toISOString() })
		.where(eq(site.id, id))
		.run();
}

/** Puts back what was stored, as it was, readable or not (a reset that Caddy refused). */
export function putRulesBack(id: string, stored: string | null, db: Db = getDb()): void {
	db.update(site).set({ rules: stored }).where(eq(site.id, id)).run();
}

/** What the page shows: the password hash never leaves the server. */
export function rulesView(row: Row): SiteRulesView {
	const read = readSiteRules(row);
	const r = read ?? EMPTY_RULES;
	return {
		unreadable: read === null,
		canonical: r.canonical,
		https: r.https,
		redirects: r.redirects.map((x) => `${x.from} ${x.to} ${x.status}`).join('\n'),
		authUser: r.auth?.user ?? null,
		allow: r.allow.join('\n'),
		maintenance: r.maintenance,
		headers: r.headers.map((h) => `${h.name}: ${h.value}`).join('\n'),
		paths: r.paths.map((p) => `${p.path} ${p.to}${p.strip ? '/' : ''}`).join('\n'),
		cache: r.cache.map((c) => `${c.match.join(' ')} ${durationText(c.seconds)}`).join('\n'),
		purge: r.purge,
		log: r.log,
		logQuery: r.logQuery,
		limits: r.limits.map((l) => `${l.path} ${l.events}/${durationText(l.seconds)}`).join('\n'),
		waf: { mode: r.waf.mode, skip: r.waf.skip.join('\n'), open: r.waf.open.join('\n') }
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
	| 'header_twice'
	| 'upstream'
	| 'cache_path'
	| 'open_path'
	| 'duration'
	| 'panel'
	| 'app'
	| 'duplicate'
	| 'limit'
	| 'rule'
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
		// a star in the target is what the star of the path stood for: it needs one there, and a folder
		// in front of it
		const star = to.indexOf('*');
		const carries =
			star < 0 || (star === to.length - 1 && /[^/:]\/\*$|^\/\*$/.test(to) && from.endsWith('*'));
		if (!target || !carries) return { ok: false, line: n, problem: 'target' };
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

/**
 * Headers that mean one thing only: a second line of the same name is a mistake, not a second
 * value. Any other name may be written on several lines and is sent with all of its values.
 */
const ONE_VALUE = new Set([
	'x-frame-options',
	'x-content-type-options',
	'strict-transport-security',
	'referrer-policy',
	'content-security-policy',
	'content-security-policy-report-only',
	'permissions-policy',
	'cross-origin-opener-policy',
	'cross-origin-embedder-policy',
	'cross-origin-resource-policy',
	'access-control-allow-origin',
	'access-control-allow-credentials',
	'access-control-max-age',
	'cache-control',
	'content-type',
	'x-robots-tag',
	'server'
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
		// before: of two lines with one name the last won and the other was lost unsaid
		if (
			ONE_VALUE.has(name.toLowerCase()) &&
			out.some((h) => h.name.toLowerCase() === name.toLowerCase())
		)
			return { ok: false, line: n, problem: 'header_twice' };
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
	max = 50,
	panel: Panel = thisPanel()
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
		if (!id && !isUpstream(to)) return { ok: false, line: n, problem: 'upstream' };
		// the panel is no path of a site (see panel-target.ts)
		if (!id && leadsToPanel(to, panel)) return { ok: false, line: n, problem: 'panel' };
		if (out.some((p) => p.path === path)) return { ok: false, line: n, problem: 'duplicate' };
		if (out.length >= max) return { ok: false, line: n, problem: 'too_many' };
		out.push({ path, to, strip });
	}
	return { ok: true, value: out };
}

const UNITS = { s: 1, m: 60, h: 3600, d: 86_400, y: 31_536_000 } as const;
const YEAR = UNITS.y;

/** `off` keeps nothing, `0` asks every time, else a number with s, m, h, d or y; up to a year. */
function parseDuration(text: string): number | null {
	const t = text.toLowerCase();
	if (t === 'off') return -1;
	if (t === '0') return 0;
	const found = /^([1-9]\d{0,8})([smhdy])$/.exec(t);
	if (!found) return null;
	const seconds = Number(found[1]) * UNITS[found[2] as keyof typeof UNITS];
	return seconds <= YEAR ? seconds : null;
}

/** The shortest way to write it: what the form shows of a saved rule. */
function durationText(seconds: number): string {
	if (seconds < 0) return 'off';
	if (seconds === 0) return '0';
	for (const unit of ['y', 'd', 'h', 'm'] as const)
		if (seconds % UNITS[unit] === 0) return `${seconds / UNITS[unit]}${unit}`;
	return `${seconds}s`;
}

/** Every path, a path with what is under it, or an ending: what Caddy's path matcher takes. */
const CACHE_PATH = /^(\*|\*\.[A-Za-z0-9._-]+|\/[^\s{}\\\p{Cc}?#*%]*\*?)$/u;

/** `/assets/* 1y`, `*.css *.js 7d`: one or more paths and how long they are kept, per line. */
export function parseCache(text: string, max = 50): Parsed<SiteRules['cache']> {
	const out: SiteRules['cache'] = [];
	for (const [n, l] of lines(text)) {
		const match = l.split(/\s+/);
		const seconds = parseDuration(match.pop() ?? '');
		if (!match.length || match.length > 20) return { ok: false, line: n, problem: 'format' };
		if (seconds === null) return { ok: false, line: n, problem: 'duration' };
		if (match.some((p) => p.length > 512 || !CACHE_PATH.test(p)))
			return { ok: false, line: n, problem: 'cache_path' };
		// the first line that fits counts: the same path again would never be looked at
		if (match.some((p, i) => match.indexOf(p) !== i || out.some((c) => c.match.includes(p))))
			return { ok: false, line: n, problem: 'duplicate' };
		if (out.length >= max) return { ok: false, line: n, problem: 'too_many' };
		out.push({ match, seconds });
	}
	return { ok: true, value: out };
}

/**
 * `/login 10/1m`: a path (as in the cache rules) and how many requests one visitor may send within
 * how long, up to an hour.
 */
export function parseLimits(text: string, max = 20): Parsed<SiteRules['limits']> {
	const out: SiteRules['limits'] = [];
	for (const [n, l] of lines(text)) {
		const [path = '', limit = '', extra] = l.split(/\s+/);
		if (!limit || extra !== undefined) return { ok: false, line: n, problem: 'format' };
		if (path.length > 512 || !CACHE_PATH.test(path))
			return { ok: false, line: n, problem: 'cache_path' };
		const [count = '', time = ''] = limit.split('/');
		const events = /^[1-9]\d{0,5}$/.test(count) ? Number(count) : 0;
		const seconds = limit === `${count}/${time}` ? (parseDuration(time) ?? 0) : 0;
		if (events < 1 || events > LIMIT_MAX_EVENTS || seconds < 1 || seconds > 3600)
			return { ok: false, line: n, problem: 'limit' };
		if (out.some((o) => o.path === path && o.seconds === seconds))
			return { ok: false, line: n, problem: 'duplicate' };
		if (out.length >= max) return { ok: false, line: n, problem: 'too_many' };
		out.push({ path, events, seconds });
	}
	return { ok: true, value: out };
}

/**
 * Numbers of firewall rules, separated by lines, spaces or commas. Only those that look for an
 * attack: without the ones that prepare and weigh (901, 949, 980…) the firewall would do nothing.
 */
export function parseSkip(text: string, max = 100): Parsed<number[]> {
	const out: number[] = [];
	for (const [n, l] of lines(text))
		for (const word of l.split(/[\s,]+/).filter(Boolean)) {
			if (!/^9(?:1[1-9]|2\d|3\d|4[0-8])\d{3}$/.test(word))
				return { ok: false, line: n, problem: 'rule' };
			if (out.length >= max) return { ok: false, line: n, problem: 'too_many' };
			if (!out.includes(Number(word))) out.push(Number(word));
		}
	return { ok: true, value: out };
}

/**
 * Paths the firewall does not look at, one per line (`/wp-admin/*`). No endings like `*.png`: an app
 * answers `/index.php/x.png` with the page, and every attack would only have to end that way. The
 * whole site is none either: that is the firewall turned off.
 */
export function parseOpen(text: string, max = 50): Parsed<string[]> {
	const out: string[] = [];
	for (const [n, l] of lines(text)) {
		if (l.length > 512 || !/^\/[^/*]/.test(l) || !CACHE_PATH.test(l))
			return { ok: false, line: n, problem: 'open_path' };
		if (out.length >= max) return { ok: false, line: n, problem: 'too_many' };
		if (!out.includes(l)) out.push(l);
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

export const maintenanceMessage = z.string().trim().max(2000);
