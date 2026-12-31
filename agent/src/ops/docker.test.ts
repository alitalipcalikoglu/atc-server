import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { describe, expect, it } from 'vitest';
import {
	composeStates,
	hubTags,
	HUB_ANSWER_MAX,
	LineSplitter,
	pullRef,
	createBody,
	gzipLayers,
	negotiateApi,
	parseMultiplexed,
	isImageId,
	sameImage,
	toContainer,
	DAEMON_SETTINGS,
	withMoreNetworks,
	engineFacts
} from './docker.ts';
import { composeDangers } from '../../../src/lib/shared/compose-risk.ts';
import { dockerSources } from '../os/apt.ts';
import { LINE_PIECE } from '../lines.ts';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

function frame(type: number, text: string): Buffer {
	const data = Buffer.from(text, 'utf8');
	const head = Buffer.alloc(8);
	head[0] = type;
	head.writeUInt32BE(data.length, 4);
	return Buffer.concat([head, data]);
}

describe('docker helpers', () => {
	it('negotiates the API version', () => {
		expect(negotiateApi('1.57')).toBe('1.57');
		expect(negotiateApi('1.60')).toBe('1.57');
		expect(negotiateApi('1.45')).toBe('1.45');
		expect(() => negotiateApi('1.40')).toThrow(/older/);
	});

	it('parses multiplexed frames across chunk boundaries', () => {
		const all = Buffer.concat([frame(1, 'hello\nwor'), frame(2, 'oops\n'), frame(1, 'ld\n')]);
		const first = all.subarray(0, 12);
		const a = parseMultiplexed(first);
		expect(a.frames).toHaveLength(0);
		expect(a.rest.length).toBe(12);
		const b = parseMultiplexed(Buffer.concat([a.rest, all.subarray(12)]));
		expect(b.frames.map((f) => [f.stream, f.data.toString()])).toEqual([
			['out', 'hello\nwor'],
			['err', 'oops\n'],
			['out', 'ld\n']
		]);
		expect(b.rest.length).toBe(0);
		const lines: string[] = [];
		const sp = new LineSplitter();
		for (const f of b.frames) sp.push(f, (s, l) => lines.push(`${s}:${l}`));
		sp.flush((s, l) => lines.push(`${s}:${l}`));
		expect(lines).toEqual(['out:hello', 'err:oops', 'out:world']);
	});

	// regression: a container that never ends its line (a progress bar that only returns the
	// carriage) was kept whole for as long as its log was watched, and looked through again with
	// every frame
	it('hands on a log line that never ends in pieces, and holds no more than one of them', () => {
		const sp = new LineSplitter();
		const sizes: number[] = [];
		const frame = { stream: 'out' as const, data: Buffer.alloc(32 * 1024, 0x2e) };
		// fifty megabytes without a line end
		for (let i = 0; i < 1600; i++) sp.push(frame, (_s, l) => sizes.push(l.length));
		expect(sizes.length).toBe(Math.floor((1600 * 32 * 1024 - 1) / LINE_PIECE));
		expect(new Set(sizes)).toEqual(new Set([LINE_PIECE]));
		sp.flush((_s, l) => sizes.push(l.length));
		expect(sizes.reduce((a, b) => a + b, 0)).toBe(1600 * 32 * 1024);

		// each state of a progress bar is a line of its own, on the stream it came from
		const lines: string[] = [];
		const bar = new LineSplitter();
		const say = (s: 'out' | 'err', l: string) => lines.push(`${s}:${l}`);
		bar.push({ stream: 'out', data: Buffer.from('10%\r50%\r') }, say);
		bar.push({ stream: 'err', data: Buffer.from('warn\r\n') }, say);
		bar.push({ stream: 'out', data: Buffer.from('100%\r\ndone') }, say);
		bar.flush(say);
		expect(lines).toEqual(['out:10%', 'out:50%', 'err:warn', 'out:100%', 'out:done']);
	});

	it('tells the id of an image whose name moved on from a name', () => {
		expect(isImageId(`sha256:${'a1'.repeat(32)}`)).toBe(true);
		expect(isImageId('a1b2c3d4e5f6')).toBe(true);
		expect(isImageId('nginx:1.27')).toBe(false);
		expect(isImageId('ghcr.io/x/y@sha256:abc')).toBe(false);
	});

	it('maps containers', () => {
		const c = toContainer({
			Id: 'abcdef1234567890',
			Names: ['/atc-pg'],
			Image: 'postgres:18',
			State: 'running',
			Status: 'Up 2 hours',
			Created: 1_765_000_000,
			Labels: { 'atc.managed': 'true', 'com.docker.compose.project': 'shop' },
			Ports: [
				{ IP: '127.0.0.1', PrivatePort: 5432, PublicPort: 5432, Type: 'tcp' },
				{ PrivatePort: 9000, Type: 'tcp' }
			],
			NetworkSettings: { Networks: { atc: { IPAddress: '172.18.0.4' }, gone: { IPAddress: '' } } }
		});
		expect(c).toMatchObject({
			id: 'abcdef123456',
			name: 'atc-pg',
			managed: true,
			composeProject: 'shop',
			addresses: ['172.18.0.4'],
			hostNetwork: false
		});
		expect(c.ports).toEqual([
			{ ip: '127.0.0.1', host: 5432, container: 5432, proto: 'tcp' },
			{ ip: null, host: null, container: 9000, proto: 'tcp' }
		]);
	});

	it('builds a loopback-only create body with the managed label', () => {
		const body = createBody({
			name: 'atc-pg',
			image: 'postgres:18',
			env: { POSTGRES_PASSWORD: 'x' },
			labels: { 'atc.db': 'pg' },
			ports: [{ container: 5432, host: 5433, proto: 'tcp' }],
			volumes: [{ name: 'atc-pg-data', path: '/var/lib/postgresql' }],
			binds: [],
			tmpfs: ['/data/configdb'],
			restartPolicy: 'unless-stopped' as const,
			nofile: 65536,
			healthcheck: { test: ['pg_isready'], intervalSec: 10, retries: 5 },
			start: true
		}) as {
			HostConfig: Record<string, unknown>;
			Labels: Record<string, string>;
			Healthcheck: Record<string, unknown>;
		};
		expect(body.HostConfig.PortBindings).toEqual({
			'5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '5433' }]
		});
		expect(body.HostConfig.NetworkMode).toBe('atc');
		expect(body.HostConfig.Tmpfs).toEqual({ '/data/configdb': '' });
		expect(body.HostConfig.Ulimits).toEqual([{ Name: 'nofile', Soft: 65536, Hard: 65536 }]);
		expect(body.Labels).toEqual({ 'atc.db': 'pg', 'atc.managed': 'true' });
		expect(body.Healthcheck.Test).toEqual(['CMD', 'pg_isready']);
		// regression: the first look came after a whole interval, and a database that answered in the
		// first second was waited for ten. Docker takes the one only with the other
		expect(body.Healthcheck).toMatchObject({ StartPeriod: 60e9, StartInterval: 1e9 });
	});

	it('flags root-equivalent compose settings', () => {
		const cfg = {
			services: {
				web: {
					image: 'x',
					volumes: [{ type: 'bind', source: '/srv/apps/shop/data', target: '/data' }]
				},
				bad: {
					image: 'y',
					privileged: true,
					pid: 'host',
					volumes: [
						'/var/run/docker.sock:/var/run/docker.sock',
						{ type: 'bind', source: '/etc', target: '/host-etc' }
					]
				}
			}
		};
		const d = composeDangers(cfg, '/srv/apps/shop');
		expect(d).toEqual([
			'bad: privileged',
			'bad: pid: host',
			'bad: mounts the docker socket',
			'bad: bind mount outside the project (/etc)'
		]);
	});

	// regression: a digest was split at its colon, so a pinned image could never be pulled
	it('asks the engine for a tag or a digest', () => {
		const digest = `sha256:${'a'.repeat(64)}`;
		expect(pullRef('nginx')).toEqual({ fromImage: 'nginx', tag: 'latest' });
		expect(pullRef('ghcr.io:443/a/b:1.2')).toEqual({ fromImage: 'ghcr.io:443/a/b', tag: '1.2' });
		expect(pullRef(`nginx@${digest}`)).toEqual({ fromImage: 'nginx', tag: digest });
		expect(pullRef(`localhost:5000/x:1@${digest}`)).toEqual({
			fromImage: 'localhost:5000/x',
			tag: digest
		});
	});

	// regression: the same folder, named at the top of the file instead of in the service
	it('finds folders and files of the server behind volumes, secrets and configs', () => {
		const dir = '/srv/stacks/shop';
		const d = composeDangers(
			{
				services: { web: { volumes: [{ type: 'volume', source: 'data', target: '/d' }] } },
				volumes: {
					data: { driver_opts: { type: 'none', o: 'bind', device: '/etc' } },
					up: { driver_opts: { type: 'none', o: 'bind', device: `${dir}/../other` } },
					layers: { driver_opts: { type: 'overlay', device: 'overlay', o: 'lowerdir=/etc' } },
					own: { driver_opts: { type: 'none', o: 'bind', device: `${dir}/data` } },
					nfs: { driver_opts: { type: 'nfs', o: 'addr=10.0.0.2', device: ':/export' } },
					plain: null
				},
				secrets: { key: { file: '/etc/shadow' }, mine: { file: `${dir}/key.txt` } },
				configs: { c: { file: '/root/.ssh/id_ed25519' }, inline: { content: 'x' } }
			},
			dir
		);
		expect(d).toEqual([
			'volume data: outside the project (/etc)',
			`volume up: outside the project (${dir}/../other)`,
			'volume layers: overlay of server folders',
			'secrets key: outside the project (/etc/shadow)',
			'configs c: outside the project (/root/.ssh/id_ed25519)'
		]);
	});
	it('finds the other ways to the server', () => {
		const of = (svc: Record<string, unknown>) => composeDangers({ services: { s: svc } }, '/p');
		expect(of({ cap_add: ['CAP_SYS_ADMIN'] })).toEqual(['s: cap_add']);
		expect(of({ cap_add: ['NET_ADMIN'] })).toEqual([]);
		expect(of({ device_cgroup_rules: ['b *:* rwm'] })).toEqual(['s: device_cgroup_rules']);
		expect(of({ use_api_socket: true })).toEqual(['s: use_api_socket']);
		expect(of({ post_start: [{ command: 'x', privileged: true }] })).toHaveLength(1);
		expect(of({ volumes_from: ['container:portainer'] })).toHaveLength(1);
		expect(of({ volumes_from: ['db'] })).toEqual([]);
	});

	// review (whole-project analysis): Compose keeps `..` in an absolute path and the engine follows
	// it; files it reads as root and another container's namespaces were not looked at
	it('finds a way out through `..`, read files, build folders and another container', () => {
		const of = (svc: Record<string, unknown>) =>
			composeDangers({ services: { s: svc } }, '/srv/stacks/shop');
		const bind = (source: string) => ({ volumes: [{ type: 'bind', source, target: '/x' }] });
		expect(of(bind('/srv/stacks/shop/../../etc'))).toHaveLength(1);
		expect(of(bind('/srv/stacks/shop/data/../conf'))).toEqual([]);
		expect(of({ env_file: [{ path: '/etc/atc-server/panel.env' }] })).toEqual([
			's: env_file outside the project (/etc/atc-server/panel.env)'
		]);
		expect(of({ env_file: [{ path: '/srv/stacks/shop/.env' }], label_file: ['./labels'] })).toEqual(
			[]
		);
		expect(of({ label_file: ['/etc/shadow'] })).toHaveLength(1);
		expect(of({ build: { context: '/', dockerfile: 'Dockerfile' } })).toHaveLength(1);
		expect(
			of({ build: { context: '/srv/stacks/shop', additional_contexts: { x: '/etc' } } })
		).toHaveLength(1);
		expect(
			of({ build: { context: '/srv/stacks/shop/app', dockerfile: '../../../Dockerfile' } })
		).toEqual(['s: dockerfile outside the project (../../../Dockerfile)']);
		expect(
			of({
				build: {
					context: 'https://github.com/a/b.git',
					additional_contexts: { base: 'docker-image://alpine' }
				}
			})
		).toEqual([]);
		for (const key of ['pid', 'network_mode', 'ipc']) {
			expect(of({ [key]: 'container:db-of-somebody' })).toEqual([`s: ${key}: container`]);
			expect(of({ [key]: 'service:db' })).toEqual([]);
		}
	});

	it('writes the deb822 source', () => {
		expect(dockerSources('ubuntu', 'noble', 'arm64')).toContain(
			'Suites: noble\nComponents: stable\nArchitectures: arm64'
		);
	});
});

describe('hubTags', () => {
	const page = (names: string[]) =>
		Response.json({ results: names.map((name) => ({ name, last_updated: null })) });

	it('adds a `latest` that newer tags pushed off the page', async () => {
		const tags = await hubTags('library/nginx', 2, (url) =>
			Promise.resolve(
				url.endsWith('/latest') ? Response.json({ name: 'latest' }) : page(['1.29', '1.28'])
			)
		);
		expect(tags.map((t) => t.name)).toEqual(['1.29', '1.28', 'latest']);
	});

	it('keeps the page when the repository has no `latest` or the page is complete', async () => {
		const missing = await hubTags('a/b', 2, (url) =>
			Promise.resolve(
				url.endsWith('/latest') ? new Response(null, { status: 404 }) : page(['2', '1'])
			)
		);
		expect(missing.map((t) => t.name)).toEqual(['2', '1']);
		const urls: string[] = [];
		await hubTags('a/b', 50, (url) => {
			urls.push(url);
			return Promise.resolve(page(['1']));
		});
		expect(urls).toHaveLength(1);
	});

	// regression: Docker Hub's answer was read whole, whatever its size
	it('refuses a page that is larger than a page of tags can be', async () => {
		const fat = () =>
			Promise.resolve(
				new Response('x', { headers: { 'content-length': String(HUB_ANSWER_MAX + 1) } })
			);
		await expect(hubTags('a/b', 2, fat)).rejects.toMatchObject({
			code: 'exec_failed',
			message: `Docker Hub tags: larger than ${HUB_ANSWER_MAX} bytes`
		});
		// an oversized `latest` is left out: the page is useful without it
		const tags = await hubTags('a/b', 2, (url) =>
			url.endsWith('/latest') ? fat() : Promise.resolve(page(['2', '1']))
		);
		expect(tags.map((t) => t.name)).toEqual(['2', '1']);
	});
});

describe('compose states after a failure', () => {
	it('reads both the line and the array form of compose ps', () => {
		const line = [
			'{"Service":"db","State":"running","ExitCode":0,"ID":"abc","Name":"shop-db-1","Health":"healthy"}',
			'{"Service":"web","State":"exited","ExitCode":1}'
		].join('\n');
		expect(composeStates(line)).toEqual([
			{
				service: 'db',
				name: 'shop-db-1',
				state: 'running',
				exitCode: 0,
				id: 'abc',
				health: 'healthy'
			},
			{ service: 'web', name: 'web', state: 'exited', exitCode: 1, id: '', health: null }
		]);
		expect(composeStates('[{"Service":"db","State":"created","Health":""}]')).toEqual([
			{ service: 'db', name: 'db', state: 'created', exitCode: 0, id: '', health: null }
		]);
		expect(composeStates('')).toEqual([]);
	});
});

// regression: a stack kept "update ready" after its update, because its container ran
// the same image under another id (pulled by digest) and compose had nothing to recreate
describe('sameImage', () => {
	const image = (created: string, layers: string[]) => ({
		Created: created,
		RootFS: { Layers: layers }
	});
	it('is the same content under another id', () => {
		expect(
			sameImage(
				image('2026-12-17T15:16:43Z', ['sha256:a', 'sha256:b']),
				image('2026-12-17T15:16:43Z', ['sha256:a', 'sha256:b'])
			)
		).toBe(true);
	});
	it('is a newer image when the layers or the build time differ, or are unknown', () => {
		expect(
			sameImage(
				image('2026-12-17T15:16:43Z', ['sha256:a']),
				image('2026-12-17T15:16:43Z', ['sha256:c'])
			)
		).toBe(false);
		expect(
			sameImage(
				image('2026-12-17T15:16:43Z', ['sha256:a']),
				image('2026-12-18T00:00:00Z', ['sha256:a'])
			)
		).toBe(false);
		expect(sameImage({}, {})).toBe(false);
	});
});

describe('a dump file fed into a container', () => {
	// regression: the read of the whole file before the command could not be stopped
	it('is not read on once the work is stopped or its time is up', async () => {
		const dir = tempDir('gzip-stop-');
		await writeFile(join(dir, 'f'), gzipSync(Buffer.from('SELECT 1;\n'.repeat(20_000))));
		const stopped = new AbortController();
		stopped.abort();
		await expect(gzipLayers(join(dir, 'f'), stopped.signal)).rejects.toMatchObject({
			code: 'cancelled'
		});
		const late = AbortSignal.timeout(1);
		await new Promise((r) => setTimeout(r, 20));
		await expect(gzipLayers(join(dir, 'f'), late)).rejects.toMatchObject({ code: 'timeout' });
		await rm(dir, { recursive: true, force: true });
	});

	it('tells how often it is compressed and refuses a damaged one', async () => {
		const dir = tempDir('gzip-layers-');
		const layers = async (data: Buffer) => {
			await writeFile(join(dir, 'f'), data);
			return gzipLayers(join(dir, 'f'));
		};
		const sql = Buffer.from('SELECT 1;\n'.repeat(20_000));
		const packed = gzipSync(sql);
		expect(await layers(sql)).toBe(0);
		expect(await layers(Buffer.alloc(0))).toBe(0);
		expect(await layers(packed)).toBe(1);
		expect(await layers(gzipSync(packed))).toBe(2);
		await expect(layers(packed.subarray(0, packed.length - 20))).rejects.toThrow('damaged');
	});
});

describe('what Docker says of itself', () => {
	it('is where its data is and whether its containers run on while it restarts', () => {
		expect(
			engineFacts({
				DockerRootDir: '/mnt/big/docker/',
				LiveRestoreEnabled: false,
				Swarm: { LocalNodeState: 'inactive' }
			})
		).toEqual({ dataRoot: '/mnt/big/docker', keepsRunning: false, swarm: false });
		expect(engineFacts({ LiveRestoreEnabled: true, Swarm: { LocalNodeState: 'active' } })).toEqual({
			keepsRunning: true,
			swarm: true
		});
		// an engine that does not say: nothing is made up
		expect(engineFacts({})).toEqual({ swarm: false });
		expect(engineFacts({ DockerRootDir: 'relative' })).toEqual({ swarm: false });
	});
	it('a Docker the panel installs keeps its containers running while it restarts', () => {
		expect(DAEMON_SETTINGS['live-restore']).toBe(true);
		expect(DAEMON_SETTINGS.ip).toBe('127.0.0.1');
	});
	// regression: about thirty apps, each with its network, were all a server could hold
	it('has room for hundreds of networks, on servers of an earlier panel too', () => {
		const pools = DAEMON_SETTINGS['default-address-pools'];
		const room = pools.map((p) => 2 ** (p.size - Number(p.base.split('/')[1])));
		expect(room.reduce((a, b) => a + b, 0)).toBeGreaterThan(500);
		// one starts where its prefix says, or Docker does not start at all
		for (const { base } of pools) {
			const [address, prefix] = base.split('/') as [string, string];
			const number = address.split('.').reduce((n, part) => n * 256 + Number(part), 0);
			expect(number % 2 ** (32 - Number(prefix)), base).toBe(0);
		}
		const earlier = { ...DAEMON_SETTINGS, 'default-address-pools': undefined };
		expect(JSON.parse(withMoreNetworks(JSON.stringify(earlier))!)).toEqual(DAEMON_SETTINGS);
		// what the first panels wrote: it gets the networks and nothing else
		const { ip, 'log-driver': driver, 'log-opts': opts } = earlier;
		const first = { ip, 'log-driver': driver, 'log-opts': opts };
		expect(JSON.parse(withMoreNetworks(JSON.stringify(first))!)).toEqual({
			...first,
			'default-address-pools': pools
		});
		expect(withMoreNetworks('{}')).toBeNull();
		// a file somebody changed is theirs
		expect(withMoreNetworks(JSON.stringify({ ...earlier, dns: ['1.1.1.1'] }))).toBeNull();
		expect(withMoreNetworks(JSON.stringify(DAEMON_SETTINGS))).toBeNull();
		expect(withMoreNetworks('')).toBeNull();
	});
	it('a Docker the panel installs keeps small logs', () => {
		expect(DAEMON_SETTINGS['log-opts']).toEqual({ 'max-size': '10m', 'max-file': '3' });
	});
});
