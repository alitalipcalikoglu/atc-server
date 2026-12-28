// regression: the check listed what is dangerous and let pass what it did not know
import { describe, expect, it } from 'vitest';
import {
	composeDangers,
	composeOutside,
	isPanelVolume,
	resolveIn,
	SERVICE_KEYS
} from './compose-risk.ts';

const DIR = '/srv/stacks/shop';
const of = (svc: Record<string, unknown>, more: Record<string, unknown> = {}) =>
	composeDangers({ services: { s: svc }, ...more }, DIR);

describe('a Compose file as it is resolved', () => {
	it('may not name its container like a database of the panel', () => {
		expect(of({ container_name: 'atc-db-shop' })).toEqual([
			's: container_name: a database of the panel (atc-db-shop)'
		]);
		for (const [project, service] of [
			['atc-db-shop', 'web'],
			['atc-db', 'shop'],
			['atc', 'db-shop'],
			['atc', 'db']
		] as const)
			expect(composeDangers({ name: project, services: { [service]: {} } }, DIR)).toEqual([
				`${service}: named like a database of the panel (${project}-${service})`
			]);
		expect(composeDangers({ name: 'atc', services: { web: {}, dbx: {} } }, DIR)).toEqual([]);
		expect(of({ container_name: 'shop-db' })).toEqual([]);
	});

	it('may not choose the control group its container lies in', () => {
		expect(of({ cgroup_parent: 'own.slice' })).toEqual(['s: cgroup_parent']);
	});

	it('passes when it asks for nothing but containers of its own', () => {
		expect(
			composeDangers(
				{
					name: 'shop',
					services: {
						web: {
							image: 'nginx',
							command: ['nginx'],
							build: { context: DIR, dockerfile: 'Dockerfile', args: { A: '1' }, target: 'run' },
							depends_on: { db: { condition: 'service_healthy', required: true } },
							deploy: { resources: { limits: { memory: '512m' } } },
							environment: { A: '1' },
							healthcheck: { test: ['CMD', 'true'] },
							networks: { default: null, atc: null },
							ports: [{ mode: 'ingress', target: 80, published: '8080', protocol: 'tcp' }],
							restart: 'unless-stopped',
							volumes: [{ type: 'volume', source: 'data', target: '/data', volume: {} }],
							'x-note': 'mine'
						},
						db: { image: 'postgres:18', shm_size: '256m', stop_grace_period: '1m' }
					},
					networks: {
						default: { name: 'shop_default', ipam: {} },
						atc: { name: 'atc', external: true }
					},
					volumes: { data: { name: 'shop_data' } },
					'x-own': { anything: true }
				},
				DIR
			)
		).toEqual([]);
	});

	it('names a setting nobody here knows instead of letting it pass', () => {
		expect(of({ image: 'x', teleport: true })).toEqual(['s: unknown setting teleport']);
		expect(of({ image: 'x', build: { context: DIR, warp: 1 } })).toEqual([
			's: build: unknown setting warp'
		]);
		expect(composeDangers({ services: {}, plugins: {} }, DIR)).toEqual([
			'unknown setting at the top of the file: plugins'
		]);
		expect(of({ image: 'x', pre_start: [{ image: 'y', magic: 1 }] })).toEqual([
			's: pre_start: unknown setting magic'
		]);
		// every setting of the specification is known
		for (const key of ['annotations', 'gpus', 'models', 'umask', 'pull_refresh_after', 'triggers'])
			expect(SERVICE_KEYS.has(key), key).toBe(true);
	});

	it('refuses a service that is no container but a program of the server', () => {
		expect(of({ provider: { type: 'awesomecloud', options: { a: '1' } } })).toEqual([
			's: provider'
		]);
	});

	it('reads a job and a hook that runs before the start as it reads a service', () => {
		expect(
			composeDangers({ services: {}, jobs: { migrate: { image: 'x', privileged: true } } }, DIR)
		).toEqual(['job migrate: privileged']);
		expect(
			of({
				image: 'x',
				pre_start: [
					{
						image: 'y',
						privileged: true,
						pid: 'host',
						volumes: [{ type: 'bind', source: '/etc', target: '/e' }]
					}
				]
			})
		).toEqual([
			's: pre_start: privileged',
			's: pre_start: pid: host',
			's: pre_start: bind mount outside the project (/etc)'
		]);
	});

	it('refuses what a build can be given beyond a container, one case for each setting', () => {
		const build = (b: Record<string, unknown>) => of({ build: { context: DIR, ...b } });
		expect(build({ args: { A: '1' }, target: 'run' })).toEqual([]);
		expect(build({ privileged: true })).toEqual(['s: build: privileged']);
		expect(build({ entitlements: ['security.insecure'] })).toEqual(['s: build: entitlements']);
		expect(build({ entitlements: ['network.host'] })).toEqual(['s: build: entitlements']);
		expect(build({ entitlements: [] })).toEqual([]);
		expect(build({ network: 'host' })).toEqual(['s: build: network: host']);
		expect(build({ network: 'none' })).toEqual([]);
		expect(build({ ssh: ['default'] })).toEqual(['s: build: ssh']);
		expect(build({ ssh: { key: '/root/.ssh/id_ed25519' } })).toEqual(['s: build: ssh']);
		expect(build({ cache_to: ['type=local,dest=/var/lib/x'] })).toEqual([
			's: build: cache outside the project (type=local,dest=/var/lib/x)'
		]);
		expect(build({ cache_from: ['type=local,src=../other'] })).toHaveLength(1);
		expect(build({ cache_from: ['type=local'] })).toHaveLength(1);
		expect(
			build({
				cache_from: ['type=registry,ref=ghcr.io/a/b:cache', `type=local,src=${DIR}/.cache`],
				cache_to: ['type=local,dest=.cache/out', 'type=inline']
			})
		).toEqual([]);
		// the short form is a folder
		expect(of({ build: '/etc' })).toEqual(['s: build context outside the project (/etc)']);
		expect(of({ build: './app' })).toEqual([]);
	});

	it('refuses the network of the server under the name of a network of the file', () => {
		const net = (n: Record<string, unknown>) => of({ image: 'x' }, { networks: { out: n } });
		expect(net({ name: 'host', external: true })).toEqual([
			'network out: the network of the server'
		]);
		expect(net({ name: 'host' })).toHaveLength(1);
		expect(net({ name: 'container:abc', external: true })).toHaveLength(1);
		expect(net({ driver: 'host', name: 'shop_out' })).toHaveLength(1);
		expect(
			composeDangers({ services: {}, networks: { host: { external: true } } }, DIR)
		).toHaveLength(1);
		// a network of the file that only happens to be called so
		expect(
			composeDangers({ services: {}, networks: { host: { name: 'shop_host' } } }, DIR)
		).toEqual([]);
		expect(net({ name: 'atc', external: true })).toEqual([]);
		expect(net({ name: 'other_default', external: true })).toEqual([]);
	});

	it('refuses the volume of a database of the panel, and shows what else is taken from outside', () => {
		const vol = (v: Record<string, unknown>, key = 'data') =>
			composeDangers({ services: {}, volumes: { [key]: v } }, DIR);
		expect(vol({ name: 'atc-db-shop-data', external: true })).toEqual([
			'volume data: a database of the panel (atc-db-shop-data)'
		]);
		expect(vol({ name: 'atc-db-shop-data' })).toHaveLength(1);
		expect(vol({ external: true }, 'atc-db-shop-data')).toHaveLength(1);
		// a volume of a stack that is itself called so
		expect(vol({ name: 'atc-db-tools_data' })).toEqual([]);
		expect(isPanelVolume('atc-db-shop-data-17')).toBe(true);
		expect(isPanelVolume('shop_data')).toBe(false);
		expect(
			composeOutside({
				name: 'shop',
				volumes: {
					theirs: { name: 'blog_uploads', external: true },
					plain: { external: true },
					data: { name: 'shop_data' },
					// regression: Compose mounts the volume of the other stack all the same
					quiet: { name: 'notes_data' }
				},
				networks: {
					atc: { name: 'atc', external: true },
					front: { name: 'proxy', external: true },
					default: { name: 'shop_default' }
				}
			})
		).toEqual([
			{ kind: 'volume', key: 'theirs', name: 'blog_uploads' },
			{ kind: 'volume', key: 'plain', name: 'plain' },
			{ kind: 'volume', key: 'quiet', name: 'notes_data' },
			{ kind: 'network', key: 'front', name: 'proxy' }
		]);
	});

	it('takes a folder behind a volume only when it is written in full and in the project', () => {
		const vol = (driver_opts: Record<string, unknown>, more: Record<string, unknown> = {}) =>
			composeDangers({ services: {}, volumes: { v: { driver_opts, ...more } } }, DIR);
		expect(vol({ type: 'none', o: 'bind', device: 'etc' })).toEqual([
			'volume v: outside the project (etc)'
		]);
		expect(vol({ o: 'bind,rw', device: '/etc' })).toHaveLength(1);
		expect(vol({ o: 'rbind', device: 'data' })).toHaveLength(1);
		expect(vol({ type: 'none', o: 'bind' })).toHaveLength(1);
		expect(vol({ device: 'somewhere' })).toHaveLength(1);
		expect(vol({ type: 'none', o: 'bind', device: `${DIR}/data` })).toEqual([]);
		// the kinds that name no folder of the server
		expect(vol({ type: 'nfs', o: 'addr=10.0.0.2,rw', device: ':/veri' })).toEqual([]);
		expect(vol({ type: 'nfs4', o: 'addr=10.0.0.2', device: ':/' })).toEqual([]);
		expect(vol({ type: 'nfs', o: 'addr=10.0.0.2', device: '/etc' })).toHaveLength(1);
		expect(vol({ type: 'cifs', o: 'username=a', device: '//nas/share' })).toEqual([]);
		expect(vol({ type: 'cifs', device: '/etc' })).toHaveLength(1);
		expect(vol({ type: 'tmpfs', device: 'tmpfs', o: 'size=100m' })).toEqual([]);
		// a disk of the server
		expect(vol({ type: 'ext4', device: '/dev/sdb1' })).toEqual(['volume v: device of type ext4']);
		// a driver of somebody else reads its options its own way; a path of the server is still one
		expect(vol({ type: 'gluster', device: 'vol1' }, { driver: 'glusterfs' })).toEqual([]);
		expect(vol({ share: '/etc' }, { driver: 'other' })).toEqual([]);
		expect(vol({ size: '10G' })).toEqual([]);
	});

	it('takes `.` and `..` out of a path', () => {
		expect(resolveIn('/a/b', 'c/../d')).toBe('/a/b/d');
		expect(resolveIn('/a/b/', '../../../etc')).toBe('/etc');
		expect(resolveIn('/a/b', '/x/./y//z/..')).toBe('/x/y');
	});
});
