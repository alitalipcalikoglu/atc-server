// The proxies in front of this server (Cloudflare, a load balancer). Only a request that comes from
// one of their addresses may say who the visitor is; without this every visitor behind Cloudflare
// would look like Cloudflare to the sites, their address lists and the panel's login limits.
import { X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { allowList } from '#lib/server/api/keys.js';
import { NameError, resolveName } from '#lib/server/platform/names.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { log } from '#lib/server/log.js';
import { jsonBody, safeFetch, type SafeResponse } from '#lib/server/notify/safe-fetch.js';
import { CLOUDFLARE_RANGES, type ClientCaProblem, type CloudflareMode } from '#lib/cloudflare.js';

const SOURCE = 'https://api.cloudflare.com/client/v4/ips';
/** The list is a few kilobytes; an answer much larger than that is not it. */
export const SOURCE_CAP = 256 * 1024;
type Answer = Pick<SafeResponse, 'status' | 'text' | 'truncated'>;
/**
 * Through the guarded client like every other request the panel makes: that host only, public
 * addresses only, no redirect followed, the answer read up to a bound (audit 2026-12-23: this one
 * was a bare `fetch` that followed redirects and read whatever came).
 */
const ask = (url: string): Promise<Answer> =>
	safeFetch(
		url,
		{ method: 'GET', timeoutMs: 15_000, maxBytes: SOURCE_CAP },
		{ hostSuffixes: ['api.cloudflare.com'] }
	);

/** Narrow networks only: a wrong answer must never make the whole internet trusted. */
const narrow = (least: number) => (v: string) => Number(v.split('/')[1]) >= least;
const answer = z.object({
	success: z.literal(true),
	result: z.object({
		ipv4_cidrs: z
			.array(z.cidrv4().refine(narrow(10)))
			.min(5)
			.max(100),
		ipv6_cidrs: z
			.array(z.cidrv6().refine(narrow(24)))
			.min(2)
			.max(100)
	})
});

/**
 * Whether Cloudflare's addresses are believed. `auto` (unless the administrator says otherwise):
 * while one of the names of this server is answered by Cloudflare. audit 2026-12-23: they were
 * believed on every server, behind Cloudflare or not, and anybody can send a request through
 * Cloudflare that names an address of their choosing: the address lists of sites, the limits of
 * the sign-in and the audit log took that address for the visitor's.
 */
export type CloudflareTrust = boolean | 'auto';
export type ProxySettings = { cloudflare: CloudflareTrust; ranges: string[]; clientCa?: string };
export const proxySettings = (db: Db = getDb()): ProxySettings => {
	const s = getSetting('trusted_proxies', db);
	return {
		cloudflare: s?.cloudflare ?? 'auto',
		ranges: s?.ranges ?? [],
		...(s?.clientCa ? { clientCa: s.clientCa } : {})
	};
};
export const saveProxySettings = (s: ProxySettings, db: Db = getDb()): void =>
	setSetting('trusted_proxies', s, db);

/** The names of this server that Cloudflare answered for when they were last looked up. */
export const cloudflareSeen = (db: Db = getDb()): string[] =>
	getSetting('cloudflare_seen', db)?.names ?? [];
/** No look has got an answer since the update from a version that always believed Cloudflare. */
export const cloudflareAssumed = (db: Db = getDb()): boolean =>
	Boolean(getSetting('cloudflare_seen', db)?.assumed);

/** Whether Cloudflare's word on the visitor counts now. */
export function cloudflareTrusted(db: Db = getDb()): boolean {
	const { cloudflare } = proxySettings(db);
	if (cloudflare !== 'auto') return cloudflare;
	const seen = getSetting('cloudflare_seen', db);
	return Boolean(seen && (seen.names.length > 0 || seen.assumed));
}

const cloudflareRanges = (db: Db): string[] =>
	getSetting('cloudflare_ranges', db)?.ranges ?? [...CLOUDFLARE_RANGES];

/** Every address whose word on the visitor counts. */
export function trustedRanges(db: Db = getDb()): string[] {
	const cloudflare = cloudflareTrusted(db) ? cloudflareRanges(db) : [];
	return [...new Set([...cloudflare, ...proxySettings(db).ranges])];
}

// ---- the certificate Cloudflare shows ------------------------------------------------------------
// An address of Cloudflare says only that the request came through Cloudflare, not through whose
// account: anybody's Worker connects from the same addresses and writes the visitor's address
// itself. With "Authenticated Origin Pulls" Cloudflare shows a certificate when it connects for a
// zone; requiring it here leaves a connection that came any other way outside.
export class ClientCaError extends Error {
	constructor(public readonly problem: ClientCaProblem) {
		super(problem);
	}
}
const CERT_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
/** Authorities in one paste: Cloudflare's is one, an own one with its root two. */
const MAX_AUTHORITIES = 8;

export type ClientCa = {
	/** The authorities alone, as they are stored. */
	pem: string;
	/** Each as Caddy takes it: base64 of its DER. */
	ders: string[];
	/** Who the first one is, and when the first of them ends. */
	subject: string;
	notAfter: string;
};

/** Reads pasted certificate authorities; throws `ClientCaError` with what is wrong. */
export function readClientCa(text: string, now = new Date()): ClientCa {
	if (/PRIVATE KEY-----/.test(text)) throw new ClientCaError('key');
	const blocks = text.match(CERT_BLOCK) ?? [];
	if (blocks.length === 0) throw new ClientCaError('none');
	if (blocks.length > MAX_AUTHORITIES) throw new ClientCaError('many');
	let all: X509Certificate[];
	try {
		all = blocks.map((b) => new X509Certificate(b));
	} catch {
		throw new ClientCaError('invalid');
	}
	// a site's own certificate here would let whoever holds any certificate it signed in: nobody
	if (all.some((c) => !c.ca)) throw new ClientCaError('not_ca');
	if (all.some((c) => Date.parse(c.validTo) <= now.getTime())) throw new ClientCaError('expired');
	const name = /^CN=(.+)$/m.exec(all[0].subject)?.[1] ?? /^O=(.+)$/m.exec(all[0].subject)?.[1];
	return {
		pem: all.map((c) => c.toString().trim()).join('\n') + '\n',
		ders: all.map((c) => c.raw.toString('base64')),
		subject: (name ?? '').slice(0, 200),
		notAfter: new Date(Math.min(...all.map((c) => Date.parse(c.validTo)))).toISOString()
	};
}

/** The stored authorities, or null: none stored, or what is stored cannot be used any more. */
export function clientCa(db: Db = getDb(), now = new Date()): ClientCa | null {
	const pem = proxySettings(db).clientCa;
	if (!pem) return null;
	try {
		return readClientCa(pem, now);
	} catch (err) {
		if (!(err instanceof ClientCaError)) throw err;
		return null;
	}
}

/** Connections that must show a certificate: from whom, and signed by which authorities. */
export type ProvenProxies = { ranges: string[]; cas: string[] };
export function provenProxies(db: Db = getDb()): ProvenProxies | null {
	const ca = clientCa(db);
	// out of date or damaged: said in the log and on the page, and nothing is required of
	// Cloudflare (requiring what nobody can show would close every site behind it)
	if (!ca && proxySettings(db).clientCa)
		log.warn('the certificate authority stored for Cloudflare cannot be used: none is asked for');
	return ca ? { ranges: cloudflareRanges(db), cas: ca.ders } : null;
}

/** What Sites › Proxy shows. */
export type ProxyView = {
	mode: CloudflareMode;
	/** Whether Cloudflare's word counts now, and the names that made it count under `auto`. */
	trusted: boolean;
	names: string[];
	/** Believed as before the update: no look has got an answer yet. */
	assumed: boolean;
	ranges: string[];
	/** The authority a connection from Cloudflare must show a certificate of. */
	ca: { subject: string; notAfter: string } | null;
	/** One is stored and cannot be used (out of date): nothing is required until it is replaced. */
	caUnusable: boolean;
};
export function proxyView(db: Db = getDb()): ProxyView {
	const s = proxySettings(db);
	const ca = clientCa(db);
	return {
		mode: s.cloudflare === 'auto' ? 'auto' : s.cloudflare ? 'on' : 'off',
		trusted: cloudflareTrusted(db),
		names: s.cloudflare === 'auto' ? cloudflareSeen(db) : [],
		assumed: s.cloudflare === 'auto' && cloudflareAssumed(db),
		ranges: s.ranges,
		ca: ca && { subject: ca.subject, notAfter: ca.notAfter },
		caUnusable: !ca && Boolean(s.clientCa)
	};
}

/** Names looked up in one round (a server has fewer), and how many at once. */
const LOOK_NAMES = 500;
const LOOK_AT_ONCE = 8;
/** Names kept to show which ones made the difference. */
const SEEN_NAMES = 5;
const LOOK_MS = 5000;

export type ResolveNames = (host: string) => Promise<string[]>;
const resolveHere: ResolveNames = (host) => resolveName(host, { ms: LOOK_MS, lane: 'checks' });

/**
 * `changed`: whether Cloudflare is believed is not what it was (the caller loads Caddy's
 * configuration again). `unanswered`: a name got no answer, so the look is worth repeating soon.
 */
export type Look = { changed: boolean; unanswered: boolean };

/**
 * Looks up the names of this server and keeps those Cloudflare answers for. Nothing is looked up
 * unless the choice is `auto`. A look takes nothing back while it does not know: not while a name
 * that was behind Cloudflare got no answer, and not what the update carried over while any name
 * got none. A server behind Cloudflare does not stop believing it because its DNS was away for a moment.
 */
export async function lookForCloudflare(
	names: readonly string[],
	db: Db = getDb(),
	resolve: ResolveNames = resolveHere
): Promise<Look> {
	if (proxySettings(db).cloudflare !== 'auto') return { changed: false, unanswered: false };
	const seen = getSetting('cloudflare_seen', db);
	const before = seen?.names ?? [];
	const assumed = Boolean(seen?.assumed);
	const was = before.length > 0 || assumed;
	const theirs = allowList(cloudflareRanges(db));
	// a name with a star cannot be asked for: a name below it is (review: a server whose only site
	// was `*.example.com` behind Cloudflare stopped believing it at the first look)
	const real = [...new Set(names.map((n) => (n.startsWith('*.') ? `www.${n.slice(2)}` : n)))];
	// the names it rested on first: they settle it soonest
	const todo = [...new Set([...before.filter((n) => real.includes(n)), ...real])].slice(
		0,
		LOOK_NAMES
	);
	const found: string[] = [];
	const silent = new Set<string>();
	const one = async (): Promise<void> => {
		for (let name = todo.shift(); name && found.length < SEEN_NAMES; name = todo.shift()) {
			try {
				const addresses = await resolve(name);
				if (addresses.some((a) => isIP(a) && theirs.check(a, isIP(a) === 4 ? 'ipv4' : 'ipv6')))
					found.push(name);
			} catch (err) {
				// "there is no such name" is an answer; anything else leaves the name unknown
				if (!(err instanceof NameError) || err.unanswered) silent.add(name);
			}
		}
	};
	await Promise.all(Array.from({ length: LOOK_AT_ONCE }, one));
	const unanswered = silent.size > 0;
	if (found.length === 0) {
		const unknown =
			before.some((n) => silent.has(n)) ||
			// what the update carried over is settled by a look that heard of every name: one name
			// that answers from elsewhere says nothing of the one that stayed silent (review)
			(assumed && unanswered);
		if (unknown) return { changed: false, unanswered };
	}
	found.sort();
	if (found.join() !== before.join() || assumed)
		setSetting('cloudflare_seen', { at: new Date().toISOString(), names: found }, db);
	const now = found.length > 0;
	if (now !== was)
		log.info(
			{ names: found },
			now
				? 'a name of this server is answered by Cloudflare: its word on the visitor counts'
				: 'no name of this server is answered by Cloudflare: its word on the visitor counts no longer'
		);
	return { changed: now !== was, unanswered };
}

/** Reads Cloudflare's list again; true when it changed. The list at hand stays on any failure. */
export async function refreshCloudflareRanges(
	db: Db = getDb(),
	get: (url: string) => Promise<Answer> = ask
): Promise<boolean> {
	// the list also says which names are Cloudflare's and whom a certificate is asked of: only a
	// plain "never" with no certificate needs none
	const s = proxySettings(db);
	if (s.cloudflare === false && !s.clientCa) return false;
	try {
		const r = await get(SOURCE);
		if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
		const { result } = answer.parse(jsonBody(r));
		const ranges = [...result.ipv4_cidrs, ...result.ipv6_cidrs];
		const before = cloudflareRanges(db);
		if ([...before].sort().join() === [...ranges].sort().join()) return false;
		setSetting('cloudflare_ranges', { ranges }, db);
		return true;
	} catch (err) {
		log.warn({ err }, 'cloudflare address list not read');
		return false;
	}
}
