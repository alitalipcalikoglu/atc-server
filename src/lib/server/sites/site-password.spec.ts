import argon2 from 'argon2';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock('#lib/server/platform/audit-guest.js', () => ({
	auditGuest: (actor: string, action: string, detail: unknown, ip: string) =>
		state.lines.push(`line ${actor} ${action} ${JSON.stringify(detail)} ${ip}`),
	countGuest: (action: string, ip: string) => state.lines.push(`count ${action} ${ip}`)
}));
vi.mock('#lib/server/config.js', () => ({
	config: { APP_KEY: Buffer.alloc(32, 1).toString('base64') }
}));

const {
	answerSiteAuth,
	checkSitePassword,
	forgetSitePasswords,
	hashSitePassword,
	siteHashLoad,
	siteTries,
	SITE_HASH_QUEUE,
	SITE_TRIES_WINDOW_MS
} = await import('./site-password.js');
const { SITE_PASSWORD_TRIES } = await import('#lib/server/security/ratelimit.js');
const { SITE_RULE_HEADER, signSiteRule, siteRuleKey } =
	await import('../../../../server/site-rule.mjs');

const basic = (user: string, password: string) =>
	`Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
let rule: { site: string; user: string; hash: string };
beforeAll(async () => {
	rule = { site: 'shop', user: 'bob', hash: await hashSitePassword('correct horse') };
});

/** Counts the hashes and how many ran at the same moment. */
function watchHashes() {
	const seen = { count: 0, running: 0, peak: 0 };
	const real = argon2.verify.bind(argon2);
	vi.spyOn(argon2, 'verify').mockImplementation(async (...args: Parameters<typeof real>) => {
		seen.count++;
		seen.peak = Math.max(seen.peak, ++seen.running);
		try {
			return await real(...args);
		} finally {
			seen.running--;
		}
	});
	return seen;
}

beforeEach(() => {
	forgetSitePasswords();
	state.lines = [];
});
afterEach(() => vi.restoreAllMocks());

// regression: Caddy checked the password of a site itself: a hash for every request that
// brought one it had not seen, as many at once as there were requests, and nothing ever locked
describe('the password of a site', () => {
	it('asks for a name and password when none came, without counting anything', async () => {
		const hashes = watchHashes();
		for (const sent of [null, '', 'Bearer abc', 'Basic', 'Basic !!!', basic('', 'x')])
			expect(await checkSitePassword(rule, sent, '203.0.113.1'), String(sent)).toEqual({
				kind: 'ask'
			});
		// longer than any name and password a site may have: not even decoded
		expect(await checkSitePassword(rule, basic('bob', 'x'.repeat(2000)), '203.0.113.1')).toEqual({
			kind: 'ask'
		});
		expect(hashes.count).toBe(0);
		expect(state.lines).toEqual([]);
		expect(siteTries()).toEqual([]);
	});

	it('lets the right one in, and hashes it once for all the requests that follow', async () => {
		const hashes = watchHashes();
		expect(await checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.1')).toEqual({
			kind: 'ok'
		});
		expect(hashes.count).toBe(1);
		for (let i = 0; i < 50; i++)
			expect(
				await checkSitePassword(rule, basic('bob', 'correct horse'), `203.0.113.${i}`)
			).toEqual({ kind: 'ok' });
		expect(hashes.count).toBe(1);
		expect(state.lines).toEqual([]);
	});

	it('hashes once for the requests of one page that come together', async () => {
		const hashes = watchHashes();
		const page = await Promise.all(
			Array.from({ length: 30 }, () =>
				checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.1')
			)
		);
		expect(page.every((v) => v.kind === 'ok')).toBe(true);
		expect(hashes.count).toBe(1);
	});

	it('refuses a wrong password and a wrong name alike, each at the cost of one hash', async () => {
		const hashes = watchHashes();
		expect(await checkSitePassword(rule, basic('bob', 'wrong horse'), '203.0.113.1')).toEqual({
			kind: 'wrong'
		});
		expect(hashes.count).toBe(1);
		// the right password under a name the site does not have
		expect(await checkSitePassword(rule, basic('eve', 'correct horse'), '203.0.113.1')).toEqual({
			kind: 'wrong'
		});
		expect(hashes.count).toBe(2);
		expect(state.lines).toEqual([
			'line unknown sites.password.fail {"site":"shop","locked":false} 203.0.113.1',
			'line unknown sites.password.fail {"site":"shop","locked":false} 203.0.113.1'
		]);
	});

	it('locks an address after its tries, for the right password too, and hashes nothing meanwhile', async () => {
		const now = 1_000_000;
		// known before the lock: being remembered must not be a way around it
		expect(
			await checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.9', now)
		).toEqual({ kind: 'ok' });
		const hashes = watchHashes();
		const answers = [];
		for (let i = 0; i < SITE_PASSWORD_TRIES; i++)
			answers.push(await checkSitePassword(rule, basic('bob', `guess ${i}`), '203.0.113.1', now));
		expect(answers.slice(0, -1).every((v) => v.kind === 'wrong')).toBe(true);
		expect(answers.at(-1)).toEqual({ kind: 'locked', seconds: 900 });
		expect(hashes.count).toBe(SITE_PASSWORD_TRIES);
		expect(state.lines.at(-1)).toBe(
			'line unknown sites.password.fail {"site":"shop","locked":true} 203.0.113.1'
		);
		state.lines = [];
		for (const password of ['guess again', 'correct horse'])
			expect(
				await checkSitePassword(rule, basic('bob', password), '203.0.113.1', now + 60_000)
			).toEqual({ kind: 'locked', seconds: 840 });
		expect(hashes.count).toBe(SITE_PASSWORD_TRIES);
		// refused unseen: counted, no line each
		expect(state.lines).toEqual([
			'count sites.password.fail 203.0.113.1',
			'count sites.password.fail 203.0.113.1'
		]);
		// another address, and the same address at another site, are not held up by it
		expect(
			await checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.2', now)
		).toEqual({ kind: 'ok' });
		const other = { ...rule, site: 'blog' };
		expect(
			await checkSitePassword(other, basic('bob', 'correct horse'), '203.0.113.1', now)
		).toEqual({ kind: 'ok' });
		// and after the quarter of an hour the address may try again
		expect(
			await checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.1', now + 901_000)
		).toEqual({ kind: 'ok' });
	});

	// regression: counted by the full address, of which one device on IPv6 has 2^64
	it('locks the whole /64 of an IPv6 address, not each address of it', async () => {
		const now = 1_000_000;
		const answers = [];
		for (let i = 0; i < SITE_PASSWORD_TRIES; i++)
			answers.push(
				await checkSitePassword(rule, basic('bob', `guess ${i}`), `2001:db8:1:2::${i + 1}`, now)
			);
		expect(answers.at(-1)).toEqual({ kind: 'locked', seconds: 900 });
		expect(
			await checkSitePassword(rule, basic('bob', 'correct horse'), '2001:db8:1:2:a:b:c:d', now)
		).toEqual({ kind: 'locked', seconds: 900 });
		// the network beside it is somebody else
		expect(
			await checkSitePassword(rule, basic('bob', 'correct horse'), '2001:db8:1:3::1', now)
		).toEqual({ kind: 'ok' });
	});

	// regression: each of the requests that shared one hash counted as a wrong password of
	// its own; a page left open that asks in parallel locked its visitor out with one old password
	it('counts requests that come together with the same wrong password once', async () => {
		const hashes = watchHashes();
		const together = await Promise.all(
			Array.from({ length: SITE_PASSWORD_TRIES + 5 }, () =>
				checkSitePassword(rule, basic('bob', 'the old password'), '203.0.113.1')
			)
		);
		expect(together.every((v) => v.kind === 'wrong')).toBe(true);
		expect(hashes.count).toBe(1);
		expect(state.lines).toHaveLength(1);
		expect(await checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.1')).toEqual({
			kind: 'ok'
		});
	});

	it('forgets the wrong tries of an address that got it right', async () => {
		const now = 1_000_000;
		for (let round = 0; round < 3; round++) {
			for (let i = 0; i < SITE_PASSWORD_TRIES - 1; i++)
				expect(
					(await checkSitePassword(rule, basic('bob', `typo ${round} ${i}`), '203.0.113.1', now))
						.kind
				).toBe('wrong');
			// hashed in the first round, remembered in the others: forgotten either way
			expect(
				await checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.1', now)
			).toEqual({ kind: 'ok' });
		}
	});

	it('does not let the old password in after the site got a new one', async () => {
		expect(await checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.1')).toEqual({
			kind: 'ok'
		});
		const changed = { ...rule, hash: await hashSitePassword('battery staple') };
		expect(await checkSitePassword(changed, basic('bob', 'correct horse'), '203.0.113.1')).toEqual({
			kind: 'wrong'
		});
		expect(await checkSitePassword(changed, basic('bob', 'battery staple'), '203.0.113.1')).toEqual(
			{ kind: 'ok' }
		);
		// what Caddy still sends with the rule of before is checked against that rule
		expect(await checkSitePassword(rule, basic('bob', 'battery staple'), '203.0.113.1')).toEqual({
			kind: 'wrong'
		});
	});

	it('takes a hash that does not read for a wrong password, never for an open site', async () => {
		const broken = { ...rule, hash: 'not a hash' };
		expect(await checkSitePassword(broken, basic('bob', 'correct horse'), '203.0.113.1')).toEqual({
			kind: 'wrong'
		});
	});

	it('hashes one guess at a time when hundreds come together, and tells the rest to come back', async () => {
		const hashes = watchHashes();
		const flood = Array.from({ length: 200 }, (_, i) =>
			checkSitePassword(rule, basic('bob', `guess ${i}`), `198.51.100.${i}`)
		);
		// while it lasts the line never holds more than its places
		expect(siteHashLoad()).toEqual({ running: 1, waiting: SITE_HASH_QUEUE });
		const answers = await Promise.all(flood);
		expect(hashes.peak).toBe(1);
		expect(hashes.count).toBe(1 + SITE_HASH_QUEUE);
		expect(answers.filter((v) => v.kind === 'wrong')).toHaveLength(1 + SITE_HASH_QUEUE);
		expect(answers.filter((v) => v.kind === 'busy')).toHaveLength(200 - 1 - SITE_HASH_QUEUE);
		expect(siteHashLoad()).toEqual({ running: 0, waiting: 0 });
		// refused as busy is no wrong password: nothing counted against those addresses
		expect(state.lines).toHaveLength(1 + SITE_HASH_QUEUE);
		// and whoever is known already is not held up by the flood
		await checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.1');
		const again = Array.from({ length: 200 }, (_, i) =>
			checkSitePassword(rule, basic('bob', `more ${i}`), `198.51.100.${i}`)
		);
		expect(await checkSitePassword(rule, basic('bob', 'correct horse'), '203.0.113.7')).toEqual({
			kind: 'ok'
		});
		await Promise.all(again);
	});

	it('gives one address no more guesses under way than it has tries left', async () => {
		const hashes = watchHashes();
		const answers = await Promise.all(
			Array.from({ length: 40 }, (_, i) =>
				checkSitePassword(rule, basic('bob', `guess ${i}`), '203.0.113.1')
			)
		);
		// the line took nine of them; none of the others was looked at
		expect(hashes.count).toBeLessThanOrEqual(SITE_PASSWORD_TRIES);
		expect(answers.filter((v) => v.kind === 'ok')).toHaveLength(0);
		expect(answers.filter((v) => v.kind === 'wrong' || v.kind === 'locked').length).toBe(
			hashes.count
		);
	});

	it('counts the wrong passwords of a site for the administrator', async () => {
		const now = 1_000_000;
		for (let i = 0; i < 3; i++)
			await checkSitePassword(rule, basic('bob', `guess ${i}`), '203.0.113.1', now);
		await checkSitePassword(rule, basic('bob', 'guess'), '203.0.113.2', now + 1000);
		await checkSitePassword({ ...rule, site: 'blog' }, basic('bob', 'guess'), '203.0.113.2', now);
		expect(siteTries(now + 2000)).toEqual([
			{
				site: 'shop',
				count: 4,
				top: [
					['203.0.113.1', 3],
					['203.0.113.2', 1]
				]
			},
			{ site: 'blog', count: 1, top: [['203.0.113.2', 1]] }
		]);
		// a quarter of an hour later nothing of it is left
		expect(siteTries(now + 1000 + SITE_TRIES_WINDOW_MS)).toEqual([]);
		expect(siteTries(now + 2000)).toEqual([]);
	});

	// regression: the sum since the last quiet made an alarm of a typo every ten minutes
	it('counts what came in the last quarter of an hour', async () => {
		vi.spyOn(argon2, 'verify').mockResolvedValue(false);
		const at = (n: number) => 1_000_000 + n * 600_000;
		for (let n = 0; n < 12; n++)
			await checkSitePassword(rule, basic('bob', `typo ${n}`), `203.0.113.${n + 1}`, at(n));
		const [found] = siteTries(at(11));
		expect(found.count).toBe(2);
		expect(found.top.map(([ip]) => ip).sort()).toEqual(['203.0.113.11', '203.0.113.12']);
	});

	// regression: an address that went on for six hours was told as "quiet again" and begun anew,
	// some twenty times
	it('keeps one row for somebody who goes on trying, also while shut out', async () => {
		vi.spyOn(argon2, 'verify').mockResolvedValue(false);
		const began = 1_000_000;
		const end = began + 6 * 3_600_000;
		for (let now = began, n = 0; now <= end; now += 10_000) {
			await checkSitePassword(rule, basic('bob', `guess ${n++}`), '203.0.113.1', now);
			if ((now - began) % 60_000 === 0) expect(siteTries(now)).toHaveLength(1);
		}
		expect(siteTries(end + SITE_TRIES_WINDOW_MS - 1)).toHaveLength(1);
		expect(siteTries(end + SITE_TRIES_WINDOW_MS)).toEqual([]);
	});
});

describe('what Caddy is answered', () => {
	const key = siteRuleKey(Buffer.alloc(32, 1).toString('base64'));
	const ask = (headers: Record<string, string>, ip = '203.0.113.1') =>
		answerSiteAuth(new Request('http://127.0.0.1:3900/api/site-auth', { headers }), ip);
	const signed = () => ({ [SITE_RULE_HEADER]: signSiteRule(rule, key) });

	it('has nothing for a request that brings no rule the panel signed', async () => {
		const hashes = watchHashes();
		const unsigned: Record<string, string>[] = [
			{},
			{ authorization: basic('bob', 'correct horse') },
			{ [SITE_RULE_HEADER]: 'abc.def', authorization: basic('bob', 'correct horse') },
			{
				[SITE_RULE_HEADER]: signSiteRule(rule, siteRuleKey(Buffer.alloc(32, 2).toString('base64'))),
				authorization: basic('bob', 'correct horse')
			}
		];
		for (const headers of unsigned) {
			const res = await ask(headers);
			expect(res.status).toBe(404);
			expect(res.headers.get('www-authenticate')).toBeNull();
		}
		expect(hashes.count).toBe(0);
	});

	it('makes the browser ask, lets the right one through and says when to come back', async () => {
		const none = await ask(signed());
		expect(none.status).toBe(401);
		expect(none.headers.get('www-authenticate')).toBe('Basic realm="restricted", charset="UTF-8"');
		expect(none.headers.get('cache-control')).toBe('no-store');
		// nothing of the panel goes to the visitor of a site
		expect(none.headers.get('set-cookie')).toBeNull();

		const ok = await ask({ ...signed(), authorization: basic('bob', 'correct horse') });
		expect(ok.status).toBe(200);
		expect(await ok.text()).toBe('');

		let last = new Response();
		for (let i = 0; i < SITE_PASSWORD_TRIES; i++)
			last = await ask({ ...signed(), authorization: basic('bob', `guess ${i}`) }, '203.0.113.5');
		expect(last.status).toBe(429);
		expect(Number(last.headers.get('retry-after'))).toBeGreaterThan(890);
		expect(last.headers.get('www-authenticate')).toBeNull();
		const locked = await ask(
			{ ...signed(), authorization: basic('bob', 'correct horse') },
			'203.0.113.5'
		);
		expect(locked.status).toBe(429);
	});

	it('answers "busy" with a time to come back when too many guesses wait', async () => {
		const flood = Array.from({ length: 30 }, (_, i) =>
			ask({ ...signed(), authorization: basic('bob', `guess ${i}`) }, `198.51.100.${i}`)
		);
		const answers = await Promise.all(flood);
		const busy = answers.filter((r) => r.status === 503);
		expect(busy).toHaveLength(30 - 1 - SITE_HASH_QUEUE);
		expect(busy[0].headers.get('retry-after')).toBe('5');
		expect(answers.filter((r) => r.status === 401)).toHaveLength(1 + SITE_HASH_QUEUE);
	});
});
