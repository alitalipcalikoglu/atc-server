import { describe, expect, it } from 'vitest';
import {
	composeStates,
	hubTags,
	LineSplitter,
	composeDangers,
	computeStats,
	createBody,
	negotiateApi,
	parseMultiplexed,
	isImageId,
	toContainer
} from './docker.ts';
import { dockerSources } from '../os/apt.ts';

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

	it('tells the id of an image whose name moved on from a name', () => {
		expect(isImageId(`sha256:${'a1'.repeat(32)}`)).toBe(true);
		expect(isImageId('a1b2c3d4e5f6')).toBe(true);
		expect(isImageId('nginx:1.27')).toBe(false);
		expect(isImageId('ghcr.io/x/y@sha256:abc')).toBe(false);
	});

	it('maps containers and computes stats like docker stats', () => {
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
		expect(
			computeStats({
				cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 },
				precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 },
				memory_stats: { usage: 1000, limit: 4000, stats: { inactive_file: 200 } },
				networks: { eth0: { rx_bytes: 5, tx_bytes: 7 } }
			})
		).toEqual({ cpuPct: 20, memoryBytes: 800, memoryLimit: 4000, netRx: 5, netTx: 7 });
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
		expect(body.HostConfig.Ulimits).toEqual([{ Name: 'nofile', Soft: 65536, Hard: 65536 }]);
		expect(body.Labels).toEqual({ 'atc.db': 'pg', 'atc.managed': 'true' });
		expect(body.Healthcheck.Test).toEqual(['CMD', 'pg_isready']);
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
});

describe('compose states after a failure', () => {
	it('reads both the line and the array form of compose ps', () => {
		const line = [
			'{"Service":"db","State":"running","ExitCode":0}',
			'{"Service":"web","State":"exited","ExitCode":1}'
		].join('\n');
		expect(composeStates(line)).toEqual([
			{ service: 'db', state: 'running', exitCode: 0 },
			{ service: 'web', state: 'exited', exitCode: 1 }
		]);
		expect(composeStates('[{"Service":"db","State":"created"}]')).toEqual([
			{ service: 'db', state: 'created', exitCode: 0 }
		]);
		expect(composeStates('')).toEqual([]);
	});
});
