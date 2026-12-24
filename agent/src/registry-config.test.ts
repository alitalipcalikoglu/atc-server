import { describe, expect, it } from 'vitest';
import {
	checkLogin,
	parseImageRef,
	readConfig,
	registryConfig,
	registryDigest
} from './registry-config.ts';

const sha = (c: string) => `sha256:${c.repeat(64)}`;

describe('parseImageRef', () => {
	it('resolves Docker Hub names and known registries', () => {
		expect(parseImageRef('nginx')).toEqual({
			host: 'registry-1.docker.io',
			repo: 'library/nginx',
			reference: 'latest'
		});
		expect(parseImageRef('docker.io/grafana/grafana:11.2')?.repo).toBe('grafana/grafana');
		expect(parseImageRef('ghcr.io/a/b:1')).toEqual({
			host: 'ghcr.io',
			repo: 'a/b',
			reference: '1'
		});
		expect(parseImageRef(`redis@${sha('a')}`)?.reference).toBe(sha('a'));
	});

	it('refuses hosts that are not on the list, so no internal address is called', () => {
		for (const ref of ['localhost/x', '127.0.0.1:5000/x', 'registry.local/x:1', 'a/../b', 'x:?q'])
			expect(parseImageRef(ref)).toBeNull();
	});
});

describe('registryConfig', () => {
	const index = {
		manifests: [
			{ digest: sha('1'), platform: { os: 'linux', architecture: 'amd64' } },
			{ digest: sha('2'), platform: { os: 'linux', architecture: 'arm64' } },
			{ digest: sha('3'), platform: { os: 'unknown', architecture: 'unknown' } }
		]
	};
	const registry =
		(realm = 'https://auth.docker.io/token') =>
		(url: string, headers: Record<string, string>): Promise<Response> => {
			if (url.startsWith('https://auth.docker.io/'))
				return Promise.resolve(Response.json({ token: 't' }));
			if (headers.authorization !== 'Bearer t')
				return Promise.resolve(
					new Response(null, {
						status: 401,
						headers: { 'www-authenticate': `Bearer realm="${realm}",service="registry.docker.io"` }
					})
				);
			if (url.endsWith('/manifests/18')) return Promise.resolve(Response.json(index));
			if (url.endsWith(`/manifests/${sha('2')}`))
				return Promise.resolve(Response.json({ config: { digest: sha('c') } }));
			if (url.endsWith(`/blobs/${sha('c')}`))
				return Promise.resolve(
					Response.json({
						architecture: 'arm64',
						config: {
							ExposedPorts: { '5432/tcp': {}, '53/udp': {} },
							Volumes: { '/var/lib/postgresql': {} }
						}
					})
				);
			return Promise.resolve(new Response(null, { status: 404 }));
		};

	it('signs in anonymously and reads the config of this architecture', async () => {
		expect(await registryConfig('postgres:18', 'arm64', registry())).toEqual({
			supported: true,
			architectures: ['amd64', 'arm64'],
			shellOnly: false,
			ports: [
				{ port: 5432, proto: 'tcp' },
				{ port: 53, proto: 'udp' }
			],
			volumes: ['/var/lib/postgresql']
		});
	});

	it('reports an image without a build for this architecture', async () => {
		const r = await registryConfig('postgres:18', 'riscv64', registry());
		expect(r).toMatchObject({ supported: false, architectures: ['amd64', 'arm64'] });
	});

	it('fails on an unknown tag and on a token address outside the known registries', async () => {
		await expect(registryConfig('postgres:nope', 'arm64', registry())).rejects.toMatchObject({
			code: 'not_found'
		});
		await expect(
			registryConfig('postgres:18', 'arm64', registry('https://10.0.0.1/token'))
		).rejects.toMatchObject({ code: 'forbidden' });
	});

	// audit 2026-12-23: the bound of 4 MB was looked at after the whole answer was in memory
	it('reads no more of an answer than its bound, and fails', async () => {
		const state = { sent: 0, cancelled: false };
		const piece = new Uint8Array(64 * 1024).fill(32);
		const endless = () =>
			new Response(
				new ReadableStream<Uint8Array>(
					{
						pull(c) {
							// five megabytes of blanks before any JSON
							if (state.sent >= 80) return c.close();
							state.sent++;
							c.enqueue(piece);
						},
						cancel() {
							state.cancelled = true;
						}
					},
					{ highWaterMark: 0 }
				)
			);
		const fat = (url: string, headers: Record<string, string>) =>
			url.endsWith('/manifests/18') && headers.authorization === 'Bearer t'
				? Promise.resolve(endless())
				: registry()(url, headers);
		await expect(registryConfig('postgres:18', 'arm64', fat)).rejects.toMatchObject({
			code: 'exec_failed',
			message: 'registry answer: larger than 4194304 bytes'
		});
		expect(state.cancelled).toBe(true);
		expect(state.sent).toBeLessThanOrEqual(66);
	});
});

describe('readConfig', () => {
	it('tells an image that only opens a shell from one that runs something', () => {
		expect(readConfig({ Cmd: ['/bin/sh'] }).shellOnly).toBe(true);
		expect(readConfig({ Cmd: ['bash'] }).shellOnly).toBe(true);
		expect(readConfig({ Cmd: ['nginx', '-g', 'daemon off;'] }).shellOnly).toBe(false);
		expect(readConfig({ Entrypoint: ['/entry.sh'], Cmd: ['/bin/sh'] }).shellOnly).toBe(false);
	});
});

describe('registryDigest', () => {
	it('asks with HEAD only, signs in when challenged and reads the digest header', async () => {
		const methods: string[] = [];
		const get = (url: string, headers: Record<string, string>, method?: string) => {
			if (url.startsWith('https://auth.docker.io/'))
				return Promise.resolve(Response.json({ token: 't' }));
			methods.push(method ?? 'GET');
			if (headers.authorization !== 'Bearer t')
				return Promise.resolve(
					new Response(null, {
						status: 401,
						headers: { 'www-authenticate': 'Bearer realm="https://auth.docker.io/token"' }
					})
				);
			if (url.endsWith('/library/ghost/manifests/6'))
				return Promise.resolve(
					new Response(null, { headers: { 'docker-content-digest': sha('d') } })
				);
			return Promise.resolve(new Response(null, { status: 404 }));
		};
		expect(await registryDigest('ghost:6', get)).toBe(sha('d'));
		expect(methods).toEqual(['HEAD', 'HEAD']);
		await expect(registryDigest('ghost:none', get)).rejects.toMatchObject({ code: 'not_found' });
		// a pinned digest needs no question; an unknown registry is not asked
		expect(await registryDigest(`ghost@${sha('e')}`, get)).toBe(sha('e'));
		expect(await registryDigest('registry.local/x:1', get)).toBeNull();
	});
});

describe('with an account', () => {
	const login = { host: 'registry.example.com:5000', user: 'ci', password: 'pw' };
	const basic = `Basic ${Buffer.from('ci:pw').toString('base64')}`;

	it('asks the registry of the account, and no other unknown one', async () => {
		expect(parseImageRef('registry.example.com:5000/a/b:1', login)?.host).toBe(login.host);
		expect(parseImageRef('10.0.0.5:5000/a/b:1', login)).toBeNull();
		const get = (_url: string, headers: Record<string, string>) =>
			Promise.resolve(
				headers.authorization === basic
					? new Response(null, { headers: { 'docker-content-digest': sha('a') } })
					: new Response(null, {
							status: 401,
							headers: { 'www-authenticate': 'Basic realm="registry"' }
						})
			);
		expect(await registryDigest('registry.example.com:5000/a/b:1', get, login)).toBe(sha('a'));
	});

	it('sends the login to the token address the registry names, only over https', async () => {
		const asked: string[] = [];
		const get =
			(realm: string) =>
			(url: string, headers: Record<string, string>): Promise<Response> => {
				asked.push(url);
				if (url.startsWith(realm))
					return Promise.resolve(
						headers.authorization === basic
							? Response.json({ token: 't' })
							: new Response(null, { status: 401 })
					);
				return Promise.resolve(
					headers.authorization === 'Bearer t'
						? new Response('{}')
						: new Response(null, {
								status: 401,
								headers: {
									'www-authenticate': `Bearer realm="${realm}",service="container_registry"`
								}
							})
				);
			};
		await checkLogin(login, get('https://gitlab.example.com/jwt/auth'));
		expect(asked[1]).toBe(
			'https://gitlab.example.com/jwt/auth?service=container_registry&account=ci'
		);
		await expect(
			checkLogin({ ...login, password: 'no' }, get('https://gitlab.example.com/jwt/auth'))
		).rejects.toMatchObject({ code: 'forbidden' });
		await expect(
			checkLogin(login, get('http://gitlab.example.com/jwt/auth'))
		).rejects.toMatchObject({ code: 'forbidden' });
	});

	it('keeps a public registry to its known token addresses, with an account too', async () => {
		const get = () =>
			Promise.resolve(
				new Response(null, {
					status: 401,
					headers: { 'www-authenticate': 'Bearer realm="https://evil.example/token"' }
				})
			);
		await expect(checkLogin({ ...login, host: 'ghcr.io' }, get)).rejects.toMatchObject({
			code: 'forbidden'
		});
	});

	// review item: a registry open to everyone took any login without a word
	it('refuses a login an open registry turns down, and takes one it accepts', async () => {
		const open = (accepts: boolean) => (_url: string, headers: Record<string, string>) =>
			Promise.resolve(
				new Response(null, { status: headers.authorization && !accepts ? 401 : 200 })
			);
		const host = { ...login, host: 'registry.example.com' };
		await expect(checkLogin(host, open(false))).rejects.toMatchObject({ code: 'forbidden' });
		await expect(checkLogin(host, open(true))).resolves.toBeUndefined();
	});
});
