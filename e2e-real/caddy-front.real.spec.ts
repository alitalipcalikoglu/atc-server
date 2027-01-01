// The generated configuration in a Caddy of its own (own ports, own admin socket, own data folder):
// what the rules promise is asked of the real server, not read out of the JSON.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FILTER_BIN, needs } from './lib.ts';
import { clearVisits, readFindings, readVisits } from '../agent/src/ops/caddy-access.ts';
import { generateCaddyConfig } from '#lib/server/caddy/config.js';
import { siteRulesSchema, siteSchema, type Site } from '#lib/server/caddy/site-schema.js';

const dir = mkdtempSync(join(tmpdir(), 'atc-caddy-'));
const HTTP = 18_080;
const HTTPS = 18_443;
let caddy: ChildProcess | undefined;
/** What the running Caddy wrote to its journal. */
let log = '';
const servers: http.Server[] = [];

/** Answers with what it was asked: the path and the headers that name the visitor. */
const echo = (name: string) => (req: http.IncomingMessage, res: http.ServerResponse) => {
	res.setHeader('content-type', 'application/json');
	res.end(
		JSON.stringify({
			name,
			url: req.url,
			host: req.headers.host,
			xff: req.headers['x-forwarded-for'],
			proto: req.headers['x-forwarded-proto'],
			key: req.headers['x_api_key'],
			other: req.headers['x_other']
		})
	);
};
async function listen(server: http.Server): Promise<number> {
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	servers.push(server);
	return (server.address() as AddressInfo).port;
}

type Answer = { status: number; body: Record<string, string> };
const ask = (host: string, path: string, headers: Record<string, string> = {}): Promise<Answer> =>
	new Promise((resolve, reject) => {
		http
			.get({ host: '127.0.0.1', port: HTTP, path, headers: { host, ...headers } }, (res) => {
				let text = '';
				res.on('data', (c: Buffer) => (text += c.toString()));
				res.on('end', () =>
					resolve({
						status: res.statusCode ?? 0,
						body: (text.startsWith('{') ? JSON.parse(text) : {}) as Record<string, string>
					})
				);
			})
			.on('error', reject);
	});

/** The whole answer: status, headers and text. */
const raw = (
	host: string,
	path: string,
	headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> =>
	new Promise((resolve, reject) => {
		http
			.get({ host: '127.0.0.1', port: HTTP, path, headers: { host, ...headers } }, (res) => {
				let text = '';
				res.on('data', (c: Buffer) => (text += c.toString()));
				res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
			})
			.on('error', reject);
	});

/** Runs Caddy with the sites and waits for its port. */
async function serve(
	sites: Partial<Site>[],
	opts: Parameters<typeof generateCaddyConfig>[3] & {
		port: number;
		/** The panel's own address and socket. */
		domain?: string;
		socket?: string;
		passwordKey?: string;
		bin?: string;
		/** Into the Caddy that runs, as the panel does it. */
		reload?: boolean;
	}
): Promise<void> {
	const config = generateCaddyConfig(
		{
			domain: opts.domain ?? null,
			socket: opts.socket,
			port: opts.port,
			tls: false,
			proxyToken: 'tok',
			passwordKey: opts.passwordKey ?? null
		},
		sites.map((s) => siteSchema.parse(s)),
		[{ certificate: join(dir, 'own.crt'), key: join(dir, 'own.key') }],
		opts
	) as {
		admin: unknown;
		logging?: { logs: Record<string, { writer?: { filename: string } }> };
		storage?: unknown;
		apps: {
			http: { http_port?: number; https_port?: number; servers: { atc: { listen: string[] } } };
		};
	};
	const admin = `unix/${join(dir, 'admin.sock')}`;
	config.admin = { listen: admin };
	config.storage = { module: 'file_system', root: join(dir, 'data') };
	// the files of the sites in the folder of the test, the rest of the logs left out
	const logs = Object.entries(config.logging?.logs ?? {}).filter(([name]) => name !== 'admin');
	for (const [, log] of logs)
		if (log.writer) log.writer.filename = join(dir, basename(log.writer.filename));
	config.logging = { logs: Object.fromEntries(logs) };
	config.apps.http.http_port = HTTP;
	config.apps.http.https_port = HTTPS;
	const atc = config.apps.http.servers.atc;
	atc.listen = atc.listen.map((l) => (l === ':443' ? `127.0.0.1:${HTTPS}` : `127.0.0.1:${HTTP}`));
	writeFileSync(join(dir, 'caddy.json'), JSON.stringify(config));
	const env = { ...process.env, HOME: dir, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir };
	if (opts.reload) {
		const to = ['--config', join(dir, 'caddy.json'), '--address', admin];
		execFileSync(opts.bin ?? 'caddy', ['reload', ...to], { env, stdio: 'ignore' });
		return;
	}
	// (one that could not start has no exit to wait for)
	const before = caddy;
	if (before?.pid && before.exitCode === null) {
		const ended = new Promise((r) => before.once('exit', r));
		before.kill();
		await ended;
	}
	log = '';
	caddy = spawn(opts.bin ?? 'caddy', ['run', '--config', join(dir, 'caddy.json')], {
		env,
		stdio: ['ignore', 'ignore', 'pipe']
	});
	caddy.stderr?.on('data', (c: Buffer) => (log += c.toString()));
	let missing: Error | undefined;
	caddy.once('error', (e) => (missing = e));
	for (let i = 0; i < 100; i++) {
		if (missing) throw missing;
		if (caddy.exitCode !== null) throw new Error(`caddy ended: ${log.slice(-2000)}`);
		if (
			await ask('x', '/').then(
				() => true,
				() => false
			)
		)
			return;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(`caddy does not answer: ${log.slice(-2000)}`);
}

let main: number;
let api: number;
let secure: number;
beforeAll(async () => {
	execFileSync(
		'openssl',
		[
			...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
			...['-days', '5', '-subj', '/CN=own', '-addext', 'subjectAltName=DNS:own.test'],
			...['-keyout', 'own.key', '-out', 'own.crt']
		],
		{ cwd: dir, stdio: 'ignore' }
	);
	main = await listen(http.createServer(echo('main')));
	api = await listen(http.createServer(echo('api')));
	secure = await listen(
		https.createServer(
			{ key: readFileSync(join(dir, 'own.key')), cert: readFileSync(join(dir, 'own.crt')) },
			echo('secure')
		)
	);
});
afterAll(() => {
	caddy?.kill();
	for (const s of servers) s.close();
	rmSync(dir, { recursive: true, force: true });
});

const site = (o: Partial<Site>): Partial<Site> => ({
	id: 'a',
	domains: ['a.test'],
	kind: 'proxy',
	upstream: `127.0.0.1:${main}`,
	tls: 'none',
	...o
});

describe('the generated Caddy configuration', () => {
	it('sends paths elsewhere and reaches an https server on the local network', async () => {
		await serve(
			[
				site({
					paths: [
						{ path: '/api', strip: true, upstream: `127.0.0.1:${api}` },
						{ path: '/api/v2', strip: false, upstream: `https://127.0.0.1:${secure}` },
						{ path: '/gone', strip: false }
					]
				})
			],
			{ port: main }
		);
		expect((await ask('a.test', '/x?q=1')).body).toMatchObject({ name: 'main', url: '/x?q=1' });
		expect((await ask('a.test', '/api/users?q=1')).body).toMatchObject({
			name: 'api',
			url: '/users?q=1'
		});
		expect((await ask('a.test', '/api')).body).toMatchObject({ name: 'api', url: '/' });
		expect((await ask('a.test', '/api/v2/x')).body).toMatchObject({
			name: 'secure',
			url: '/api/v2/x',
			host: 'a.test'
		});
		// a path that only begins the same is the site's own
		expect((await ask('a.test', '/apiary')).body.name).toBe('main');
		expect((await ask('a.test', '/gone/x')).status).toBe(503);
	});

	it('takes the visitor from a forwarded address only when the proxy is trusted', async () => {
		const spoof = { 'x-forwarded-for': '198.51.100.7', 'x-forwarded-proto': 'https' };
		await serve([site({})], { port: main });
		expect((await ask('a.test', '/', spoof)).body).toMatchObject({
			xff: '127.0.0.1',
			proto: 'http'
		});

		await serve([site({})], { port: main, trusted: ['127.0.0.0/8'] });
		expect((await ask('a.test', '/', spoof)).body).toMatchObject({
			xff: '198.51.100.7',
			proto: 'https'
		});
		// the panel's own route too, or its login limits would see one address for everyone
		expect((await ask('panel', '/', spoof)).body.xff).toBe('198.51.100.7');
		// what the visitor wrote before the proxy added the real address is not believed
		expect(
			(await ask('a.test', '/', { 'x-forwarded-for': '10.9.9.9, 198.51.100.7' })).body.xff
		).toBe('198.51.100.7');
		expect((await ask('a.test', '/')).body).toMatchObject({ xff: '127.0.0.1', proto: 'http' });

		// trusted proxies that are not this one: nothing changes
		await serve([site({})], { port: main, trusted: ['203.0.113.0/24'] });
		expect((await ask('a.test', '/', spoof)).body).toMatchObject({
			xff: '127.0.0.1',
			proto: 'http'
		});
	});

	it('an address list lets the visitor behind a trusted proxy in, and nobody else', async () => {
		const rules = siteSchema.shape.rules.parse({ allow: ['198.51.100.7'] });
		await serve([site({ rules })], { port: main, trusted: ['127.0.0.0/8'] });
		expect((await ask('a.test', '/', { 'x-forwarded-for': '198.51.100.7' })).status).toBe(200);
		expect((await ask('a.test', '/', { 'x-forwarded-for': '198.51.100.8' })).status).toBe(403);
		expect((await ask('a.test', '/')).status).toBe(403);
	});

	// regression: a request the visitor cut was in the journal with all its headers: the panel's own
	// token, and the key a caller had sent
	it('writes a cut request to the journal without its headers and its query', async () => {
		const slow = await listen(
			http.createServer((req, res) => {
				// (`serve` asks for `/` until it is answered)
				if (!req.url?.startsWith('/stream')) return void res.end();
				res.writeHead(200, { 'content-type': 'text/event-stream' });
				res.write('data: 1\n\n');
			})
		);
		await serve([site({ upstream: `127.0.0.1:${slow}` })], { port: slow });
		for (const host of ['a.test', 'panel'])
			await new Promise<void>((done, reject) => {
				const req = http.get(
					{
						host: '127.0.0.1',
						port: HTTP,
						path: '/stream?anything=in-the-query',
						headers: { host, 'x-gitlab-token': 'in-a-header' }
					},
					(res) =>
						res.once('data', () => {
							res.on('error', () => {});
							req.destroy();
							done();
						})
				);
				req.on('error', reject);
			});
		const cut = () =>
			log.split('\n').filter((l) => l.includes('aborting with incomplete response'));
		await vi.waitFor(() => expect(cut()).toHaveLength(2), 5000);
		for (const line of cut())
			expect(JSON.parse(line)).toMatchObject({ request: { uri: '/stream', method: 'GET' } });
		expect(log).not.toMatch(/x-atc-proxy|in-a-header|in-the-query/i);
	});

	// regression: the site of a new app stood open to whoever came before its owner
	it('lets only the browser with the link into a site that is not open yet', async () => {
		const gate = 'k'.repeat(24);
		const rules = (ms: number) => {
			const gateUntil = new Date(Date.now() + ms).toISOString();
			return siteRulesSchema.parse({ https: false, gate, gateUntil });
		};
		await serve([site({ rules: rules(60_000) })], { port: main });
		const shut = await raw('a.test', '/');
		expect(shut.status).toBe(403);
		expect(shut.text).toContain('Bu site henüz açılmadı');
		for (const path of ['/.atc-open', '/.atc-open?key=wrong', `/x?key=${gate}`])
			expect((await raw('a.test', path)).status, path).toBe(403);
		const came = await raw('a.test', `/.atc-open?key=${gate}`);
		expect([came.status, came.headers.location]).toEqual([302, '/']);
		const cookie = came.headers['set-cookie']?.[0]?.split(';')[0] ?? '';
		expect((await ask('a.test', '/x', { cookie: `a=1; ${cookie}` })).body).toMatchObject({
			name: 'main',
			url: '/x'
		});
		for (const wrong of ['atc_gate=other', `${cookie}x`, `x${cookie}`])
			expect((await raw('a.test', '/', { cookie: wrong })).status, wrong).toBe(403);
		// regression: link and cookie were good for ever. They end by themselves, without a new config
		await serve([site({ rules: rules(3_000) })], { port: main });
		expect((await raw('a.test', '/x', { cookie })).status).toBe(200);
		await new Promise((r) => setTimeout(r, 4_000));
		expect((await raw('a.test', '/x', { cookie })).status).toBe(403);
		expect((await raw('a.test', `/.atc-open?key=${gate}`)).status).toBe(403);
	});

	it('serves the certificate the owner brought, and orders none', async () => {
		await serve([site({ domains: ['own.test'], tls: 'auto' })], {
			port: main,
			uploaded: (d) => d === 'own.test'
		});
		const cert = await new Promise<{ subject: string; body: string }>((resolve, reject) => {
			https
				.get(
					{
						host: '127.0.0.1',
						port: HTTPS,
						path: '/',
						servername: 'own.test',
						headers: { host: 'own.test' },
						rejectUnauthorized: false
					},
					(res) => {
						const subject = String((res.socket as TLSSocket).getPeerCertificate().subject.CN);
						let body = '';
						res.on('data', (c: Buffer) => (body += c.toString()));
						res.on('end', () => resolve({ subject, body }));
					}
				)
				.on('error', reject);
		});
		expect(cert.subject).toBe('own');
		expect(JSON.parse(cert.body)).toMatchObject({ name: 'main', proto: 'https' });
	});

	// regression: the 503 of a site that is off was only there over plain HTTP; over HTTPS the
	// connection itself failed
	it('says 503 over HTTPS for a site that is off while a certificate of it is good', async () => {
		const held = join(dir, 'data/certificates/acme-v02.api.letsencrypt.org-directory/held.test');
		mkdirSync(held, { recursive: true });
		execFileSync(
			'openssl',
			[
				...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
				...['-days', '90', '-subj', '/CN=held', '-addext', 'subjectAltName=DNS:held.test'],
				...['-keyout', 'held.test.key', '-out', 'held.test.crt']
			],
			{ cwd: held, stdio: 'ignore' }
		);
		writeFileSync(join(held, 'held.test.json'), '{"sans":["held.test"],"issuer_data":{}}');
		await serve(
			[site({ domains: ['own.test', 'held.test', 'none.test'], tls: 'auto', enabled: false })],
			{ port: main, uploaded: (d) => d === 'own.test', held: (d) => d === 'held.test' }
		);
		const over = (host: string): Promise<[number | undefined, string]> =>
			new Promise((resolve, reject) => {
				https
					.get(
						{
							...{ host: '127.0.0.1', port: HTTPS, path: '/', servername: host },
							...{ headers: { host }, rejectUnauthorized: false }
						},
						(res) => {
							const { subject } = (res.socket as TLSSocket).getPeerCertificate();
							res.resume();
							resolve([res.statusCode, String(subject.CN)]);
						}
					)
					.on('error', reject);
			});
		expect(await over('own.test')).toEqual([503, 'own']);
		await vi.waitFor(async () => expect(await over('held.test')).toEqual([503, 'held']), 5000);
		// without one it stays as it was, and none is ordered
		await expect(over('none.test')).rejects.toThrow();
		expect(log).not.toMatch(/"(?:obtaining|renewing) certificate"/);
	});

	it('answers a whole name before a wildcard, 503 for a site that is off, an error for a target that is away, and passes a named header on', async () => {
		await serve(
			[
				site({ id: 'wild', domains: ['*.w.test'] }),
				site({ id: 'whole', domains: ['api.w.test'], upstream: `127.0.0.1:${api}` }),
				site({ id: 'off', domains: ['off.test'], enabled: false }),
				site({ id: 'gone', domains: ['gone.test'], upstream: '10.255.255.1:9' })
			],
			{ port: main, headers: ['x_api_key'] }
		);
		expect((await ask('api.w.test', '/')).body.name).toBe('api');
		expect((await ask('other.w.test', '/')).body.name).toBe('main');
		expect((await ask('off.test', '/')).status).toBe(503);
		const named = await ask('api.w.test', '/', { x_api_key: 'k', x_other: 'o' });
		expect(named.body.key).toBe('k');
		expect(named.body.other).toBeUndefined();
		expect([502, 504]).toContain((await ask('gone.test', '/')).status);
	}, 60_000);

	// regression: these rules were only compared as objects; Caddy was never asked
	it('every rule of a site at once: header, password, redirect, canonical name, maintenance, VPN only', async () => {
		// the panel checks the password (site-password.ts); here a stand-in that knows one answer
		const basic = { authorization: `Basic ${Buffer.from('ziyaret:gizli').toString('base64')}` };
		const asked: http.IncomingHttpHeaders[] = [];
		const panel = await listen(
			http.createServer((req, res) => {
				asked.push(req.headers);
				res.statusCode = req.headers.authorization === basic.authorization ? 204 : 401;
				res.end();
			})
		);
		const hash = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA';
		const rules = (o: Record<string, unknown>) => siteRulesSchema.parse({ https: false, ...o });
		await serve(
			[
				site({
					id: 'full',
					domains: ['r.test', 'www.r.test'],
					rules: rules({
						canonical: 'www',
						headers: [{ name: 'X-Frame-Options', value: 'DENY' }],
						redirects: [{ from: '/old', to: '/new', status: 301 }],
						auth: { user: 'ziyaret', hash }
					})
				}),
				site({
					id: 'shut',
					domains: ['m.test'],
					rules: rules({ maintenance: { on: true, message: 'Bakımdayız, birazdan döneriz' } })
				}),
				site({ id: 'inner', domains: ['v.test'], vpn: ['10.9.0.2'] })
			],
			{ port: panel, passwordKey: 'k'.repeat(44) }
		);
		// the bare name goes to the www one before anything else is asked
		const bare = await raw('r.test', '/x');
		expect(bare.status).toBeGreaterThanOrEqual(301);
		expect(bare.headers.location).toMatch(/\/\/www\.r\.test\/x$/);
		expect((await raw('www.r.test', '/')).status).toBe(401);
		const wrong = { authorization: `Basic ${Buffer.from('ziyaret:yanlis').toString('base64')}` };
		expect((await raw('www.r.test', '/', { ...wrong, cookie: 'oturum=1' })).status).toBe(401);
		// the question to the panel carries the rule and the token, and nothing else of the visitor
		expect(asked.at(-1)?.cookie).toBeUndefined();
		expect(Object.keys(asked.at(-1) ?? {}).some((h) => /rule/i.test(h))).toBe(true);
		const inside = await raw('www.r.test', '/', basic);
		expect(inside.status).toBe(200);
		expect(inside.headers['x-frame-options']).toBe('DENY');
		expect(JSON.parse(inside.text)).toMatchObject({ name: 'main' });
		const moved = await raw('www.r.test', '/old', basic);
		expect(moved.status).toBe(301);
		expect(moved.headers.location).toBe('/new');
		const shut = await raw('m.test', '/');
		expect(shut.status).toBe(503);
		expect(shut.text).toContain('Bakımdayız, birazdan döneriz');
		// asked from an address that is not one of the VPN's
		expect((await raw('v.test', '/')).status).toBe(403);
	}, 60_000);

	// docs/research/caddy.md: a stream is passed on as it is written, and a large body arrives whole
	// regression: `/about` was not found where a site builder had written about.html, and a page that
	// is not there showed nothing although the site has a page for that
	it('writes the visits of each site to a file of its own, without what lets somebody in', async () => {
		const port = await listen(http.createServer(echo('app')));
		const proxied = { kind: 'proxy' as const, upstream: `127.0.0.1:${port}`, tls: 'none' as const };
		await serve(
			[
				{ id: 'log', domains: ['log.test'], ...proxied },
				// a name that starts like the other's, under a wildcard that keeps no log
				{ id: 'log-two', domains: ['two.quiet.test'], ...proxied },
				{
					id: 'quiet',
					domains: ['*.quiet.test'],
					...proxied,
					rules: siteRulesSchema.parse({ log: false })
				}
			],
			{ port }
		);
		await ask('log.test', '/a?token=secret-value&page=2', {
			'user-agent': 'Browser/1',
			referer: 'https://log.test/reset?token=secret-value&page=1',
			'x-api-key': 'secret-value',
			cookie: 'secret-value'
		});
		await ask('LOG.test:18080', '/b');
		await ask('two.quiet.test', '/c');
		await ask('other.quiet.test', '/quiet');
		await ask('nobody.test', '/nobody');
		await new Promise((r) => setTimeout(r, 300));
		const of = async (id: string) =>
			(await readVisits(id, { limit: 10 }, { dir })).rows.map((r) => r.uri);
		expect(await of('log')).toEqual(['/b', '/a?page=2&token=REDACTED']);
		expect((await readVisits('log', { limit: 10 }, { dir })).rows[1]).toMatchObject({
			status: 200,
			host: 'log.test',
			agent: 'Browser/1',
			referer: 'https://log.test/reset?page=1&token=REDACTED'
		});
		expect(await of('log-two')).toEqual(['/c']);
		const text = (name: string) => readFileSync(join(dir, name), 'utf8');
		expect(text('site-log.log')).not.toContain('secret-value');
		expect(text('access.log')).toContain('/nobody');
		expect(text('access.log')).not.toMatch(/\/quiet|\/a\?|"\/c"/);
		// emptied under Caddy: it goes on writing from the start of the file
		await clearVisits('log', false, dir);
		await ask('log.test', '/after');
		await new Promise((r) => setTimeout(r, 300));
		expect(await of('log')).toEqual(['/after']);
		expect(text('site-log.log')[0]).toBe('{');
	});

	it('serves the files of a static site the way site builders write them', async () => {
		const root = join(dir, 'files');
		for (const [name, text] of Object.entries({
			'index.html': 'home',
			'about.html': 'about',
			'a b.html': 'space',
			'404.html': 'own 404',
			'blog/index.html': 'blog',
			'docs/x.txt': 'x',
			'.env': 'secret',
			'both.html': 'both page',
			'both/index.html': 'both folder'
		})) {
			mkdirSync(dirname(join(root, name)), { recursive: true });
			writeFileSync(join(root, name), text);
		}
		const plain = join(dir, 'plain');
		mkdirSync(plain, { recursive: true });
		const redirects = [
			{ from: '/old/*', to: '/new/*', status: 301 },
			{ from: '/gone/*', to: '/*', status: 301 }
		];
		await serve(
			[
				site({
					id: 'w',
					domains: ['w.test'],
					kind: 'static',
					root,
					rules: siteRulesSchema.parse({ https: false, redirects })
				}),
				site({ id: 'p', domains: ['p.test'], kind: 'static', root: plain }),
				site({ id: 's', domains: ['spa.test'], kind: 'static', root, spa: true })
			],
			{ port: 1 }
		);
		const got = async (path: string, host = 'w.test') => {
			const r = await raw(host, path);
			return [r.status, r.headers.location ?? r.text];
		};
		expect(await got('/')).toEqual([200, 'home']);
		expect(await got('/about')).toEqual([200, 'about']);
		expect(await got('/about?x=1')).toEqual([200, 'about']);
		expect(await got('/a%20b')).toEqual([200, 'space']);
		expect((await got('/blog'))[0]).toBe(308);
		expect(await got('/blog/')).toEqual([200, 'blog']);
		expect(await got('/both')).toEqual([200, 'both page']);
		expect(await got('/both/')).toEqual([200, 'both folder']);
		expect(await got('/docs/x.txt')).toEqual([200, 'x']);
		for (const none of ['/none', '/docs/', '/blog/none', '/404x'])
			expect(await got(none), none).toEqual([404, 'own 404']);
		expect(await got('/.env')).toEqual([404, '']);
		expect(await got('/none', 'p.test')).toEqual([404, '']);
		expect(await got('/any/where', 'spa.test')).toEqual([200, 'home']);
		expect(await got('/old/a/b')).toEqual([301, '/new/a/b']);
		expect(await got('/old//elsewhere.test')).toEqual([301, '/new/elsewhere.test']);
		// read as a browser does, which drops tabs: the visitor stays on this server
		for (const way of ['/', '%2F', '%5C', '%09/', '%09%2F', '/%09/', '%20/', '%0D/', '%0A/']) {
			const [status, to] = await got(`/gone/${way}elsewhere.test`);
			const host = status === 301 ? new URL(String(to), 'http://w.test').host : 'w.test';
			expect(host, way).toBe('w.test');
		}
	});

	it('passes a stream on line by line and a large upload whole', async () => {
		const slow = await listen(
			http.createServer((req, res) => {
				if (req.method === 'POST') {
					let bytes = 0;
					req.on('data', (c: Buffer) => (bytes += c.length));
					req.on('end', () => res.end(JSON.stringify({ bytes })));
					return;
				}
				res.writeHead(200, { 'content-type': 'text/event-stream' });
				res.write('data: first\n\n');
				setTimeout(() => res.end('data: last\n\n'), 1500);
			})
		);
		await serve([site({ id: 's', domains: ['s.test'], upstream: `127.0.0.1:${slow}` })], {
			port: main
		});
		const firstAfter = await new Promise<number>((resolve, reject) => {
			const t0 = Date.now();
			http
				.get({ host: '127.0.0.1', port: HTTP, path: '/', headers: { host: 's.test' } }, (res) => {
					res.once('data', () => resolve(Date.now() - t0));
					res.resume();
				})
				.on('error', reject);
		});
		// the first event comes when it is written, not with the end of the answer 1.5 s later
		expect(firstAfter).toBeLessThan(1000);
		const size = 64 * 1024 * 1024;
		const sent = await new Promise<string>((resolve, reject) => {
			const req = http.request(
				{
					host: '127.0.0.1',
					port: HTTP,
					path: '/',
					method: 'POST',
					headers: { host: 's.test', 'content-length': size }
				},
				(res) => {
					let text = '';
					res.on('data', (c: Buffer) => (text += c.toString()));
					res.on('end', () => resolve(text));
				}
			);
			req.on('error', reject);
			const piece = Buffer.alloc(1024 * 1024, 1);
			let left = size / piece.length;
			const more = (): void => {
				while (left > 0) {
					left--;
					if (!req.write(piece)) return void req.once('drain', more);
				}
				req.end();
			};
			more();
		});
		expect(JSON.parse(sent)).toEqual({ bytes: size });
	}, 60_000);
});

// the panel's own build of Caddy (scripts/caddy-build.sh)
describe.skipIf(!needs(FILTER_BIN !== null, 'the Caddy of ATC_CADDY_FILTER is not there'))(
	'the request limit and the web application firewall',
	() => {
		const bin = FILTER_BIN ?? '';
		const attack = "/?id=1'%20UNION%20SELECT%20password%20FROM%20users--";
		const rules = (o: Record<string, unknown>) => siteRulesSchema.parse({ https: false, ...o });
		const post = (host: string, type: string | null, body: Buffer, method = 'POST') =>
			new Promise<number>((resolve, reject) => {
				const req = http.request(
					{
						...{ host: '127.0.0.1', port: HTTP, path: '/form', method },
						headers: {
							host,
							'content-length': body.length,
							...(type ? { 'content-type': type } : {})
						}
					},
					(res) => {
						res.resume();
						res.on('end', () => resolve(res.statusCode ?? 0));
					}
				);
				req.on('error', reject);
				req.end(body);
			});

		it('answers 429 past the limit of a path, for that visitor alone', async () => {
			const limits = [
				{ path: '/login', events: 3, seconds: 60 },
				{ path: '*', events: 8, seconds: 60 }
			];
			await serve([site({ rules: rules({ limits }) }), site({ id: 'b', domains: ['b.test'] })], {
				...{ port: main, filter: true, masks: true, bin },
				trusted: ['127.0.0.0/8']
			});
			const from = (ip: string, path: string, host = 'a.test') =>
				raw(host, path, { 'x-forwarded-for': ip });
			for (let i = 0; i < 3; i++) expect((await from('198.51.100.7', '/login')).status).toBe(200);
			const over = await from('198.51.100.7', '/login');
			expect(over.status).toBe(429);
			expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
			expect(over.text).toContain('Çok fazla istek');
			expect((await from('198.51.100.7', '/')).status).toBe(200);
			expect((await from('198.51.100.8', '/login')).status).toBe(200);
			// the line of the whole site counted the requests of the path too
			const rest = [];
			for (let i = 0; i < 8; i++) rest.push((await from('198.51.100.7', '/')).status);
			expect(rest.at(-1)).toBe(429);
			expect((await from('198.51.100.7', '/', 'b.test')).status).toBe(200);
		});

		// regression: over a reload Caddy keeps a firewall whose text did not change, and with it the
		// log it was made for: it went on quoting visitors although the new config had said not to
		it('stops quoting visitors with the load that says so, without a restart', async () => {
			const sites = [site({ rules: rules({ waf: { mode: 'block', skip: [], open: [] } }) })];
			const asked = (word: string) =>
				raw('a.test', `/?id=1%27%20UNION%20SELECT%20${word}%20FROM%20users--`);
			const written = () => readFileSync(join(dir, 'waf.log'), 'utf8');
			await serve(sites, { port: main, filter: true, masks: false, bin });
			expect((await asked('eski')).status).toBe(403);
			await vi.waitFor(() => expect(written()).toContain('eski'), 5000);
			await serve(sites, { port: main, filter: true, masks: true, bin, reload: true });
			const before = written().length;
			expect((await asked('yeni')).status).toBe(403);
			await vi.waitFor(() => expect(written().slice(before)).toContain('949110'), 5000);
			expect(written()).not.toContain('yeni');
			rmSync(join(dir, 'waf.log'));
		});

		it('refuses an attack or only writes it down, and lets ordinary use through', async () => {
			const waf = (mode: string, skip: number[] = [], open: string[] = []) =>
				rules({ waf: { mode, skip, open } });
			await serve(
				[
					site({ rules: waf('block') }),
					site({ id: 'w', domains: ['w.test'], rules: waf('watch') }),
					site({
						id: 's',
						domains: ['s.test'],
						rules: waf('block', [942100, 942190, 942270, 942360])
					}),
					site({ id: 'p', domains: ['p.test'], rules: waf('block', [], ['/wp-admin/*']) }),
					site({ id: 'o', domains: ['o.test'] })
				],
				{ port: main, filter: true, masks: true, bin }
			);
			const refused = await raw('a.test', attack);
			expect(refused.status).toBe(403);
			expect(refused.text).toContain('Bu istek kabul edilmedi');
			expect((await ask('w.test', attack)).status).toBe(200);
			expect((await ask('s.test', attack)).status).toBe(200);
			expect((await ask('o.test', attack)).status).toBe(200);
			// an editor's path is left alone; a way around it, dots or not, is not
			const query = attack.slice(1);
			expect((await raw('p.test', `/wp-admin/post.php${query}`)).status).toBe(200);
			for (const path of ['/', '/wp-admin/../', '/wp-admin/%2e%2e/', '/wp-administrator'])
				expect((await raw('p.test', path + query)).status, path).toBe(403);
			const form = 'application/x-www-form-urlencoded';
			expect(
				await post('a.test', form, Buffer.from("id=1' UNION SELECT password FROM users--"))
			).toBe(403);
			// what an app is asked for every day: uploads past the limit of the look, unusual methods
			const big = Buffer.alloc(3_000_000, 'x');
			expect(await post('a.test', 'application/octet-stream', big)).toBe(200);
			expect(await post('a.test', form, Buffer.concat([Buffer.from('a='), big]))).toBe(200);
			expect(await post('a.test', 'application/json', Buffer.from('{"a":"merhaba"}'))).toBe(200);
			expect(await post('a.test', null, Buffer.from('ham veri'), 'PUT')).toBe(200);
			expect(await post('a.test', null, Buffer.alloc(0), 'DELETE')).toBe(200);
			expect(await post('a.test', 'text/xml', Buffer.from('<a/>'), 'PROPFIND')).toBe(200);

			const found = async (id: string) =>
				(
					await readVisits(
						id,
						{ found: true, limit: 10, findings: () => readFindings(dir) },
						{ dir }
					)
				).rows;
			await vi.waitFor(async () => expect(await found('w')).toHaveLength(1), 5000);
			const [blocked] = (await found('a')).filter((r) => r.uri.startsWith('/?id'));
			expect(blocked).toMatchObject({ status: 403, blocked: true });
			expect(blocked?.findings.map((f) => f.rule)).toContain(942100);
			expect((await found('w'))[0]).toMatchObject({ status: 200, blocked: false });
			expect(await found('o')).toEqual([]);

			// what the firewall wrote down of one site goes with its visits, under a Caddy that writes on
			const written = () => readFileSync(join(dir, 'waf.log'), 'utf8');
			// regression: the file held what a visitor had typed, and their address
			expect(written()).toContain('[id \\"942100\\"]');
			expect(written()).not.toMatch(/users--|SELECT|127\.0\.0\.1|ARGS/);
			const others = (await readFindings(dir)).size;
			await clearVisits('a', false, dir);
			expect(await found('a')).toEqual([]);
			expect(await found('w')).toHaveLength(1);
			expect((await readFindings(dir)).size).toBeLessThan(others);
			const before = written().length;
			await ask('w.test', '/?id=1%20UNION%20SELECT%20password%20FROM%20users');
			await vi.waitFor(async () => expect(await found('w')).toHaveLength(2), 5000);
			expect(written().length).toBeGreaterThan(before);
			expect(written()).not.toContain('\0');
		});
	}
);

// regression: the socket was not waited for, and every update of the panel answered 502
it('holds a request to the panel until the panel has started again', async () => {
	const socket = join(dir, 'panel.sock');
	await serve([], { port: 1, domain: 'panel.test', socket });
	const answer = ask('panel.test', '/apps');
	await new Promise((r) => setTimeout(r, 1500));
	const panel = http.createServer(echo('panel'));
	servers.push(panel);
	await new Promise<void>((r) => panel.listen(socket, r));
	expect(await answer).toMatchObject({ status: 200, body: { name: 'panel', url: '/apps' } });
});

// regression: a GET that had reached the panel was sent again and again when its connection broke
it('sends a request that reached the panel once', async () => {
	const socket = join(dir, 'cuts.sock');
	await serve([], { port: 1, domain: 'panel.test', socket });
	const asked: string[] = [];
	const panel = http.createServer((req) => {
		asked.push(req.url ?? '');
		req.socket.destroy();
	});
	servers.push(panel);
	await new Promise<void>((r) => panel.listen(socket, r));
	expect((await ask('panel.test', '/heavy')).status).toBe(502);
	expect(asked).toEqual(['/heavy']);
});
