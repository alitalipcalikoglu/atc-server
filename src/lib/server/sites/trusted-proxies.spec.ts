import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations, type Db } from '#lib/server/db/index.js';
import { user } from '#lib/server/db/schema.js';
import type { ResolveNames } from './trusted-proxies.js';

const guarded = vi.hoisted(() => ({
	safeFetch: (...args: unknown[]): Promise<unknown> =>
		Promise.reject(new Error(`not asked (${args.length})`))
}));
vi.mock('#lib/server/notify/safe-fetch.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/notify/safe-fetch.js')>()),
	safeFetch: (...args: unknown[]) => guarded.safeFetch(...args)
}));

const { changeProxies } = await import('./site-front-actions.js');
const {
	ClientCaError,
	clientCa,
	cloudflareSeen,
	cloudflareTrusted,
	lookForCloudflare,
	provenProxies,
	proxySettings,
	proxyView,
	readClientCa,
	refreshCloudflareRanges,
	saveProxySettings,
	SOURCE_CAP,
	trustedRanges
} = await import('./trusted-proxies.js');
const { NameError } = await import('#lib/server/platform/names.js');

let db: Db;
beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db);
});
const v4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '1.2.0.0/16'];
const body = (ipv4: string[]) =>
	JSON.stringify({
		success: true,
		result: { ipv4_cidrs: ipv4, ipv6_cidrs: ['2400:cb00::/32', '2606:4700::/32'] }
	});
const reply = (ipv4: string[]) => () => Promise.resolve({ status: 200, text: body(ipv4) });

describe('trusted proxies', () => {
	// regression (audit 2026-12-23): Cloudflare's addresses were believed on every server, behind
	// Cloudflare or not, and anybody can send a request from them that names any visitor
	it('believes nobody until a name of the server is answered by Cloudflare, or the administrator says so', async () => {
		expect(proxySettings(db)).toEqual({ cloudflare: 'auto', ranges: [] });
		expect(trustedRanges(db)).toEqual([]);
		expect(cloudflareTrusted(db)).toBe(false);
		saveProxySettings({ cloudflare: true, ranges: [] }, db);
		expect(trustedRanges(db)).toContain('173.245.48.0/20');
		saveProxySettings({ cloudflare: false, ranges: ['10.0.0.5'] }, db);
		expect(trustedRanges(db)).toEqual(['10.0.0.5']);
		expect(await refreshCloudflareRanges(db, reply(v4))).toBe(false);
	});

	it('looks the names up: one behind Cloudflare makes it believed, none takes that back', async () => {
		const asked: string[] = [];
		const answers: Record<string, string[] | Error> = {
			'panel.example.com': ['203.0.113.7'],
			'shop.example.com': ['203.0.113.7', '104.16.5.9'],
			'six.example.com': ['2606:4700::6810:509']
		};
		const resolve = (host: string) => {
			asked.push(host);
			const a = answers[host] ?? new NameError(`cannot resolve ${host}`, false);
			return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
		};
		const names = ['panel.example.com', 'shop.example.com', '*.wild.example.com', 'gone.test'];
		expect(await lookForCloudflare(names, db, resolve)).toEqual({
			changed: true,
			unanswered: false
		});
		// a wildcard is no name to look up
		// a name with a star is asked for by a name below it
		expect(asked.sort()).toEqual([
			'gone.test',
			'panel.example.com',
			'shop.example.com',
			'www.wild.example.com'
		]);
		expect(cloudflareSeen(db)).toEqual(['shop.example.com']);
		expect(trustedRanges(db)).toContain('104.16.0.0/13');
		// nothing changed: nothing to load again
		expect((await lookForCloudflare(names, db, resolve)).changed).toBe(false);
		// an address of Cloudflare over IPv6 counts as well
		expect((await lookForCloudflare(['six.example.com'], db, resolve)).changed).toBe(false);
		expect(cloudflareSeen(db)).toEqual(['six.example.com']);
		// the name moved away from Cloudflare: its word counts no longer
		answers['six.example.com'] = ['198.51.100.4'];
		expect((await lookForCloudflare(['six.example.com'], db, resolve)).changed).toBe(true);
		expect(trustedRanges(db)).toEqual([]);
	});

	it('takes nothing back while the name it rested on got no answer', async () => {
		const answers: Record<string, string[] | Error> = {
			'shop.example.com': ['104.16.5.9'],
			'blog.example.com': ['203.0.113.7']
		};
		const resolve = (host: string) => {
			const a = answers[host];
			return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
		};
		const names = ['blog.example.com', 'shop.example.com'];
		expect((await lookForCloudflare(names, db, resolve)).changed).toBe(true);
		// its name servers are away: the other name answering says nothing about it
		answers['shop.example.com'] = new NameError('no name server answered', true);
		expect(await lookForCloudflare(names, db, resolve)).toEqual({
			changed: false,
			unanswered: true
		});
		expect(cloudflareSeen(db)).toEqual(['shop.example.com']);
		// a name that is gone for good is an answer
		answers['shop.example.com'] = new NameError('cannot resolve', false);
		expect(await lookForCloudflare(names, db, resolve)).toEqual({
			changed: true,
			unanswered: false
		});
		expect(cloudflareSeen(db)).toEqual([]);
		// a name that never was behind Cloudflare and does not answer holds nothing up
		answers['blog.example.com'] = new NameError('no name server answered', true);
		expect(await lookForCloudflare(names, db, resolve)).toEqual({
			changed: false,
			unanswered: true
		});
		expect(cloudflareTrusted(db)).toBe(false);
	});

	it('looks nothing up once the administrator chose, and a chosen "always" needs no name', async () => {
		const never = () => Promise.reject(new Error('not to be asked'));
		saveProxySettings({ cloudflare: true, ranges: [] }, db);
		expect((await lookForCloudflare(['shop.example.com'], db, never)).changed).toBe(false);
		expect(cloudflareTrusted(db)).toBe(true);
		saveProxySettings({ cloudflare: false, ranges: [] }, db);
		expect((await lookForCloudflare(['shop.example.com'], db, never)).changed).toBe(false);
		expect(cloudflareTrusted(db)).toBe(false);
	});

	// a stored "on" was written by every save of the other proxies: nobody chose it
	it('turns a stored "on" into "auto" on update and leaves a stored "off" as it is', () => {
		const [toAuto] = readFileSync('drizzle/0058_cloudflare_auto.sql', 'utf8').split(
			'--> statement-breakpoint'
		);
		saveProxySettings({ cloudflare: true, ranges: ['10.0.0.5'] }, db);
		db.$client.exec(toAuto);
		expect(proxySettings(db)).toEqual({ cloudflare: 'auto', ranges: ['10.0.0.5'] });
		saveProxySettings({ cloudflare: false, ranges: [] }, db);
		db.$client.exec(toAuto);
		expect(proxySettings(db)).toEqual({ cloudflare: false, ranges: [] });
	});

	// a site behind Cloudflare must not lose its visitors' addresses for the time of the update
	describe('across the update', () => {
		const AT = '2026-01-01T00:00:00.000Z';
		const update = () => db.$client.exec(readFileSync('drizzle/0058_cloudflare_auto.sql', 'utf8'));
		const account = () =>
			db
				.insert(user)
				.values({ username: 'admin', passwordHash: 'x', createdAt: AT, updatedAt: AT })
				.run();
		const away = () => Promise.reject(new NameError('no name server answered', true));

		it('a server in use goes on believing Cloudflare until its names were looked up', async () => {
			account();
			update();
			expect(proxyView(db)).toMatchObject({ mode: 'auto', trusted: true, assumed: true });
			expect(trustedRanges(db)).toContain('173.245.48.0/20');
			// the name servers are away: nothing is known, nothing is taken back
			expect(await lookForCloudflare(['shop.example.com'], db, away)).toEqual({
				changed: false,
				unanswered: true
			});
			expect(cloudflareTrusted(db)).toBe(true);
			// the first answer settles it: behind Cloudflare, it stays believed and says why
			const cf = () => Promise.resolve(['104.16.5.9']);
			expect((await lookForCloudflare(['shop.example.com'], db, cf)).changed).toBe(false);
			expect(proxyView(db)).toMatchObject({
				trusted: true,
				assumed: false,
				names: ['shop.example.com']
			});
		});

		it('and stops at the first look that finds no name behind it', async () => {
			account();
			update();
			const direct = () => Promise.resolve(['203.0.113.7']);
			expect((await lookForCloudflare(['shop.example.com'], db, direct)).changed).toBe(true);
			expect(proxyView(db)).toMatchObject({ trusted: false, assumed: false });
			expect(trustedRanges(db)).toEqual([]);
		});

		// review 2026-12-24: one name that answered from elsewhere took the trust back while the name
		// behind Cloudflare had only timed out; its address list then refused every visitor
		it('is not settled by a look in which a name stayed silent', async () => {
			account();
			update();
			const partly: ResolveNames = (host) =>
				host === 'a.example.com' ? Promise.resolve(['203.0.113.7']) : away();
			expect(await lookForCloudflare(['a.example.com', 'b.example.com'], db, partly)).toEqual({
				changed: false,
				unanswered: true
			});
			expect(proxyView(db)).toMatchObject({ trusted: true, assumed: true });
		});

		// review 2026-12-24: a name with a star was left out, so a server whose only site is one
		// had "no name" and stopped believing Cloudflare
		it('asks for a name below a name with a star', async () => {
			account();
			update();
			const asked: string[] = [];
			const cf: ResolveNames = (host) => (asked.push(host), Promise.resolve(['104.16.5.9']));
			expect((await lookForCloudflare(['*.example.com'], db, cf)).changed).toBe(false);
			expect(asked).toEqual(['www.example.com']);
			expect(proxyView(db)).toMatchObject({ trusted: true, names: ['www.example.com'] });
		});

		it('a server with no name at all has nothing behind Cloudflare', async () => {
			account();
			update();
			expect((await lookForCloudflare([], db, away)).changed).toBe(true);
			expect(cloudflareTrusted(db)).toBe(false);
		});

		it('a new server and one that had switched it off start without it', () => {
			update();
			expect(proxyView(db)).toMatchObject({ mode: 'auto', trusted: false, assumed: false });
			account();
			saveProxySettings({ cloudflare: false, ranges: [] }, db);
			update();
			expect(proxyView(db)).toMatchObject({ mode: 'off', trusted: false, assumed: false });
		});
	});

	it('shows the page what counts now and why', async () => {
		expect(proxyView(db)).toEqual({
			mode: 'auto',
			trusted: false,
			names: [],
			assumed: false,
			ranges: [],
			ca: null,
			caUnusable: false
		});
		await lookForCloudflare(['shop.example.com'], db, () => Promise.resolve(['104.16.5.9']));
		expect(proxyView(db)).toMatchObject({
			mode: 'auto',
			trusted: true,
			names: ['shop.example.com']
		});
		saveProxySettings({ cloudflare: false, ranges: ['10.0.0.5'] }, db);
		expect(proxyView(db)).toMatchObject({ mode: 'off', trusted: false, names: [] });
		saveProxySettings({ cloudflare: true, ranges: [] }, db);
		expect(proxyView(db)).toMatchObject({ mode: 'on', trusted: true, names: [] });
	});

	it('takes the current Cloudflare list, and keeps the one at hand on a bad answer', async () => {
		saveProxySettings({ cloudflare: true, ranges: ['10.0.0.5'] }, db);
		expect(trustedRanges(db)).toContain('104.16.0.0/13');
		expect(await refreshCloudflareRanges(db, reply(v4))).toBe(true);
		expect(trustedRanges(db)).toContain('1.2.0.0/16');
		expect(trustedRanges(db)).toContain('10.0.0.5');
		expect(await refreshCloudflareRanges(db, reply(v4))).toBe(false);
		const before = trustedRanges(db);
		// the whole internet, an empty list and a broken server change nothing
		expect(await refreshCloudflareRanges(db, reply([...v4, '0.0.0.0/0']))).toBe(false);
		expect(await refreshCloudflareRanges(db, reply([]))).toBe(false);
		expect(
			await refreshCloudflareRanges(db, () => Promise.resolve({ status: 500, text: '' }))
		).toBe(false);
		// an answer that was cut at the bound is no list, however well it begins
		expect(
			await refreshCloudflareRanges(db, () =>
				Promise.resolve({ status: 200, text: body(v4), truncated: true })
			)
		).toBe(false);
		expect(trustedRanges(db)).toEqual(before);
	});

	// audit 2026-12-23: the one request of the panel outside the guarded client; it followed
	// redirects and read an answer of any size
	it('asks Cloudflare through the guarded client: that host only, no redirect, a bounded answer', async () => {
		saveProxySettings({ cloudflare: true, ranges: [] }, db);
		const asked: unknown[][] = [];
		guarded.safeFetch = (...args: unknown[]) => {
			asked.push(args);
			return Promise.resolve({ status: 200, headers: new Headers(), text: body(v4) });
		};
		expect(await refreshCloudflareRanges(db)).toBe(true);
		expect(asked).toEqual([
			[
				'https://api.cloudflare.com/client/v4/ips',
				{ method: 'GET', timeoutMs: 15_000, maxBytes: SOURCE_CAP },
				{ hostSuffixes: ['api.cloudflare.com'] }
			]
		]);
		// a redirect is refused by the client (it throws): the list at hand stays
		const before = trustedRanges(db);
		guarded.safeFetch = () =>
			Promise.reject(new Error('redirect to https://elsewhere.test/ refused'));
		expect(await refreshCloudflareRanges(db)).toBe(false);
		expect(trustedRanges(db)).toEqual(before);
	});

	// review: a change of the trusted proxies started from the settings it read before its turn and
	// put the whole old settings back when Caddy refused, undoing another change made meanwhile
	it('changes in turn, and a refused change takes back only its own', async () => {
		saveProxySettings({ cloudflare: true, ranges: [] }, db);
		let refuse: (e: Error) => void = () => {};
		const refused = changeProxies(
			(now) => ({ ...now, cloudflare: false }),
			() => new Promise((_ok, no: (e: Error) => void) => (refuse = no)),
			db
		);
		const ranges = changeProxies(
			(now) => ({ ...now, ranges: ['10.0.0.5'] }),
			() => Promise.resolve(),
			db
		);
		await Promise.resolve();
		refuse(new Error('caddy says no'));
		await expect(refused).rejects.toThrow();
		await ranges;
		// the second started from what the first left (taken back), and is kept
		expect(proxySettings(db)).toEqual({ cloudflare: true, ranges: ['10.0.0.5'] });
	});
});

// audit 2026-12-23: an address of Cloudflare says the request came through Cloudflare, not through
// whose account; with "Authenticated Origin Pulls" Cloudflare shows a certificate as well
describe('the certificate asked of Cloudflare', () => {
	// throw-away authorities made on the spot
	const dir = mkdtempSync(join(tmpdir(), 'atc-ca-'));
	const openssl = (...args: string[]) =>
		execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
	const file = (name: string) => readFileSync(join(dir, name), 'utf8');
	const EC = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
	let ca: string;
	let caKey: string;
	let leaf: string;
	let short: string;
	beforeAll(() => {
		openssl(
			...['req', '-x509', ...EC, '-days', '400', '-subj', '/O=Test/CN=origin-pull.test'],
			...['-addext', 'basicConstraints=critical,CA:TRUE'],
			...['-keyout', 'ca.key', '-out', 'ca.crt']
		);
		openssl(
			...['req', '-x509', ...EC, '-days', '30', '-subj', '/CN=client', '-CA', 'ca.crt'],
			...['-CAkey', 'ca.key', '-addext', 'basicConstraints=critical,CA:FALSE'],
			...['-keyout', 'leaf.key', '-out', 'leaf.crt']
		);
		openssl(
			...['req', '-x509', ...EC, '-days', '2', '-subj', '/CN=short.test'],
			...['-addext', 'basicConstraints=critical,CA:TRUE'],
			...['-keyout', 'short.key', '-out', 'short.crt']
		);
		ca = file('ca.crt');
		caKey = file('ca.key');
		leaf = file('leaf.crt');
		short = file('short.crt');
	});
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	const problem = (text: string, now?: Date): string => {
		try {
			readClientCa(text, now);
			return 'accepted';
		} catch (e) {
			if (!(e instanceof ClientCaError)) throw e;
			return e.problem;
		}
	};

	it('reads the pasted authorities, with whatever stands around them', () => {
		const read = readClientCa(`some note\n${ca}\n${short}`);
		expect(read.subject).toBe('origin-pull.test');
		expect(read.ders).toHaveLength(2);
		// what Caddy takes: the DER of each, base64
		expect(read.ders[0]).toBe(
			ca.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '')
		);
		expect(read.pem).toContain('-----BEGIN CERTIFICATE-----');
		expect(read.pem).not.toContain('some note');
		// the first of them to end says how long the whole is good for
		expect(Date.parse(read.notAfter)).toBeLessThan(Date.now() + 3 * 86_400_000);
	});

	it('says what is wrong with a paste that cannot be used', () => {
		expect(problem('nothing of the kind')).toBe('none');
		expect(problem(caKey)).toBe('key');
		expect(problem(`${ca}\n${caKey}`)).toBe('key');
		expect(problem('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----')).toBe('invalid');
		// a certificate that signs nothing: whoever was let in by it could be anybody
		expect(problem(leaf)).toBe('not_ca');
		expect(problem(short, new Date(Date.now() + 5 * 86_400_000))).toBe('expired');
		expect(problem(Array.from({ length: 9 }, () => ca).join('\n'))).toBe('many');
	});

	it('asks it of connections from the addresses of Cloudflare, also while its word does not count', () => {
		expect(provenProxies(db)).toBeNull();
		saveProxySettings({ cloudflare: false, ranges: [], clientCa: readClientCa(ca).pem }, db);
		const proven = provenProxies(db)!;
		expect(proven.ranges).toContain('173.245.48.0/20');
		expect(proven.cas).toEqual(readClientCa(ca).ders);
		expect(proxyView(db)).toMatchObject({
			ca: { subject: 'origin-pull.test' },
			caUnusable: false
		});
		// and its list is kept current for that
		return expect(refreshCloudflareRanges(db, reply(v4))).resolves.toBe(true);
	});

	it('asks nothing once the stored authority is out of date, and says so', () => {
		saveProxySettings({ cloudflare: true, ranges: [], clientCa: readClientCa(short).pem }, db);
		const later = new Date(Date.now() + 5 * 86_400_000);
		expect(clientCa(db)).not.toBeNull();
		expect(clientCa(db, later)).toBeNull();
		saveProxySettings({ cloudflare: true, ranges: [], clientCa: 'not a certificate' }, db);
		expect(provenProxies(db)).toBeNull();
		expect(proxyView(db)).toMatchObject({ ca: null, caUnusable: true });
	});
});
