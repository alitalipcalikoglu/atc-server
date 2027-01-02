// The Docker engine of the browser tests: containers, images, volumes and networks in memory, behind
// the agent's own operations. The code of the panel runs the same as on a server, and `checked`
// holds every answer to the table of the agent.
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { answering, following, type Handlers } from '#lib/server/agent/checked.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { fileHandlers } from '#lib/server/docker/compose-fake.js';
import type {
	DockerImage,
	DockerNetwork,
	DockerVolume,
	ImageConfig,
	ImageHit
} from '#lib/server/docker/docker.js';
import { COMPOSE_LABEL, imageInUse } from '#lib/docker.js';
import type { DockerContainer, OpParams, OpResult } from '#lib/shared/agent/ops.js';
import { BUILT_PREFIX } from '#lib/shared/built-image.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { shortName } from '#lib/shared/image-ref.js';

const fakeState = {
	buildCache: { count: 3, bytes: 420_000_000 },
	installed: true,
	containers: new Map<string, DockerContainer>([
		[
			'c0ffee000001',
			{
				id: 'c0ffee000001',
				name: 'atc-pg',
				image: 'postgres:18',
				state: 'running',
				status: 'Up 3 hours',
				created: '2026-12-14T10:00:00.000Z',
				labels: { 'atc.managed': 'true' },
				ports: [{ ip: '127.0.0.1', host: 5432, container: 5432, proto: 'tcp' }],
				managed: true,
				composeProject: null,
				addresses: [],
				hostNetwork: false,
				imageUpdate: false
			}
		],
		[
			'c0ffee000002',
			{
				id: 'c0ffee000002',
				name: 'legacy-web',
				image: 'nginx:1.27',
				state: 'exited',
				status: 'Exited (0) 2 days ago',
				created: '2026-12-10T10:00:00.000Z',
				labels: {},
				ports: [],
				managed: false,
				composeProject: null,
				addresses: [],
				hostNetwork: false,
				imageUpdate: false
			}
		],
		[
			'c0ffee000003',
			{
				id: 'c0ffee000003',
				name: 'e2e-web',
				image: 'nginx:1.27',
				state: 'running',
				status: 'Up 5 minutes',
				created: '2026-12-14T11:00:00.000Z',
				labels: { 'atc.kind': 'container' },
				ports: [{ ip: '127.0.0.1', host: 8080, container: 80, proto: 'tcp' }],
				managed: false,
				composeProject: null,
				addresses: [],
				hostNetwork: false,
				imageUpdate: false
			}
		],
		[
			'c0ffee000004',
			{
				id: 'c0ffee000004',
				name: 'e2e-trash',
				image: 'nginx:1.27',
				state: 'exited',
				status: 'Exited (137) 1 hour ago',
				created: '2026-12-13T11:00:00.000Z',
				labels: {},
				ports: [],
				managed: false,
				composeProject: null,
				addresses: [],
				hostNetwork: false,
				imageUpdate: false
			}
		]
	]),
	images: [
		{
			id: 'aaaaaaaaaaaa',
			tags: ['postgres:18'],
			size: 420_000_000,
			created: '2026-12-01T00:00:00.000Z',
			dangling: false
		},
		{
			id: 'dddddddddddd',
			tags: ['nginx:1.27'],
			size: 190_000_000,
			created: '2026-11-20T00:00:00.000Z',
			dangling: false
		},
		{
			id: 'cccccccccccc',
			tags: ['busybox:1.37'],
			size: 4_000_000,
			created: '2026-11-10T00:00:00.000Z',
			dangling: false
		},
		{
			id: 'bbbbbbbbbbbb',
			tags: [],
			size: 90_000_000,
			created: '2026-11-01T00:00:00.000Z',
			dangling: true
		}
	] as DockerImage[],
	volumes: [
		{
			name: 'atc-pg-data',
			driver: 'local',
			mountpoint: '/var/lib/docker/volumes/atc-pg-data/_data',
			created: '2026-12-01T00:00:00.000Z',
			labels: {},
			inUse: true
		},
		{
			name: 'e2e-unused',
			driver: 'local',
			mountpoint: '/var/lib/docker/volumes/e2e-unused/_data',
			created: '2026-12-02T00:00:00.000Z',
			labels: {},
			inUse: false
		},
		{
			name: 'orphan',
			driver: 'local',
			mountpoint: '/var/lib/docker/volumes/orphan/_data',
			created: null,
			labels: {},
			inUse: false
		}
	] as DockerVolume[],
	networks: [
		{
			id: 'bbbbbb000001',
			name: 'bridge',
			driver: 'bridge',
			scope: 'local',
			internal: false,
			subnet: '172.17.0.0/16',
			containers: ['legacy-web'],
			builtin: true,
			managed: false
		},
		{
			id: 'aaaaaa000001',
			name: 'atc',
			driver: 'bridge',
			scope: 'local',
			internal: false,
			subnet: '172.18.0.0/16',
			// long on purpose: the list must not squeeze the name column
			containers: [
				'atc-pg',
				'e2e-web',
				...Array.from({ length: 8 }, (_, i) => `e2e-network-member-${i}`)
			],
			builtin: false,
			managed: true
		},
		{
			id: 'eeeeee000001',
			name: 'e2e-idle',
			driver: 'bridge',
			scope: 'local',
			internal: true,
			subnet: '172.19.0.0/16',
			containers: [],
			builtin: false,
			managed: true
		}
	] as DockerNetwork[]
};

/** Ids of fake containers never repeat, even after removals. */
let fakeSeq = 0;

/** Test seam. */
export function fakeDocker(): typeof fakeState {
	return fakeState;
}

/** The volumes of each container, by its name: the engine keeps a volume a container uses. */
const mounted = new Map<string, string[]>([
	['atc-pg', ['atc-pg-data']],
	['e2e-web', ['atc-pg-data']]
]);
/** A container is gone: its networks let go of it, and its volumes when no other uses them. */
function forget(c: DockerContainer): void {
	fakeState.containers.delete(c.id);
	fakeMade.delete(c.name);
	const had = mounted.get(c.name) ?? [];
	mounted.delete(c.name);
	const still = new Set([...mounted.values()].flat());
	for (const v of fakeState.volumes)
		if (had.includes(v.name) && !still.has(v.name)) v.inUse = false;
	for (const n of fakeState.networks) n.containers = n.containers.filter((x) => x !== c.name);
}

/** What a container was created with, by name. */
const fakeMade = new Map<string, OpParams<'docker.container.create'>>();
/** The engine accepts an id or a container name. */
function fakeFind(ref: string): DockerContainer | undefined {
	return (
		fakeState.containers.get(ref) ?? [...fakeState.containers.values()].find((c) => c.name === ref)
	);
}

/** A container (and its volume) appears, running. */
function addContainer(spec: {
	name: string;
	image: string;
	volume: string | null;
	port: number | null;
	containerPort: number;
	labels: Record<string, string>;
	composeProject?: string;
	/** A port inside that is not published. */
	exposed?: number;
	imageUpdate?: boolean;
}): void {
	const id = `fake${(++fakeSeq).toString(16).padStart(8, '0')}`;
	fakeState.containers.set(id, {
		id,
		name: spec.name,
		image: spec.image,
		state: 'running',
		status: 'Up 2 minutes',
		created: new Date().toISOString(),
		labels: { 'atc.managed': spec.composeProject ? 'false' : 'true', ...spec.labels },
		ports: spec.port
			? [{ ip: '127.0.0.1', host: spec.port, container: spec.containerPort, proto: 'tcp' }]
			: spec.exposed
				? [{ ip: null, host: null, container: spec.exposed, proto: 'tcp' }]
				: [],
		managed: !spec.composeProject,
		composeProject: spec.composeProject ?? null,
		addresses: ['172.18.0.9'],
		hostNetwork: false,
		imageUpdate: spec.imageUpdate ?? false
	});
	if (!spec.volume) return;
	mounted.set(spec.name, [spec.volume]);
	const there = fakeState.volumes.find((v) => v.name === spec.volume);
	if (there) there.inUse = true;
	else
		fakeState.volumes.push({
			name: spec.volume,
			driver: 'local',
			mountpoint: `/var/lib/docker/volumes/${spec.volume}/_data`,
			created: new Date().toISOString(),
			labels: {},
			inUse: true
		});
}

/** Compose stacks: containers of a project appear and disappear with up/down. */
function composeUp(project: string, services: string[]): void {
	// the data of the project, which stays when it is taken down without its volumes
	const data = `${project}_data`;
	if (services.length && !fakeState.volumes.some((v) => v.name === data))
		fakeState.volumes.push({
			name: data,
			driver: 'local',
			mountpoint: `/var/lib/docker/volumes/${data}/_data`,
			created: new Date().toISOString(),
			labels: { 'com.docker.compose.project': project },
			inUse: true
		});
	for (const svc of services)
		if (!fakeFind(`${project}-${svc}-1`))
			addContainer({
				name: `${project}-${svc}-1`,
				image: `${svc}:latest`,
				volume: null,
				port: null,
				containerPort: 80,
				labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': svc },
				composeProject: project,
				exposed: /^(db|postgres|redis|cache)$/.test(svc) ? 5432 : 80,
				// a service of this name plays the part of one with a newer image on disk
				imageUpdate: svc === 'outdated'
			});
}
/** An image that is on the server from now on. */
function keepImage(tag: string): void {
	if (fakeState.images.some((i) => i.tags.includes(tag))) return;
	fakeState.images.push({
		id: createHash('sha256').update(tag).digest('hex').slice(0, 12),
		tags: [tag],
		size: 12_000_000,
		created: new Date().toISOString(),
		dangling: false
	});
}
/** What an update does: no container of the project runs an old image any more. */
function imagesCurrent(project: string): void {
	for (const c of fakeState.containers.values())
		if (c.composeProject === project) c.imageUpdate = false;
}
function composeDown(project: string, volumes: boolean): void {
	for (const c of [...fakeState.containers.values()])
		if (c.composeProject === project) fakeState.containers.delete(c.id);
	fakeState.volumes = fakeState.volumes.flatMap((v) =>
		v.labels['com.docker.compose.project'] !== project
			? [v]
			: volumes
				? []
				: [{ ...v, inUse: false }]
	);
}

const FAKE_TAGS: Record<string, string[]> = {
	nginx: ['latest', '1.27', '1.27-alpine', '1.26'],
	'nginx/unit': ['latest', '1.34'],
	redis: ['latest', '8', '7.4']
};
const FAKE_CONFIGS: Record<string, Partial<ImageConfig>> = {
	redis: {
		ports: [{ port: 6379, proto: 'tcp' }],
		volumes: ['/data']
	},
	postgres: {
		ports: [{ port: 5432, proto: 'tcp' }],
		volumes: ['/var/lib/postgresql']
	},
	mariadb: { ports: [{ port: 3306, proto: 'tcp' }], volumes: ['/var/lib/mysql'] },
	mysql: { ports: [{ port: 3306, proto: 'tcp' }], volumes: ['/var/lib/mysql'] },
	mongo: { ports: [{ port: 27017, proto: 'tcp' }], volumes: ['/data/configdb', '/data/db'] },
	valkey: { ports: [{ port: 6379, proto: 'tcp' }], volumes: ['/data'] },
	alpine: { shellOnly: true },
	'acme/amd64-only': { supported: false, architectures: ['amd64'] }
};
const FAKE_HITS: ImageHit[] = [
	{ name: 'nginx', description: 'Official build of Nginx.', stars: 21448, official: true },
	{ name: 'nginx/unit', description: 'NGINX Unit app server.', stars: 120, official: false },
	{
		name: 'redis',
		description: 'Redis is an open source key-value store.',
		stars: 13000,
		official: true
	}
];

const OK = { ok: true as const };
const missing = (what: string): AgentError => new AgentError('not_found', `${what} not found`);
const taken = (what: string): AgentError => new AgentError('conflict', `${what} already exists`);
function found(id: string): DockerContainer {
	const c = fakeFind(id);
	if (!c) throw missing(`container ${id}`);
	return c;
}
const running = () => [...fakeState.containers.values()].filter((c) => c.state === 'running');

/** What an image says of itself: PostgreSQL names its major and where it keeps its files. */
function imageEnv(image: string): string[] {
	const major = /(?:^|\/)postgres:(\d+)/.exec(image)?.[1];
	return major ? [`PG_MAJOR=${major}`, `PGDATA=/var/lib/postgresql/${major}/docker`] : [];
}
const imageId = (image: string): string | undefined =>
	fakeState.images.find((i) => i.id === image || i.tags.includes(tagged(image)))?.id;

function inspect(id: string): OpResult<'docker.container.inspect'> {
	const c = found(id);
	const made = fakeMade.get(c.name);
	const up = c.state === 'running';
	return {
		id: c.id,
		name: c.name,
		image: c.image,
		state: c.state,
		status: c.status,
		created: c.created,
		startedAt: up ? '2026-12-14T10:00:00.000Z' : null,
		exitCode: up ? null : 0,
		restartPolicy: 'unless-stopped',
		env: ['POSTGRES_PASSWORD=***', 'PGDATA=/var/lib/postgresql/18/docker'],
		imageEnv: imageEnv(c.image),
		imageId: imageId(c.image),
		cmd: [],
		labels: c.labels,
		ports: c.ports,
		mounts: [
			...(mounted.get(c.name) ?? []).map((source) => ({
				type: 'volume',
				source,
				destination: made?.volumes?.[0]?.path ?? '/var/lib/postgresql'
			})),
			...(made?.binds ?? []).map((b) => ({
				type: 'bind',
				source: b.source,
				destination: b.target
			}))
		],
		networks: made?.network ? [made.network, ...(made.extraNetworks ?? [])] : ['atc'],
		memoryBytes: made?.memoryBytes,
		nanoCpus: made?.nanoCpus,
		tty: false,
		health: up ? 'healthy' : null
	};
}

/** What a try to connect to the port says, with these containers for all the server runs. */
export const fakePortTaken = (port: number): Promise<boolean> =>
	Promise.resolve(running().some((c) => c.ports.some((p) => p.host === port)));

/** Another container that runs has the port: the engine makes the container and cannot start it. */
function portFree(c: DockerContainer): void {
	const mine = c.ports.flatMap((p) => p.host ?? []);
	const other = running().find(
		(x) => x !== c && x.ports.some((p) => p.host !== null && mine.includes(p.host))
	);
	if (other) throw new AgentError('exec_failed', 'port is already allocated');
}

function act({ id, action }: OpParams<'docker.container.action'>): void {
	const c = found(id);
	if (action === 'remove') return forget(c);
	if (action === 'kill' && c.state !== 'running')
		throw new AgentError('conflict', `container ${c.name} is not running`);
	if (action === 'stop' || action === 'kill') {
		if (c.state === 'running') Object.assign(c, { state: 'exited', status: 'Exited (0) just now' });
		return;
	}
	portFree(c);
	Object.assign(c, { state: 'running', status: 'Up 2 minutes' });
}

function create(p: OpParams<'docker.container.create'>): { id: string } {
	if (!fakeState.images.some((i) => i.id === p.image || i.tags.includes(tagged(p.image))))
		throw missing(`image ${p.image}`);
	if (fakeFind(p.name)) throw taken(`container ${p.name}`);
	const nets = [p.network ?? 'atc', ...(p.extraNetworks ?? [])].map(network);
	const port = p.ports?.[0];
	addContainer({
		name: p.name,
		image: p.image,
		volume: p.volumes?.[0]?.name ?? null,
		port: port?.host ?? null,
		containerPort: port?.container ?? 80,
		labels: { ...p.labels, 'atc.restart': p.restartPolicy ?? 'unless-stopped' }
	});
	const c = found(p.name);
	fakeMade.set(p.name, p);
	for (const n of nets) n.containers.push(p.name);
	if (p.start === false) Object.assign(c, { state: 'created', status: 'Created' });
	else
		try {
			portFree(c);
		} catch (e) {
			// never started: the agent leaves no container behind under this name
			forget(c);
			throw e;
		}
	return { id: c.id };
}

function prune({ what, names = [] }: OpParams<'docker.prune'>): OpResult<'docker.prune'> {
	const all = [...fakeState.containers.values()];
	const gone = (deleted: number, reclaimedBytes = 0) => ({ ...OK, reclaimedBytes, deleted });
	if (what === 'buildCache') {
		const was = fakeState.buildCache;
		fakeState.buildCache = { count: 0, bytes: 0 };
		return gone(was.count, was.bytes);
	}
	if (what === 'images' || what === 'unusedImages') {
		const goes = (i: DockerImage) =>
			names.includes(i.id) &&
			(what === 'images'
				? i.dangling && !imageInUse(i, all)
				: !imageInUse(i, all) && !i.tags.some((tag) => tag.startsWith(BUILT_PREFIX)));
		const list = fakeState.images.filter(goes);
		fakeState.images = fakeState.images.filter((i) => !goes(i));
		return gone(
			list.length,
			list.reduce((n, i) => n + i.size, 0)
		);
	}
	if (what === 'volumes') {
		const before = fakeState.volumes.length;
		const stuck = names.filter((n) => n.startsWith('stuck'));
		fakeState.volumes = fakeState.volumes.filter(
			(v) => v.inUse || !names.includes(v.name) || stuck.includes(v.name)
		);
		return {
			...gone(before - fakeState.volumes.length),
			...(stuck.length
				? { failed: stuck.map((name) => ({ name, reason: 'device or resource busy' })) }
				: {})
		};
	}
	const list = all.filter(
		(c) => names.includes(c.id) && c.state !== 'running' && !c.labels['atc.database']
	);
	for (const c of list) forget(c);
	return gone(list.length);
}

const tagged = (image: string) => (image.includes(':') ? image : `${image}:latest`);
/** The networks the agent never touches: the engine's own, and the panel's. */
const kept = (name: string) => name === 'atc' || BUILTIN.has(name);
const BUILTIN = new Set(['bridge', 'host', 'none']);
const inUse = (what: string) => new AgentError('conflict', `${what} is in use`);

function network(name: string): DockerNetwork {
	const n = fakeState.networks.find((x) => x.name === name);
	if (!n) throw missing(`network ${name}`);
	return n;
}

function addNetwork(name: string, internal: boolean): DockerNetwork {
	const n: DockerNetwork = {
		id: `n${(++fakeSeq).toString(16).padStart(11, '0')}`,
		name,
		driver: 'bridge',
		scope: 'local',
		internal,
		subnet: `172.${20 + fakeState.networks.length}.0.0/16`,
		containers: [],
		builtin: false,
		managed: true
	};
	fakeState.networks.push(n);
	return n;
}

const handlers: Handlers = {
	'docker.status': () => ({
		installed: fakeState.installed,
		running: fakeState.installed,
		version: fakeState.installed ? '29.10.2' : null,
		apiVersion: fakeState.installed ? '1.57' : null,
		containers: { total: fakeState.containers.size, running: running().length },
		images: fakeState.images.length,
		keepsRunning: true,
		swarm: false
	}),
	'docker.install': (_p, say) => {
		say('log', { line: '$ apt-get install docker-ce' });
		fakeState.installed = true;
		say('log', { line: 'docker 29.10.2 installed' });
		return { ...OK, version: '29.10.2' };
	},
	'docker.containers': ({ all }) => {
		if (!fakeState.installed) throw new AgentError('exec_failed', 'cannot connect to Docker');
		return { containers: all ? [...fakeState.containers.values()] : running() };
	},
	'docker.container.inspect': ({ id }) => inspect(id),
	'docker.container.action': (p) => (act(p), OK),
	'docker.fence': () => OK,
	'docker.container.rename': ({ id, name }) => {
		if (fakeFind(name)) throw taken(`container ${name}`);
		const c = found(id);
		const made = fakeMade.get(c.name);
		fakeMade.delete(c.name);
		if (made) fakeMade.set(name, made);
		const had = mounted.get(c.name);
		mounted.delete(c.name);
		if (had) mounted.set(name, had);
		for (const n of fakeState.networks)
			n.containers = n.containers.map((x) => (x === c.name ? name : x));
		c.name = name;
		return OK;
	},
	'docker.container.create': (p) => ({ ...OK, ...create(p) }),
	'docker.logs': () => ({
		lines: [
			{ stream: 'out', line: 'database system is ready to accept connections' },
			{ stream: 'err', line: 'LOG:  checkpoint starting: time' }
		]
	}),
	'docker.stats': () => ({
		stats: running().map((c) => ({
			id: c.id,
			cpuPct: 1.5,
			memoryBytes: 150_000_000
		}))
	}),
	'docker.images': () => ({ images: [...fakeState.images] }),
	'docker.image.pull': async ({ image }, say) => {
		say('progress', { status: `Pulling ${image}` });
		say('progress', { status: 'Status: Downloaded newer image' });
		keepImage(tagged(image));
		await sleep(1);
		return { ...OK, image };
	},
	'docker.image.build': async ({ dockerfile, tag }, say) => {
		say('log', { line: `#1 [internal] load build definition from ${dockerfile}` });
		say('log', { line: `#9 naming to ${tag} done` });
		keepImage(tag);
		await sleep(1);
		return { ...OK, image: tag, bases: {} };
	},
	'docker.image.saved': () => ({ tag: null, content: null, problem: null }),
	'docker.image.load': ({ tag }) => {
		keepImage(tag);
		return { ...OK, image: tag };
	},
	'docker.image.remove': ({ id }) => {
		const img = fakeState.images.find((i) => i.id === id || i.tags.includes(id));
		if (!img) throw missing(`image ${id}`);
		if (imageInUse(img, [...fakeState.containers.values()])) throw inUse(`image ${id}`);
		fakeState.images = fakeState.images.filter((i) => i !== img);
		return OK;
	},
	'docker.image.tags': ({ name }) => ({
		tags: (FAKE_TAGS[name] ?? []).map((t) => ({
			name: t,
			updatedAt: '2026-12-01T00:00:00.000Z'
		}))
	}),
	'docker.image.config': ({ image, local }) => {
		const id = imageId(image);
		if (local && !id) throw missing(`image ${image}`);
		const config = FAKE_CONFIGS[shortName(image)] ?? (id ? {} : undefined);
		if (!config) throw missing(`image ${image}`);
		return {
			supported: true,
			architectures: ['arm64'],
			shellOnly: false,
			env: imageEnv(image),
			id,
			ports: [],
			volumes: [],
			...config
		};
	},
	'docker.image.search': ({ term }) => ({
		images: FAKE_HITS.filter((i) => i.name.includes(term.toLowerCase()))
	}),
	'docker.volumeData': ({ names }) => ({ volumes: names.map((name) => ({ name, holds: null })) }),
	'docker.volumes': () => ({ volumes: [...fakeState.volumes] }),
	'docker.volume.create': ({ name, stack, folder }) => {
		// the engine takes a name that is there for the same volume and says so with a yes
		if (!fakeState.volumes.some((v) => v.name === name))
			fakeState.volumes.push({
				name,
				driver: 'local',
				mountpoint: `/var/lib/docker/volumes/${name}/_data`,
				created: new Date().toISOString(),
				labels: stack ? { [COMPOSE_LABEL]: stack } : {},
				inUse: false
			});
		return { ...OK, name, ...(folder ? { mount: null } : {}) };
	},
	'docker.volume.remove': ({ name }) => {
		const v = fakeState.volumes.find((x) => x.name === name);
		if (!v) throw missing(`volume ${name}`);
		if (v.inUse) throw inUse(`volume ${name}`);
		fakeState.volumes = fakeState.volumes.filter((v) => v.name !== name);
		return OK;
	},
	'docker.networks': ({ containers }) => ({
		networks: fakeState.networks.map((n) => (containers === false ? { ...n, containers: [] } : n))
	}),
	'docker.network.ensure': ({ name }) => {
		const there = fakeState.networks.find((n) => n.name === name);
		return { ...OK, id: (there ?? addNetwork(name, false)).id, created: !there };
	},
	'docker.network.create': ({ name, internal = false }) => {
		if (fakeState.networks.some((n) => n.name === name)) throw taken(`network ${name}`);
		return { ...OK, id: addNetwork(name, internal).id };
	},
	'docker.network.update': ({ name, internal, newName = name }) => {
		if (kept(name)) throw new AgentError('forbidden', `${name} cannot be changed`);
		if (newName !== name && kept(newName))
			throw new AgentError('conflict', `${newName} is reserved`);
		const n = network(name);
		if (n.containers.length > 0) throw inUse(`network ${name}`);
		if (newName !== name && fakeState.networks.some((x) => x.name === newName))
			throw taken(`network ${newName}`);
		Object.assign(n, { internal, name: newName });
		return { ...OK, id: n.id };
	},
	'docker.network.remove': ({ name }) => {
		if (kept(name)) throw new AgentError('forbidden', `${name} cannot be removed`);
		if (network(name).containers.length > 0) throw inUse(`network ${name}`);
		fakeState.networks = fakeState.networks.filter((n) => n.name !== name);
		return OK;
	},
	'docker.buildCache': () => fakeState.buildCache,
	'docker.prune': prune,
	'docker.registries.set': () => OK,
	'docker.registry.check': ({ password }) => {
		if (password === 'wrong-password')
			throw new AgentError('exec_failed', 'the registry refused the login');
		return OK;
	},
	'docker.dataKinds': () => ({ kinds: [], unread: [], cut: [] }),
	'docker.volume.hold': () => ({ held: true }),
	...fileHandlers({ found, up: composeUp, down: composeDown, current: imagesCurrent }),
	'docker.events.follow': (_p, say, signal) =>
		following(signal, () => {
			const tell = (): void => say('log', { type: 'container' });
			watchers.add(tell);
			return () => watchers.delete(tell);
		}),
	'docker.logs.follow': (_p, say, signal) =>
		following(signal, () => {
			let n = 0;
			const t = setInterval(() => say('log', { stream: 'out', line: `tick ${++n}` }), 500);
			return () => clearInterval(t);
		})
};

/** Who follows what happens to the containers. */
const watchers = new Set<() => void>();
const CHANGES = /^docker\.(?:container\.(?:action|create|rename)|compose|prune)$/;
const engine = answering(handlers);

export const fakeAgent: AgentLike = {
	async call(op, params, opts) {
		const answer = await engine.call(op, params, opts);
		if (CHANGES.test(op)) for (const tell of watchers) tell();
		return answer;
	}
};
