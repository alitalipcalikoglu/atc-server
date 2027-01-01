// The password of a site (site-rules.ts). The browser asks for it (HTTP Basic) and sends it with
// every request; before Caddy serves anything of the site it asks the panel whether it is right
// (forward auth, see `passwordRoute` in caddy/config.ts).
//
// before: Caddy checked it itself: a hash of 19 MiB for every request with a password it
// had not seen yet (46 MiB for a name the site does not have), as many at once as there were
// requests. A few hundred guesses sent together took the memory of the server, and with Caddy went
// every site and the way to the panel. Here one hash runs at a time, a few wait and the rest is
// told to come back; an address that was wrong ten times at a site is refused unseen for a quarter
// of an hour, and the administrator hears of it (notify/rules.ts).
import argon2 from 'argon2';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { auditGuest, countGuest } from '#lib/server/platform/audit-guest.js';
import { BUSY_RETRY_SECONDS, BusyError } from '#lib/server/platform/busy.js';
import { config } from '#lib/server/config.js';
import { HashLine } from '#lib/server/security/hash-line.js';
import { networkOf } from '#lib/server/platform/network.js';
import { sitePasswordByAddress } from '#lib/server/security/ratelimit.js';
import {
	readSiteRule,
	SITE_RULE_HEADER,
	siteRuleKey,
	type SiteRule
} from '../../../../server/site-rule.mjs';

/** argon2id at the least cost that is still recommended: it is checked while a visitor waits. */
export const hashSitePassword = (password: string): Promise<string> =>
	argon2.hash(password, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });

/** Hashes that wait for the one that runs, and for how long at most; one more is told "busy". */
export const SITE_HASH_QUEUE = 8;
export const SITE_HASH_WAIT_MS = 5_000;
/** How far back the tries at a site are counted for the administrator. */
export const SITE_TRIES_WINDOW_MS = 15 * 60_000;
/** Addresses a site keeps count of in one minute; further ones are in the sum only. */
const TRY_ADDRESSES = 50;
/** Sites remembered at once (the right password, the tries); more than a server has. */
const SITES_MAX = 10_000;
/** `Basic` and the longest name and password a site may have, in base64. */
const SENT_MAX = 1100;
const BASIC = /^Basic +([A-Za-z0-9+/]+={0,2})$/i;

class SiteBusy extends BusyError {}

/** A line of its own: guesses at a site never stand in front of a sign-in to the panel. */
const line = new HashLine({
	slots: 1,
	queue: SITE_HASH_QUEUE,
	waitMs: SITE_HASH_WAIT_MS,
	busy: () => new SiteBusy()
});

type Sent = { user: string; password: string };

function sentWith(authorization: string | null): Sent | null {
	if (!authorization || authorization.length > SENT_MAX) return null;
	const basic = BASIC.exec(authorization.trim());
	if (!basic) return null;
	const text = Buffer.from(basic[1], 'base64').toString('utf8');
	const colon = text.indexOf(':');
	return colon < 1 ? null : { user: text.slice(0, colon), password: text.slice(colon + 1) };
}

// What was sent is never kept, only what this key makes of it: nothing in the memory of the panel
// says what a password is, and nothing outside it can make the same.
const secret = randomBytes(32);
const markOf = (rule: SiteRule, sent: Sent): Buffer =>
	createHmac('sha256', secret)
		.update(JSON.stringify([rule.site, rule.hash, sent.user, sent.password]))
		.digest();

/** Of each site: the mark of the name and password that were right for the hash it has now. */
const right = new Map<string, Buffer>();
/**
 * Checks under way, by mark: the requests of one page carry the same password and share one hash.
 * `counted`: the places a wrong answer of this check was already held against (once each).
 */
const checking = new Map<string, { answer: Promise<boolean>; counted: Set<string> }>();

/**
 * `last`: the last try, also one of an address that is shut out; quiet begins after it. The counts
 * are kept by the minute, so that what is told is of the last quarter of an hour.
 */
type Tries = { last: number; minutes: Map<number, { count: number; by: Map<string, number> }> };
const tries = new Map<string, Tries>();

function keep<V>(map: Map<string, V>, key: string, value: V): void {
	map.delete(key);
	if (map.size >= SITES_MAX) map.delete(map.keys().next().value!);
	map.set(key, value);
}

function wrong(site: string, ip: string, now: number): void {
	let t = tries.get(site);
	if (!t || now - t.last >= SITE_TRIES_WINDOW_MS) {
		t = { last: now, minutes: new Map() };
		keep(tries, site, t);
	}
	t.last = now;
	const minute = Math.floor(now / 60_000);
	for (const old of t.minutes.keys())
		if (old * 60_000 <= now - SITE_TRIES_WINDOW_MS - 60_000) t.minutes.delete(old);
	const at = t.minutes.get(minute) ?? { count: 0, by: new Map<string, number>() };
	t.minutes.set(minute, at);
	at.count++;
	if (at.by.has(ip) || at.by.size < TRY_ADDRESSES) at.by.set(ip, (at.by.get(ip) ?? 0) + 1);
}

export type SiteTries = { site: string; count: number; top: [ip: string, count: number][] };

/**
 * The wrong passwords at each site in the last quarter of an hour (for the notification), until it
 * was quiet for that long. A sum since the last quiet made an alarm of a typo every ten minutes.
 * Before: the count began anew a quarter of an hour after the first try, and somebody
 * who went on for hours was told as over and begun again some twenty times.
 */
export function siteTries(now = performance.now()): SiteTries[] {
	const out: SiteTries[] = [];
	for (const [site, t] of tries) {
		if (now - t.last >= SITE_TRIES_WINDOW_MS) {
			tries.delete(site);
			continue;
		}
		let count = 0;
		const by = new Map<string, number>();
		for (const [minute, at] of t.minutes) {
			if ((minute + 1) * 60_000 <= now - SITE_TRIES_WINDOW_MS) continue;
			count += at.count;
			for (const [ip, n] of at.by) by.set(ip, (by.get(ip) ?? 0) + n);
		}
		const top = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
		out.push({ site, count, top });
	}
	return out;
}

let decoy: Promise<string> | undefined;
/** A name the site does not have costs what a wrong password costs: a hash of the same kind. */
const decoyHash = (): Promise<string> =>
	(decoy ??= hashSitePassword(randomBytes(16).toString('hex')).catch((err: unknown) => {
		decoy = undefined;
		throw err;
	}));

const sameText = (a: string, b: string): boolean => {
	const [x, y] = [a, b].map((v) => createHmac('sha256', secret).update(v).digest());
	return timingSafeEqual(x, y);
};

const verify = (rule: SiteRule, sent: Sent): Promise<boolean> =>
	line.run(async () => {
		const named = sameText(sent.user, rule.user);
		const hash = named ? rule.hash : await decoyHash();
		// a hash that does not read is a wrong password, never an open site
		const matches = await argon2.verify(hash, sent.password).catch(() => false);
		return matches && named;
	});

export type Verdict =
	| { kind: 'ok' }
	/** No name and password came with the request: the browser is to ask for them. */
	| { kind: 'ask' }
	| { kind: 'wrong' }
	| { kind: 'locked'; seconds: number }
	| { kind: 'busy' };

/**
 * Whether the request may see the site. The lock of an address comes before everything else: a
 * locked address that was still told "right" for the right password would go on guessing.
 */
export async function checkSitePassword(
	rule: SiteRule,
	authorization: string | null,
	ip: string,
	now = performance.now()
): Promise<Verdict> {
	const sent = sentWith(authorization);
	if (!sent) return { kind: 'ask' };
	// by the /64 on IPv6: one device has all of it, and would never be locked by the full address
	const key = `${rule.site}\n${networkOf(ip)}`;
	const locked = sitePasswordByAddress.blockedFor(key, now);
	if (locked > 0) {
		// nothing was looked at and nothing is written, only counted (see audit-guest.ts)
		countGuest('sites.password.fail', ip);
		const t = tries.get(rule.site);
		if (t) t.last = now;
		return { kind: 'locked', seconds: locked };
	}
	const mark = markOf(rule, sent);
	const known = right.get(rule.site);
	if (known && timingSafeEqual(known, mark)) {
		// whoever has the password has no need to guess: the typos before it are forgotten
		sitePasswordByAddress.reset(key);
		return { kind: 'ok' };
	}
	const id = mark.toString('base64');
	let check = checking.get(id);
	if (!check) {
		// a place among the tries the address has left, held until the answer is known: guesses
		// sent together do not all get past the lock before the first of them has failed
		const release = sitePasswordByAddress.reserve(key, now);
		if (!release) return { kind: 'busy' };
		const answer = verify(rule, sent).finally(() => {
			checking.delete(id);
			release();
		});
		check = { answer, counted: new Set() };
		checking.set(id, check);
	}
	let ok: boolean;
	try {
		ok = await check.answer;
	} catch (err) {
		// too many at once: not a wrong password, nothing counted against the address
		if (err instanceof SiteBusy) return { kind: 'busy' };
		throw err;
	}
	if (ok) {
		keep(right, rule.site, mark);
		sitePasswordByAddress.reset(key);
		return { kind: 'ok' };
	}
	// requests that came together with the same wrong password are one wrong password (before: a
	// page left open that asks in parallel locked its visitor out with a single old password)
	if (check.counted.has(key)) return { kind: 'wrong' };
	check.counted.add(key);
	sitePasswordByAddress.fail(key, now);
	wrong(rule.site, ip, now);
	const after = sitePasswordByAddress.blockedFor(key, now);
	auditGuest('unknown', 'sites.password.fail', { site: rule.site, locked: after > 0 }, ip);
	return after > 0 ? { kind: 'locked', seconds: after } : { kind: 'wrong' };
}

const PLAIN = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' };
/** charset: a password with letters outside ASCII is sent as it was hashed (RFC 7617). */
const CHALLENGE = 'Basic realm="restricted", charset="UTF-8"';

let ruleKey: string | undefined;

/**
 * The answer to Caddy, which passes anything but a 2xx on to the visitor as it is. A request
 * without a rule the panel signed is not Caddy's: for anybody else there is nothing here.
 */
export async function answerSiteAuth(request: Request, ip: string): Promise<Response> {
	ruleKey ??= siteRuleKey(config.APP_KEY);
	const rule = readSiteRule(request.headers.get(SITE_RULE_HEADER), ruleKey);
	if (!rule) return new Response('Not Found', { status: 404, headers: PLAIN });
	const verdict = await checkSitePassword(rule, request.headers.get('authorization'), ip);
	switch (verdict.kind) {
		case 'ok':
			return new Response(null, { status: 200, headers: { 'cache-control': 'no-store' } });
		case 'ask':
		case 'wrong':
			return new Response('Unauthorized', {
				status: 401,
				headers: { ...PLAIN, 'www-authenticate': CHALLENGE }
			});
		case 'locked':
			return new Response('Too Many Requests', {
				status: 429,
				headers: { ...PLAIN, 'retry-after': String(verdict.seconds) }
			});
		case 'busy':
			return new Response('Service Unavailable', {
				status: 503,
				headers: { ...PLAIN, 'retry-after': String(BUSY_RETRY_SECONDS) }
			});
	}
}

/** For tests. */
export const siteHashLoad = () => line.load;
export function forgetSitePasswords(): void {
	right.clear();
	tries.clear();
	sitePasswordByAddress.clear();
}
