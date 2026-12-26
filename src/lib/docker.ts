// Pure helpers for the Docker pages: state tones, port and image formatting, dialog states.
import type { Tone } from '#lib/components/app/tone.js';
import { track } from '#lib/loading.svelte.js';
import * as m from '#lib/paraglide/messages.js';

/** `name[:tag]` or `host[:port]/path[:tag][@digest]`, no spaces or shell characters. */
export const IMAGE_REF = /^[a-z0-9][A-Za-z0-9_.:/@-]{0,199}$/;

/** A Docker Hub repository: no registry host, no tag, no digest ("nginx", "nginx/unit"). */
export const HUB_REPO = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)?$/;

/** The Hub repository a typed reference searches for, or null for registry paths and tags alone. */
export function hubRepo(ref: string): string | null {
	const repo = ref.trim().split('@')[0]?.split(':')[0] ?? '';
	return repo.length >= 2 && !repo.includes('.') && HUB_REPO.test(repo) ? repo : null;
}

export const imageRef = (name: string, tag: string): string => (tag ? `${name}:${tag}` : name);

export type HubTag = { name: string; updatedAt: string | null };
/** Null when the tags could not be fetched (offline, unknown repository). */
export async function fetchImageTags(name: string): Promise<HubTag[] | null> {
	try {
		const res = await track(fetch(`/api/docker/tags?image=${encodeURIComponent(name)}`));
		if (!res.ok) return null;
		return ((await res.json()) as { tags: HubTag[] }).tags;
	} catch {
		return null;
	}
}

export type VolumeOption = { name: string; driver: string; inUse: boolean };
export async function fetchVolumes(): Promise<VolumeOption[] | null> {
	try {
		const res = await track(fetch('/api/docker/volumes'));
		if (!res.ok) return null;
		return ((await res.json()) as { volumes: VolumeOption[] }).volumes;
	} catch {
		return null;
	}
}

/** Creates a named volume; the message is the server's reason when it refused. */
export async function requestVolume(
	name: string
): Promise<{ ok: true } | { ok: false; message: string }> {
	try {
		const res = await track(
			fetch('/api/docker/volumes', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name })
			})
		);
		if (res.ok) return { ok: true };
		const body = (await res.json().catch(() => ({}))) as { message?: string };
		return { ok: false, message: body.message ?? m.form_failed() };
	} catch {
		// the browser's own words ("Failed to fetch") are in its language, not the panel's (review)
		return { ok: false, message: m.form_send_failed() };
	}
}

export const PRUNE_KINDS = [
	'images',
	'unusedImages',
	'buildCache',
	'containers',
	'volumes',
	'all'
] as const;
export type PruneKind = (typeof PRUNE_KINDS)[number];

export type ContainerSummary = {
	id: string;
	name: string;
	image: string;
	state: string;
	status: string;
	/** Created by the panel for a database: edited and removed from the Databases page. */
	managed: boolean;
	databaseId: string | null;
	/** The compose project (stack) the container belongs to. */
	stack: string | null;
	ports: readonly { ip?: string | null; host: number | null; container: number; proto: string }[];
	stats: { cpuPct: number; memoryBytes: number } | null;
	/** Null when no site can be bound to it (a database). */
	target: SiteTarget | null;
	sites: readonly LinkedSite[];
	/** A newer image than the one it runs is on disk. */
	imageUpdate: boolean;
	/** Created in the panel: it can be recreated with everything it was created with. */
	own: boolean;
};
export type ImageSummary = {
	id: string;
	name: string;
	size: number;
	created: string;
	dangling: boolean;
	inUse: boolean;
};
export type VolumeSummary = {
	name: string;
	driver: string;
	mountpoint: string;
	inUse: boolean;
};
export type NetworkSummary = {
	id: string;
	name: string;
	driver: string;
	subnet: string | null;
	internal: boolean;
	containers: readonly string[];
	builtin: boolean;
	managed: boolean;
};
export type StackSummary = {
	name: string;
	updatedAt: string;
	services: readonly string[];
	containers: readonly Pick<
		ContainerSummary,
		'id' | 'name' | 'state' | 'target' | 'sites' | 'imageUpdate'
	>[];
};
export const RESTART_POLICIES = ['unless-stopped', 'always', 'on-failure', 'no'] as const;
export type RestartPolicy = (typeof RESTART_POLICIES)[number];
/** The create/edit dialog fields; textareas hold one entry per line. */
export type ContainerForm = {
	image: string;
	ports: string;
	env: string;
	volumes: string;
	/** Command line; empty runs the image's default. */
	command: string;
	restartPolicy: RestartPolicy;
	networks: string[];
	/** MB; empty for no limit. */
	memoryMb: string;
	/** Processor cores, a fraction allowed; empty for no limit. */
	cpus: string;
};
/** An account of a private image registry as the page shows it. */
export type RegistryAccountView = { host: string; user: string; checkedAt: string };
export const STACK_VERBS = ['up', 'down', 'update', 'restart'] as const;
export type StackVerb = (typeof STACK_VERBS)[number];
/** Label compose puts on every container of a project. */
export const COMPOSE_LABEL = 'com.docker.compose.project';
export const SERVICE_LABEL = 'com.docker.compose.service';
const ONE_OFF_LABEL = 'com.docker.compose.oneoff';

/** `<compose project>/<service>` or a container name. */
export const CONTAINER_REF =
	/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}(\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127})?$/;

/**
 * What a site remembers of its container. Compose may give the container of a service another name
 * and always gives it another id, so a service is remembered by its project and name.
 */
export function containerRef(c: { name: string; labels: Record<string, string> }): string {
	const project = c.labels[COMPOSE_LABEL];
	const service = c.labels[SERVICE_LABEL];
	return project && service && c.labels[ONE_OFF_LABEL] !== 'True'
		? `${project}/${service}`
		: c.name;
}

/** Ports of programs that do not speak HTTP: databases, caches, queues, mail, remote shells. */
const NOT_WEB = new Set([
	21, 22, 25, 53, 110, 143, 389, 465, 587, 636, 993, 995, 1433, 1521, 1883, 2181, 3306, 3389, 4222,
	5432, 5672, 6379, 6432, 8883, 9042, 9092, 11211, 26379, 27017, 33060
]);
/** Offered first when an image exposes several ports. */
const USUAL_WEB = [80, 8080, 3000, 8000, 5000, 8888];

/**
 * Ports a site can be opened on, the likeliest first; null for a container that only serves
 * something else (a database). Empty when nothing is known: the port is then typed in.
 */
export function webPorts(ports: readonly { container: number; proto: string }[]): number[] | null {
	const tcp = [...new Set(ports.filter((p) => p.proto === 'tcp').map((p) => p.container))];
	const web = tcp.filter((p) => !NOT_WEB.has(p));
	if (tcp.length > 0 && web.length === 0) return null;
	const rank = (p: number) => USUAL_WEB.indexOf(p) + 1 || (p === 443 || p === 8443 ? 99 : 50);
	return web.sort((a, b) => rank(a) - rank(b) || a - b);
}

/** A container a site can be bound to. */
export type SiteTarget = { ref: string; name: string; ports: number[] };
/** A site that shows a container to the outside. */
export type LinkedSite = {
	id: string;
	name: string;
	domains: string[];
	enabled: boolean;
	url: string | null;
};

export const STACK_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
export { MAIL_STACK } from '#lib/shared/mail-stack.js';

/** Docker refuses to combine these two with any other network. */
const SOLO_NETWORKS: readonly string[] = ['host', 'none'];
export const networksCombine = (names: readonly string[]): boolean =>
	names.length < 2 || !names.some((n) => SOLO_NETWORKS.includes(n));

/** The selection after `name` is ticked or unticked; `host` and `none` always stand alone. */
export function toggleNetwork(selected: readonly string[], name: string): string[] {
	if (selected.includes(name)) return selected.filter((n) => n !== name);
	if (SOLO_NETWORKS.includes(name)) return [name];
	return [...selected.filter((n) => !SOLO_NETWORKS.includes(n)), name];
}

/** Arguments as one command line that `splitArgs` reads back unchanged. */
export const formatArgs = (args: readonly string[]): string =>
	args.map((a) => (/^[\w./:=@%+,-]+$/.test(a) ? a : `"${a.replace(/[\\"]/g, '\\$&')}"`)).join(' ');

/** Prefills the edit dialog from the engine's view of a container. */
export function containerForm(detail: {
	image: string;
	ports: readonly { host: number | null; container: number; proto: string }[];
	env: readonly string[];
	imageEnv: readonly string[];
	cmd: readonly string[];
	mounts: readonly { type: string; source: string; destination: string }[];
	restartPolicy: string;
	networks: readonly string[];
	memoryBytes?: number;
	nanoCpus?: number;
}): ContainerForm {
	const seen = new Set<string>();
	for (const p of detail.ports)
		if (p.host) seen.add(`${p.host}:${p.container}${p.proto === 'udp' ? '/udp' : ''}`);
	const policy = RESTART_POLICIES.find((p) => p === detail.restartPolicy) ?? 'unless-stopped';
	return {
		image: detail.image,
		ports: [...seen].join('\n'),
		// defaults of the current image stay out: written back, they would pin PATH or PG_VERSION of the
		// old version on an upgraded image
		env: detail.env.filter((e) => !detail.imageEnv.includes(e)).join('\n'),
		volumes: detail.mounts
			.filter((m) => m.type === 'volume')
			.map((m) => `${m.source}:${m.destination}`)
			.join('\n'),
		command: formatArgs(detail.cmd),
		restartPolicy: policy,
		networks: detail.networks.length > 0 ? [...detail.networks] : ['atc'],
		memoryMb: detail.memoryBytes ? String(Math.round(detail.memoryBytes / 1024 / 1024)) : '',
		cpus: detail.nanoCpus ? String(detail.nanoCpus / 1e9) : ''
	};
}

/** Env entries whose value is hidden until revealed: passwords, tokens, keys. */
export const SECRET_ENV = /(PASS|SECRET|TOKEN|KEY|PWD|CREDENTIAL)/i;
export function splitEnv(
	env: readonly string[]
): { key: string; value: string; secret: boolean }[] {
	return env.map((e) => {
		const i = e.indexOf('=');
		const key = i < 0 ? e : e.slice(0, i);
		return { key, value: i < 0 ? '' : e.slice(i + 1), secret: SECRET_ENV.test(key) };
	});
}

export type ActiveDocker =
	| null
	| { kind: 'restart' | 'stop' | 'start' | 'remove'; container: ContainerSummary }
	| { kind: 'edit'; container: ContainerSummary; form: ContainerForm }
	| { kind: 'pull' }
	| { kind: 'create' }
	| { kind: 'removeImage'; image: ImageSummary }
	| { kind: 'removeVolume'; volume: VolumeSummary }
	| { kind: 'createVolume' }
	| { kind: 'createNetwork' }
	| { kind: 'removeNetwork'; network: NetworkSummary }
	| { kind: 'editNetwork'; network: NetworkSummary }
	| { kind: 'createStack' }
	| { kind: 'editStack'; stack: StackSummary }
	| { kind: 'stackVerb'; stack: StackSummary; verb: StackVerb }
	| { kind: 'deleteStack'; stack: StackSummary }
	| { kind: 'prune' }
	| { kind: 'addRegistry' }
	| { kind: 'removeRegistry'; registry: RegistryAccountView }
	/** Bind a site to one of these: a container, or the services of a stack. */
	| { kind: 'addSite'; targets: readonly SiteTarget[] }
	/** Pull the image again and recreate the container from it. */
	| { kind: 'update'; container: ContainerSummary }
	/** The container's log, live, without leaving the list. */
	| { kind: 'logs'; container: ContainerSummary };

/** The services of a stack a site can be bound to. */
export function stackTargets(s: StackSummary): SiteTarget[] {
	const out = new Map<string, SiteTarget>();
	for (const { target } of s.containers) if (target) out.set(target.ref, target);
	return [...out.values()];
}

/** The sites of all services of a stack, each once. */
export const stackSites = (s: StackSummary): LinkedSite[] => [
	...new Map(s.containers.flatMap((c) => c.sites).map((x) => [x.id, x])).values()
];

export type StateKey = 'running' | 'restarting' | 'paused' | 'created' | 'exited' | 'dead';

export function stateKey(state: string): StateKey {
	switch (state) {
		case 'running':
		case 'restarting':
		case 'paused':
		case 'created':
		case 'dead':
			return state;
		default:
			return 'exited';
	}
}

const tones: Record<StateKey, Tone> = {
	running: 'ok',
	restarting: 'warn',
	paused: 'warn',
	created: 'info',
	exited: 'muted',
	dead: 'err'
};
export const stateTone = (state: string): Tone => tones[stateKey(state)];

export const isRunning = (state: string): boolean => state === 'running' || state === 'restarting';

/** "5432→5432" per published port; ports with no host binding are left out. */
export function formatPorts(
	ports: readonly { host: number | null; container: number; proto: string }[]
): string[] {
	const seen = new Set<string>();
	for (const p of ports) {
		if (!p.host) continue;
		seen.add(`${p.host}→${p.container}${p.proto === 'udp' ? '/udp' : ''}`);
	}
	return [...seen];
}

/**
 * Containers whose ports are published on every address. Docker forwards those before the firewall
 * rules are asked, so its "deny" does not cover them.
 */
export function openToInternet(
	containers: readonly {
		name: string;
		state: string;
		ports: readonly { ip: string | null; host: number | null; container: number; proto: string }[];
	}[]
): { name: string; ports: string[] }[] {
	return containers
		.filter((c) => c.state === 'running')
		.map((c) => ({
			name: c.name,
			ports: formatPorts(c.ports.filter((p) => !/^(127\.|::1$)/.test(p.ip ?? '')))
		}))
		.filter((c) => c.ports.length > 0);
}

/** Image shown in lists: its first tag, or the short id for an untagged one. */
export const imageName = (tags: readonly string[], id: string): string => tags[0] ?? id;

/** An image is in use when a container's image reference equals one of its tags or its id. */
export function imageInUse(
	image: { id: string; tags: readonly string[] },
	containers: readonly { image: string }[]
): boolean {
	return containers.some(
		(c) => image.tags.includes(c.image) || c.image === image.id || image.id.startsWith(c.image)
	);
}

/** Environment variable names only: values can hold secrets and never reach the page. */
export const envNames = (env: readonly string[]): string[] =>
	env.map((e) => e.slice(0, Math.max(e.indexOf('='), 0) || e.length));

export type PruneImpact = {
	images: { count: number; bytes: number };
	unusedImages: { count: number; bytes: number };
	/** What builds left behind and none is using now. */
	buildCache: { count: number; bytes: number };
	containers: { count: number };
	/** The unused ones by name, and how many unused ones stay: they belong to an app or a database. */
	volumes: { names: string[]; owned: number };
};

/** One "host:container[/udp]" line → a port mapping; null when the line is not one. */
export function parsePortLine(
	line: string
): { host: number; container: number; proto: 'tcp' | 'udp' } | null {
	const m = /^(\d{1,5}):(\d{1,5})(?:\/(tcp|udp))?$/.exec(line.trim());
	if (!m) return null;
	const host = Number(m[1]);
	const container = Number(m[2]);
	if (host < 1 || host > 65535 || container < 1 || container > 65535) return null;
	return { host, container, proto: (m[3] as 'tcp' | 'udp' | undefined) ?? 'tcp' };
}

/** One "KEY=value" line → [key, value]; null when the key is not an environment name. */
export function parseEnvLine(line: string): [string, string] | null {
	const i = line.indexOf('=');
	if (i <= 0) return null;
	const key = line.slice(0, i).trim();
	if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) return null;
	return [key, line.slice(i + 1)];
}

/** One "volume:/path/in/container" line → a named volume mount; null when malformed. */
export function parseVolumeLine(line: string): { name: string; path: string } | null {
	const i = line.indexOf(':');
	if (i <= 0) return null;
	const name = line.slice(0, i).trim();
	const path = line.slice(i + 1).trim();
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(name) || !path.startsWith('/')) return null;
	return { name, path };
}

/** Non-empty, trimmed lines of a textarea. */
export const textareaLines = (text: string): string[] =>
	text
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0);

/** The compose text of a stack (GET /api/docker/stacks/:name/compose); null when it cannot be read. */
export async function fetchStackCompose(name: string): Promise<string | null> {
	try {
		const res = await track(fetch(`/api/docker/stacks/${encodeURIComponent(name)}/compose`));
		if (!res.ok) return null;
		const body = (await res.json()) as { compose?: unknown };
		return typeof body.compose === 'string' ? body.compose : null;
	} catch {
		return null;
	}
}

/**
 * Whether to say how the containers can be kept running while Docker restarts: Docker runs, says
 * the setting is off, and is not part of a swarm (where it cannot be used). The file of a Docker
 * that was there before the panel is not changed, so this is a suggestion.
 */
export const suggestsKeepRunning = (status: {
	running: boolean;
	keepsRunning?: boolean;
	swarm?: boolean;
}): boolean => status.running && status.keepsRunning === false && status.swarm !== true;
/** The line of `/etc/docker/daemon.json` that keeps them running. */
export const KEEP_RUNNING_SETTING = '"live-restore": true';
