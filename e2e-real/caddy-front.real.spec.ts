// The generated configuration in a Caddy of its own (own ports, own admin socket, own data folder):
// what the rules promise is asked of the real server, not read out of the JSON.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateCaddyConfig, siteSchema, type Site } from '../src/lib/server/caddy/config.js';

const dir = mkdtempSync(join(tmpdir(), 'atc-caddy-'));
const HTTP = 18_080;
const HTTPS = 18_443;
let caddy: ChildProcess | undefined;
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

/** Runs Caddy with the sites and waits for its port. */
async function serve(
	sites: Partial<Site>[],
	opts: Parameters<typeof generateCaddyConfig>[3] & { port: number }
): Promise<void> {
	const config = generateCaddyConfig(
		{ domain: null, port: opts.port, tls: false, proxyToken: 'tok' },
		sites.map((s) => siteSchema.parse(s)),
		[{ certificate: join(dir, 'own.crt'), key: join(dir, 'own.key') }],
		opts
	) as {
		admin: unknown;
		logging?: unknown;
		storage?: unknown;
		apps: {
			http: { http_port?: number; https_port?: number; servers: { atc: { listen: string[] } } };
		};
	};
	config.admin = { listen: `unix/${join(dir, 'admin.sock')}` };
	config.storage = { module: 'file_system', root: join(dir, 'data') };
	delete config.logging;
	config.apps.http.http_port = HTTP;
	config.apps.http.https_port = HTTPS;
	const atc = config.apps.http.servers.atc;
	atc.listen = atc.listen.map((l) => (l === ':443' ? `127.0.0.1:${HTTPS}` : `127.0.0.1:${HTTP}`));
	writeFileSync(join(dir, 'caddy.json'), JSON.stringify(config));
	caddy?.kill();
	if (caddy) await new Promise((r) => caddy?.once('exit', r));
	let log = '';
	caddy = spawn('caddy', ['run', '--config', join(dir, 'caddy.json')], {
		env: { ...process.env, HOME: dir, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir },
		stdio: ['ignore', 'ignore', 'pipe']
	});
	caddy.stderr?.on('data', (c: Buffer) => (log += c.toString()));
	for (let i = 0; i < 100; i++) {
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

	// audit 2026-12-23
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
});
