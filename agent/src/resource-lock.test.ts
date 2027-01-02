import { afterEach, describe, expect, it } from 'vitest';
import {
	claimAfterEnding,
	claimResources,
	endingWork,
	imageRef,
	lockResolvers,
	LOCKS,
	resourcesOf as locksOf,
	type Lock
} from './resource-lock.ts';
import { ops, type OpName } from '../../src/lib/shared/agent/ops.ts';

/** With what the op itself fills in, as the server asks. */
const resourcesOf = (op: OpName, params: object): Promise<Lock[]> =>
	locksOf(op, ops[op].params.parse({ ...REST[op], ...params }) as never);
/** What the schemas ask for besides what a test is about. */
const REST: { [N in OpName]?: object } = {
	'docker.container.create': { image: 'none' },
	'docker.container.action': { action: 'stop' },
	'docker.container.rename': { name: 'other' },
	'docker.compose': { dir: '/srv/stacks/blog', verb: 'up' },
	'docker.exec': { cmd: ['true'] },
	'docker.network.update': { internal: false },
	'service.action': { action: 'stop' },
	'pm2.action': { action: 'stop' },
	'pm2.start': { script: '/a/b.js', cwd: '/a', user: 'shop', logDir: '/a/logs' }
};

const keys = (locks: Lock[]): string[] => locks.map((l) => (l.shared ? `~${l.key}` : l.key));
const held = (locks: Lock[]): (() => void) => {
	const c = claimResources(locks);
	if (typeof c !== 'function') throw new Error(`busy: ${c.busy}`);
	return c;
};

const FULL = 'f3a9c0d1e2b4a5968778695a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4';
const containers: Record<string, { id: string; name: string; project: string | null }> = {
	web: { id: FULL, name: 'web', project: 'blog' },
	f3a9c0d1e2b4: { id: FULL, name: 'web', project: 'blog' },
	[FULL]: { id: FULL, name: 'web', project: 'blog' },
	db: { id: 'd'.repeat(64), name: 'db', project: 'blog' },
	lone: { id: 'e'.repeat(64), name: 'lone', project: null }
};

// a restart clicked while a stop of the same unit ran, or a stack updated twice, fought on the host
describe('resource lock', () => {
	const resolve = lockResolvers.container;
	afterEach(() => (lockResolvers.container = resolve));
	const docker = () =>
		(lockResolvers.container = (ref) => Promise.resolve(containers[ref] ?? null));

	it('names what a changing op acts on, nothing for reads', async () => {
		docker();
		expect(keys(await resourcesOf('service.action', { name: 'nginx.service' }))).toEqual([
			'service:nginx'
		]);
		expect(keys(await resourcesOf('service.action', { name: 'nginx' }))).toEqual(['service:nginx']);
		expect(keys(await resourcesOf('pm2.action', { name: 'app-shop' }))).toEqual([
			'pm2:app-shop',
			'~pm2'
		]);
		expect(keys(await resourcesOf('pm2.start', { name: 'app-shop' }))).toEqual([
			'pm2:app-shop',
			'~pm2'
		]);
		expect(keys(await resourcesOf('pm2.renew', {}))).toEqual(['pm2']);
		expect(keys(await resourcesOf('docker.compose', { project: 'blog' }))).toEqual([
			'stack:blog',
			'~docker'
		]);
		expect(keys(await resourcesOf('docker.container.action', { id: 'lone' }))).toEqual([
			`container:${'e'.repeat(64)}`,
			'container-name:lone',
			'~docker'
		]);
		expect(await resourcesOf('service.list', {})).toEqual([]);
		expect(await resourcesOf('pm2.list', {})).toEqual([]);
	});

	it('refuses a second op on a held resource until the first lets go; others go on', () => {
		const first = held([{ key: 'service:nginx', label: 'nginx' }]);
		expect(claimResources([{ key: 'service:nginx', label: 'nginx' }])).toEqual({ busy: 'nginx' });
		const other = held([{ key: 'service:caddy', label: 'caddy' }]);
		first();
		first();
		held([{ key: 'service:nginx', label: 'nginx' }])();
		other();
	});

	// regression: a stop of its container cut a restore in the middle; the agent held nothing
	// for a command run inside a container
	it('a command inside a container keeps it from being stopped, and commands run side by side', async () => {
		docker();
		const restore = held(await resourcesOf('docker.exec', { id: 'web' }));
		const dump = held(await resourcesOf('docker.exec', { id: FULL }));
		for (const op of ['docker.container.action', 'docker.container.rename'] as const)
			expect(claimResources(await resourcesOf(op, { id: 'f3a9c0d1e2b4' }))).toEqual({
				busy: 'web'
			});
		// the stack it belongs to is not brought down under it either
		expect(claimResources(await resourcesOf('docker.compose', { project: 'blog' }))).toEqual({
			busy: 'blog'
		});
		// another container goes on
		held(await resourcesOf('docker.container.action', { id: 'lone' }))();
		restore();
		expect(claimResources(await resourcesOf('docker.container.action', { id: 'web' }))).toEqual({
			busy: 'web'
		});
		dump();
		const stop = held(await resourcesOf('docker.container.action', { id: 'web' }));
		// and the other way round: no command begins in a container that is being stopped
		expect(claimResources(await resourcesOf('docker.exec', { id: 'web' }))).toEqual({
			busy: 'web'
		});
		stop();
	});

	it('what was told to stop is waited for a moment, anything else is refused at once', async () => {
		const lock: Lock[] = [{ key: 'service:nginx', label: 'nginx' }];
		const first = held(lock);
		// nothing is ending: refused without a wait
		const at = Date.now();
		expect(await claimAfterEnding(lock, 2000)).toEqual({ busy: 'nginx' });
		expect(Date.now() - at).toBeLessThan(200);
		// told to stop, it lets go a moment later: the next one gets the resource then
		const ended = endingWork();
		setTimeout(() => {
			ended();
			first();
		}, 60);
		const second = await claimAfterEnding(lock, 2000);
		expect(typeof second).toBe('function');
		(second as () => void)();
		// work that never lets go is not waited for longer than the limit
		const stuck = held(lock);
		const never = endingWork();
		const from = Date.now();
		expect(await claimAfterEnding(lock, 300)).toEqual({ busy: 'nginx' });
		expect(Date.now() - from).toBeGreaterThanOrEqual(280);
		never();
		stuck();
	});

	// the name, the short id and the full id of one container were three locks
	it('holds one container however it is named', async () => {
		docker();
		const byName = held(await resourcesOf('docker.container.action', { id: 'web' }));
		for (const ref of ['f3a9c0d1e2b4', FULL])
			expect(claimResources(await resourcesOf('docker.container.action', { id: ref }))).toEqual({
				busy: 'web'
			});
		// a new container of that name waits for the one being removed
		expect(claimResources(await resourcesOf('docker.container.create', { name: 'web' }))).toEqual({
			busy: 'web'
		});
		byName();
		held(await resourcesOf('docker.container.action', { id: FULL }))();
	});

	// a stack update ran under a restart of one of its containers
	it('keeps stack ops and ops on its containers apart; containers of one stack go on', async () => {
		docker();
		const web = held(await resourcesOf('docker.container.action', { id: 'web' }));
		const db = held(await resourcesOf('docker.container.action', { id: 'db' }));
		expect(claimResources(await resourcesOf('docker.compose', { project: 'blog' }))).toEqual({
			busy: 'blog'
		});
		web();
		expect(claimResources(await resourcesOf('docker.compose', { project: 'blog' }))).toEqual({
			busy: 'blog'
		});
		db();
		const stack = held(await resourcesOf('docker.compose', { project: 'blog' }));
		expect(claimResources(await resourcesOf('docker.container.action', { id: 'db' }))).toEqual({
			busy: 'blog'
		});
		stack();
		held(await resourcesOf('docker.container.action', { id: 'db' }))();
	});

	// regression: an unknown reference held only `container:<ref>`, so a create of that name ran
	// beside an op on it; one Docker could not be asked about held nothing anyone else held
	it('holds an unknown reference by name too, and Docker alone when Docker did not answer', async () => {
		docker();
		expect(keys(await resourcesOf('docker.container.action', { id: 'gone' }))).toEqual([
			'container:gone',
			'container-name:gone',
			'~docker'
		]);
		const creating = held(await resourcesOf('docker.container.create', { name: 'gone' }));
		expect(claimResources(await resourcesOf('docker.container.action', { id: 'gone' }))).toEqual({
			busy: 'gone'
		});
		creating();
		lockResolvers.container = () => Promise.reject(new Error('docker: connection refused'));
		const blind = held(await resourcesOf('docker.container.action', { id: 'f3a9c0d1e2b4' }));
		docker();
		expect(claimResources(await resourcesOf('docker.container.action', { id: 'web' }))).toEqual({
			busy: 'Docker'
		});
		blind();
	});
});

// pulls, removals, volume and network changes and prunes ran beside each other and beside the
// containers that use them
describe('image, volume and network locks', () => {
	const resolve = { ...lockResolvers };
	afterEach(() => Object.assign(lockResolvers, resolve));
	const NGINX = 'sha256:' + 'a'.repeat(64);
	const images: Record<string, { id: string; tags: string[] }> = {
		[NGINX]: { id: NGINX, tags: ['nginx:latest', 'nginx:1.27'] },
		'nginx:1.27': { id: NGINX, tags: ['nginx:latest', 'nginx:1.27'] }
	};
	const docker = () => {
		lockResolvers.container = () => Promise.resolve(null);
		lockResolvers.image = (ref) => Promise.resolve(images[ref] ?? null);
	};

	it('names one image however it is written', () => {
		expect(imageRef('nginx')).toBe('nginx:latest');
		expect(imageRef('docker.io/library/nginx')).toBe('nginx:latest');
		expect(imageRef('ghcr.io/acme/app:2')).toBe('ghcr.io/acme/app:2');
		expect(imageRef('localhost:5000/app')).toBe('localhost:5000/app:latest');
		expect(imageRef('nginx@sha256:abc')).toBe('nginx@sha256:abc');
	});

	it('refuses removing an image by id while a tag of it is pulled', async () => {
		docker();
		const pull = held(await resourcesOf('docker.image.pull', { image: 'docker.io/library/nginx' }));
		expect(claimResources(await resourcesOf('docker.image.remove', { id: NGINX }))).toEqual({
			busy: 'nginx:latest'
		});
		// a container made from it goes on (it may pull it itself); another image too
		held(await resourcesOf('docker.container.create', { name: 'w', image: 'nginx' }))();
		held(await resourcesOf('docker.image.pull', { image: 'redis:7' }))();
		// the same image pulled twice at once (two containers made from it) is not refused
		held(await resourcesOf('docker.image.pull', { image: 'nginx:latest' }))();
		pull();
		// nor is the image a build is about to give its name
		const tag = 'localhost/atc-build/blog:20261228-101500';
		const build = held(
			await resourcesOf('docker.image.build', { context: '/srv/x', dockerfile: 'Dockerfile', tag })
		);
		expect(claimResources(await resourcesOf('docker.image.remove', { id: tag }))).toHaveProperty(
			'busy'
		);
		build();
		const ensure = held(await resourcesOf('docker.network.ensure', { name: 'atc' }));
		held(await resourcesOf('docker.network.ensure', { name: 'atc' }))();
		expect(claimResources(await resourcesOf('docker.network.remove', { name: 'atc' }))).toEqual({
			busy: 'atc'
		});
		ensure();
	});

	it('keeps a volume and a network while a container is made with them', async () => {
		docker();
		const create = held(
			await resourcesOf('docker.container.create', {
				name: 'db',
				image: 'postgres:18',
				volumes: [{ name: 'pg-data', path: '/var/lib/postgresql' }],
				network: 'atc',
				extraNetworks: ['backend']
			})
		);
		expect(claimResources(await resourcesOf('docker.volume.remove', { name: 'pg-data' }))).toEqual({
			busy: 'pg-data'
		});
		expect(claimResources(await resourcesOf('docker.network.remove', { name: 'backend' }))).toEqual(
			{ busy: 'backend' }
		);
		// a second container on the same volume and network is not held up
		held(
			await resourcesOf('docker.container.create', {
				name: 'db2',
				image: 'postgres:18',
				volumes: [{ name: 'pg-data', path: '/x' }],
				network: 'atc'
			})
		)();
		create();
		// a rename holds both names
		const rename = held(
			await resourcesOf('docker.network.update', { name: 'backend', newName: 'back' })
		);
		expect(claimResources(await resourcesOf('docker.network.create', { name: 'back' }))).toEqual({
			busy: 'back'
		});
		rename();
	});

	it('runs a prune alone', async () => {
		docker();
		const prune = held(await resourcesOf('docker.prune', { what: 'volumes' }));
		expect(claimResources(await resourcesOf('docker.volume.create', { name: 'v' }))).toEqual({
			busy: 'Docker'
		});
		prune();
		const create = held(await resourcesOf('docker.volume.create', { name: 'v' }));
		expect(claimResources(await resourcesOf('docker.prune', { what: 'images' }))).toEqual({
			busy: 'Docker'
		});
		create();
	});
});

/**
 * The ops that hold no resource: they read, they take their turn some other way (a lock of their own
 * area, the queue of the panel), or two at once do no harm.
 */
const HOLD_NOTHING: Record<string, string> = {
	agent: 'cancel ping',
	apps: 'secure',
	caddy:
		'access.clear access.read authority cert.remove cert.renew certs certs.prune certs.sync config.check config.load config.part filter.install filter.remove filter.status logs.age status',
	deps: 'status',
	disk: 'parts',
	docker:
		'buildCache compose.review container.inspect container.stopAsked containers dataKinds events.follow fence image.config image.saved image.search image.tags image.updates images install logs logs.follow networks registries.set registry.check stats status volumeData volumes',
	events: 'follow',
	fail2ban: 'ban config.set install set status',
	firewall: 'rule.add rule.delete set status',
	fs: 'chmod chmodTree chown compress delete download du extract hashes list mkdir read realpath rename search stat strayLinks sync transfer uploadBegin uploadChunk uploadEnd write',
	git: 'lfs.ensure',
	job: 'runSteps',
	journal: 'follow query',
	logs: 'clear configure trimApps trimDocker usage',
	mail: 'bans boxes cert.sync queue queue.act reports reports.read sent test unban',
	net: 'listener',
	packages: 'updates upgrade upgrading',
	panel: 'config.set release.remove releases restart update.start update.status',
	php: 'install list remove',
	pm2: 'describe env flush follow list logs save',
	process: 'kill',
	quota: 'enable set status usage',
	rclone: 'install',
	remote: 'check hostKeys install pair unpair',
	remotedisk: 'apply reconnect remove status',
	restic:
		'backup cache check dump forget-snapshots init install open repair restore snapshot snapshot-list stats status unlock wipe',
	rewind: 'binlogEnd pieces',
	runtime: 'install list remove resolve',
	service: 'get list',
	sqlite: 'copies putBack',
	ssh: 'config config.set keys.add keys.list keys.remove',
	system:
		'disks info patchRuns poweroff processes reboot selfUsage setAutoUpdates setDns setHostname setLocale setMemoryGuard setNtp setPatchTime setSwap setSwappiness setTimezone settings stats unitRestarts',
	tasks: 'crontabDisable crontabs output runs start stop sync',
	terminal: 'attach close input list open resize',
	undo: 'ack keep now',
	users: 'create delete groups list setPassword setSudo',
	vpn: 'apply install peers remove status',
	walls: 'apply status'
};

// regression: an op nobody had thought about held nothing, and nothing said so
it('every op either holds a resource or is known to hold none', () => {
	const none = Object.entries(HOLD_NOTHING).flatMap(([area, names]) =>
		names.split(' ').map((n) => `${area}.${n}`)
	);
	expect([...Object.keys(LOCKS), ...none].sort()).toEqual(Object.keys(ops).sort());
});
