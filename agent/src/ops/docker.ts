// Docker through the Engine API on /var/run/docker.sock (root-only: access to the socket is root on
// the host, so only the agent talks to it). Panel-managed containers carry `atc.managed=true` and
// publish ports on 127.0.0.1 only; user compose projects go through the `docker compose` CLI after
// the normalized config has been checked for root-equivalent settings. Research: docs/research/docker.md.
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import http from 'node:http';
import { posix } from 'node:path';
import { isRootCap } from '../../../src/lib/shared/compose-risk.ts';
import { access, createWriteStream, createReadStream, existsSync } from 'node:fs';
import { constants } from 'node:fs';
import { writeFile, mkdir, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { Writable, type Duplex, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { defineOp } from './registry.ts';
import { lockResolvers } from '../resource-lock.ts';
import { exec } from '../exec.ts';
import { platform } from '../os/index.ts';
import { jobStep, stream } from './stream.ts';
import { log } from '../log.ts';
import { tailJsonLog, type LogRecord } from '../json-log.ts';
import { checkLogin, readConfig, registryConfig, registryDigest } from '../registry-config.ts';
import {
	accountFor,
	composeEnv,
	engineAuth,
	registryOf,
	saveAccounts
} from '../registry-accounts.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { currentSignal, throwIfCancelled } from '../cancel.ts';

/** A fetch signal that ends at the timeout or when the op is cancelled. */
const withTimeout = (ms: number): AbortSignal => {
	const op = currentSignal();
	return op ? AbortSignal.any([AbortSignal.timeout(ms), op]) : AbortSignal.timeout(ms);
};
import type { DockerContainer, OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';

export const DOCKER_SOCKET = process.env.DOCKER_SOCKET ?? '/var/run/docker.sock';
export const DOCKER_BIN = '/usr/bin/docker';
/** Newest API we know; Engine 29.x serves up to 1.57 (29.0-29.2 need >= 1.44). */
export const API_MAX = '1.57';
export const API_MIN = '1.44';
export const MANAGED_LABEL = 'atc.managed';
export const COMPOSE_LABEL = 'com.docker.compose.project';
export const DEFAULT_NETWORK = 'atc';

// ---- pure helpers (unit-tested) ---------------------------------------------------------------
export function compareApi(a: string, b: string): number {
	const [am, an] = a.split('.').map(Number);
	const [bm, bn] = b.split('.').map(Number);
	return am! - bm! || an! - bn!;
}

/** The API version to prefix every call with: min(server, ours), refusing servers below our floor. */
export function negotiateApi(serverMax: string): string {
	if (compareApi(serverMax, API_MIN) < 0)
		throw new AgentError('exec_failed', `docker API ${serverMax} is older than ${API_MIN}`);
	return compareApi(serverMax, API_MAX) < 0 ? serverMax : API_MAX;
}

export type Frame = { stream: 'out' | 'err'; data: Buffer };

/**
 * Splits Docker's multiplexed stream (8-byte header: type, 0,0,0, big-endian length) into frames.
 * Returns the frames and the unconsumed remainder (frames straddle chunk boundaries).
 */
export function parseMultiplexed(buf: Buffer): { frames: Frame[]; rest: Buffer } {
	const frames: Frame[] = [];
	let off = 0;
	while (buf.length - off >= 8) {
		const type = buf[off]!;
		const size = buf.readUInt32BE(off + 4);
		if (buf.length - off - 8 < size) break;
		const data = buf.subarray(off + 8, off + 8 + size);
		frames.push({ stream: type === 2 ? 'err' : 'out', data });
		off += 8 + size;
	}
	return { frames, rest: buf.subarray(off) };
}

/** Turns frames into complete lines per stream; keeps partial tails between calls. */
export class LineSplitter {
	private tails = { out: '', err: '' };
	push(frame: Frame, onLine: (stream: 'out' | 'err', line: string) => void): void {
		const text = this.tails[frame.stream] + frame.data.toString('utf8');
		const parts = text.split('\n');
		this.tails[frame.stream] = parts.pop() ?? '';
		for (const p of parts) onLine(frame.stream, p.replace(/\r$/, ''));
	}
	flush(onLine: (stream: 'out' | 'err', line: string) => void): void {
		for (const s of ['out', 'err'] as const) {
			if (this.tails[s]) onLine(s, this.tails[s]);
			this.tails[s] = '';
		}
	}
}

type RawPort = { IP?: string; PrivatePort: number; PublicPort?: number; Type: string };
type RawContainer = {
	Id: string;
	Names?: string[];
	/** The name it was created with, or the image id once that name points to another image. */
	Image: string;
	ImageID?: string;
	State: string;
	Status: string;
	Created: number;
	Labels?: Record<string, string>;
	Ports?: RawPort[];
	Mounts?: { Type: string; Name?: string }[];
	HostConfig?: { NetworkMode?: string };
	NetworkSettings?: { Networks?: Record<string, { IPAddress?: string } | null> };
};

export const isImageId = (image: string): boolean => /^(sha256:)?[0-9a-f]{12,64}$/.test(image);

export function toContainer(c: RawContainer): DockerContainer {
	const labels = c.Labels ?? {};
	return {
		id: c.Id.slice(0, 12),
		name: (c.Names?.[0] ?? c.Id.slice(0, 12)).replace(/^\//, ''),
		image: c.Image,
		state: c.State,
		status: c.Status,
		created: new Date(c.Created * 1000).toISOString(),
		labels,
		ports: (c.Ports ?? []).map((p) => ({
			ip: p.IP ?? null,
			host: p.PublicPort ?? null,
			container: p.PrivatePort,
			proto: p.Type
		})),
		managed: labels[MANAGED_LABEL] === 'true',
		composeProject: labels[COMPOSE_LABEL] ?? null,
		addresses: Object.values(c.NetworkSettings?.Networks ?? {}).flatMap((n) =>
			n?.IPAddress ? [n.IPAddress] : []
		),
		hostNetwork: c.HostConfig?.NetworkMode === 'host',
		imageUpdate: false
	};
}

type RawStats = {
	cpu_stats: {
		cpu_usage: { total_usage: number };
		system_cpu_usage?: number;
		online_cpus?: number;
	};
	precpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number };
	memory_stats: { usage?: number; limit?: number; stats?: { inactive_file?: number } };
	networks?: Record<string, { rx_bytes: number; tx_bytes: number }>;
};

/** CPU % and memory the way `docker stats` computes them (cgroup v2). */
export function computeStats(s: RawStats) {
	const cpuDelta = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage;
	const sysDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats.system_cpu_usage ?? 0);
	const cpus = s.cpu_stats.online_cpus ?? 1;
	const cpuPct = sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0;
	const usage = s.memory_stats.usage ?? 0;
	const inactive = s.memory_stats.stats?.inactive_file ?? 0;
	let netRx = 0;
	let netTx = 0;
	for (const n of Object.values(s.networks ?? {})) {
		netRx += n.rx_bytes;
		netTx += n.tx_bytes;
	}
	return {
		cpuPct: Math.round(cpuPct * 100) / 100,
		memoryBytes: Math.max(0, usage - inactive),
		memoryLimit: s.memory_stats.limit ?? 0,
		netRx,
		netTx
	};
}

/** Request body for POST /containers/create from the op params. */
export function createBody(p: OpParams<'docker.container.create'>): Record<string, unknown> {
	const exposed: Record<string, Record<string, never>> = {};
	const bindings: Record<string, { HostIp: string; HostPort: string }[]> = {};
	for (const port of p.ports) {
		const key = `${port.container}/${port.proto}`;
		exposed[key] = {};
		bindings[key] = [{ HostIp: '127.0.0.1', HostPort: String(port.host) }];
	}
	const mounts = [
		...p.volumes.map((v) => ({ Type: 'volume', Source: v.name, Target: v.path })),
		...p.binds.map((b) => ({
			Type: 'bind',
			Source: b.source,
			Target: b.target,
			ReadOnly: b.readOnly
		}))
	];
	const hostConfig: Record<string, unknown> = {
		PortBindings: bindings,
		Mounts: mounts,
		RestartPolicy: { Name: p.restartPolicy },
		LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
		NetworkMode: p.network ?? DEFAULT_NETWORK
	};
	if (p.memoryBytes) hostConfig.Memory = p.memoryBytes;
	if (p.nanoCpus) hostConfig.NanoCpus = p.nanoCpus;
	if (p.nofile) hostConfig.Ulimits = [{ Name: 'nofile', Soft: p.nofile, Hard: p.nofile }];
	const body: Record<string, unknown> = {
		Image: p.image,
		Env: Object.entries(p.env).map(([k, v]) => `${k}=${v}`),
		Labels: { ...p.labels, [MANAGED_LABEL]: 'true' },
		ExposedPorts: exposed,
		HostConfig: hostConfig
	};
	if (p.cmd) body.Cmd = p.cmd;
	if (p.healthcheck)
		body.Healthcheck = {
			Test: ['CMD', ...p.healthcheck.test],
			Interval: p.healthcheck.intervalSec * 1e9,
			Retries: p.healthcheck.retries
		};
	return body;
}

/** Root-equivalent settings a user compose file is not allowed to use. Input: `compose config --format json`. */
export function composeDangers(config: unknown, projectDir: string): string[] {
	const out: string[] = [];
	const services =
		(config as { services?: Record<string, Record<string, unknown>> }).services ?? {};
	const root = projectDir.replace(/\/+$/, '') + '/';
	// a path of the server (not a named volume, an address or an image) that is not in the project;
	// `..` is taken out first: Compose leaves it in an absolute path, and the engine follows it
	const outside = (path: unknown): path is string =>
		typeof path === 'string' &&
		(path.startsWith('/') || path.startsWith('.')) &&
		!(posix.resolve(root, path) + '/').startsWith(root);
	const paths = (list: unknown): unknown[] =>
		(Array.isArray(list) ? list : list === undefined ? [] : [list]).map((f: unknown) =>
			typeof f === 'object' && f !== null ? (f as { path?: unknown }).path : f
		);
	for (const [name, svc] of Object.entries(services)) {
		if (svc.privileged) out.push(`${name}: privileged`);
		// the server's own, or those of a container that is not part of this file
		for (const key of ['pid', 'network_mode', 'ipc']) {
			const v = svc[key];
			if (v === 'host' || (typeof v === 'string' && v.startsWith('container:')))
				out.push(`${name}: ${key}: ${v.split(':')[0]}`);
		}
		// files Compose reads as root and hands to the container
		for (const key of ['env_file', 'label_file'])
			for (const f of paths(svc[key]))
				if (outside(f)) out.push(`${name}: ${key} outside the project (${f})`);
		const build = svc.build as
			{ context?: unknown; dockerfile?: unknown; additional_contexts?: unknown } | undefined;
		if (build && typeof build === 'object') {
			const context = typeof build.context === 'string' ? build.context : '.';
			const more = Object.values((build.additional_contexts ?? {}) as Record<string, unknown>);
			for (const c of [context, ...more])
				if (outside(c)) out.push(`${name}: build context outside the project (${c})`);
			const file = build.dockerfile;
			if (
				typeof file === 'string' &&
				!outside(context) &&
				outside(posix.resolve(root, context, file))
			)
				out.push(`${name}: dockerfile outside the project (${file})`);
		}
		if (svc.userns_mode === 'host') out.push(`${name}: userns_mode: host`);
		if (Array.isArray(svc.cap_add) && (svc.cap_add as string[]).some(isRootCap))
			out.push(`${name}: cap_add`);
		if (Array.isArray(svc.devices) && svc.devices.length) out.push(`${name}: devices`);
		if (Array.isArray(svc.device_cgroup_rules) && svc.device_cgroup_rules.length)
			out.push(`${name}: device_cgroup_rules`);
		if (svc.use_api_socket) out.push(`${name}: use_api_socket`);
		for (const hook of ['post_start', 'pre_stop'])
			if (
				Array.isArray(svc[hook]) &&
				(svc[hook] as { privileged?: boolean }[]).some((h) => h.privileged)
			)
				out.push(`${name}: ${hook}: privileged`);
		// what another container has mounted (the Docker socket, folders of the server)
		if (
			Array.isArray(svc.volumes_from) &&
			(svc.volumes_from as string[]).some((v) => v.startsWith('container:'))
		)
			out.push(`${name}: volumes_from: container`);
		if (
			Array.isArray(svc.security_opt) &&
			(svc.security_opt as string[]).some((o) => /unconfined|disable/.test(o))
		)
			out.push(`${name}: security_opt`);
		for (const v of (svc.volumes as unknown[]) ?? []) {
			const m =
				typeof v === 'string'
					? {
							type: v.startsWith('/') || v.startsWith('.') ? 'bind' : 'volume',
							source: v.split(':')[0]
						}
					: (v as { type?: string; source?: string });
			if (m.type === 'bind' && m.source) {
				const src = m.source;
				if (src.includes('docker.sock')) out.push(`${name}: mounts the docker socket`);
				else if (!(posix.resolve(root, src) + '/').startsWith(root))
					out.push(`${name}: bind mount outside the project (${src})`);
			}
		}
	}
	// the same folders and files, reached through a definition at the top of the file
	const top = config as Record<string, Record<string, Record<string, unknown> | null> | undefined>;
	for (const [name, v] of Object.entries(top.volumes ?? {})) {
		const opts = (v?.driver_opts ?? {}) as Record<string, unknown>;
		if (outside(opts.device)) out.push(`volume ${name}: outside the project (${opts.device})`);
		// an overlay is put together from folders named in its options
		const layers = /(?:lowerdir|upperdir|workdir)=/.test(typeof opts.o === 'string' ? opts.o : '');
		if (layers) out.push(`volume ${name}: overlay of server folders`);
	}
	for (const section of ['secrets', 'configs'])
		for (const [name, v] of Object.entries(top[section] ?? {}))
			if (outside(v?.file)) out.push(`${section} ${name}: outside the project (${v.file})`);
	return out;
}

// ---- engine client -----------------------------------------------------------------------------
type Resp = { status: number; body: string; headers: http.IncomingHttpHeaders };
let apiVersion: string | null = null;

function rawRequest(
	method: string,
	path: string,
	opts: {
		body?: unknown;
		socketPath?: string;
		timeoutMs?: number;
		headers?: Record<string, string>;
	} = {}
): Promise<http.IncomingMessage> {
	// the op's cancel signal ends the request (and so a body still being read)
	const signal = currentSignal();
	if (signal?.aborted)
		return Promise.reject(new AgentError('cancelled', 'docker request cancelled'));
	return new Promise((resolve, reject) => {
		const data = opts.body === undefined ? undefined : JSON.stringify(opts.body);
		const req = http.request(
			{
				socketPath: opts.socketPath ?? DOCKER_SOCKET,
				method,
				path,
				headers: {
					host: 'docker',
					...opts.headers,
					...(data !== undefined
						? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
						: {})
				},
				timeout: opts.timeoutMs ?? 60_000,
				signal
			},
			resolve
		);
		req.on('timeout', () => req.destroy(new Error('docker timeout')));
		req.on('error', (e: NodeJS.ErrnoException) =>
			reject(
				signal?.aborted
					? new AgentError('cancelled', 'docker request cancelled')
					: new AgentError(
							e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'not_found' : 'exec_failed',
							`docker: ${e.message}`
						)
			)
		);
		if (data !== undefined) req.write(data);
		req.end();
	});
}

async function readAll(res: http.IncomingMessage, max = 32 * 1024 * 1024): Promise<string> {
	const chunks: Buffer[] = [];
	let n = 0;
	try {
		for await (const c of res) {
			const b = c as Buffer;
			n += b.length;
			if (n > max) {
				res.destroy();
				throw new AgentError('exec_failed', 'docker response too large');
			}
			chunks.push(b);
		}
	} catch (e) {
		if (currentSignal()?.aborted) throw new AgentError('cancelled', 'docker request cancelled');
		throw e;
	}
	return Buffer.concat(chunks).toString('utf8');
}

export async function ping(socketPath = DOCKER_SOCKET): Promise<string> {
	const res = await rawRequest('GET', '/_ping', { socketPath, timeoutMs: 5000 });
	await readAll(res);
	const v = res.headers['api-version'];
	if (res.statusCode !== 200 || typeof v !== 'string')
		throw new AgentError('exec_failed', 'docker is not responding');
	return v;
}

async function version(): Promise<string> {
	if (apiVersion) return apiVersion;
	apiVersion = negotiateApi(await ping());
	return apiVersion;
}

async function api(
	method: string,
	path: string,
	body?: unknown,
	timeoutMs?: number
): Promise<Resp> {
	const v = await version();
	const res = await rawRequest(method, `/v${v}${path}`, { body, timeoutMs });
	const text = await readAll(res);
	const status = res.statusCode ?? 0;
	if (status === 404) throw new AgentError('not_found', dockerMessage(text) ?? 'not found');
	if (status === 409) throw new AgentError('conflict', dockerMessage(text) ?? 'conflict');
	if (status >= 400)
		throw new AgentError('exec_failed', dockerMessage(text) ?? `docker ${status}`, { status });
	return { status, body: text, headers: res.headers };
}

function dockerMessage(text: string): string | null {
	try {
		const j = JSON.parse(text) as { message?: string };
		return j.message ?? null;
	} catch {
		return text.trim() || null;
	}
}

const json = <T>(r: Resp): T => JSON.parse(r.body) as T;
const q = (o: Record<string, string | number | boolean | undefined>) =>
	Object.entries(o)
		.filter(([, v]) => v !== undefined)
		.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
		.join('&');

function installed(): Promise<boolean> {
	return new Promise((r) => access(DOCKER_BIN, constants.X_OK, (e) => r(!e)));
}

// ---- data folder ---------------------------------------------------------------------------------
export const DEFAULT_DOCKER_ROOT = '/var/lib/docker';
const ROOT_TTL_MS = 10 * 60_000;
let root: { path: string; at: number } | null = null;

/**
 * Docker's data folder (`data-root`), asked from Docker itself: it can be moved to another disk. The
 * answer is kept ten minutes; while Docker does not answer, the last one known holds.
 */
export async function dockerRoot(now = Date.now()): Promise<string> {
	if (root && now - root.at < ROOT_TTL_MS) return root.path;
	let path = root?.path ?? DEFAULT_DOCKER_ROOT;
	try {
		if (await installed()) {
			const info = json<{ DockerRootDir?: string }>(await api('GET', '/info', undefined, 5000));
			if (info.DockerRootDir?.startsWith('/'))
				path = info.DockerRootDir.replace(/\/+$/, '') || path;
		}
	} catch {
		// Docker is stopped: nothing of it is mounted, and the next read asks again
		return path;
	}
	root = { path, at: now };
	return path;
}

// ---- status / install --------------------------------------------------------------------------
defineOp('docker.status', async () => {
	const isInstalled = await installed();
	const empty = { containers: { total: 0, running: 0 }, images: 0 };
	if (!isInstalled)
		return { installed: false, running: false, version: null, apiVersion: null, ...empty };
	try {
		apiVersion = null;
		const v = await version();
		const info = json<{
			Containers: number;
			ContainersRunning: number;
			Images: number;
			ServerVersion: string;
		}>(await api('GET', '/info'));
		return {
			installed: true,
			running: true,
			version: info.ServerVersion,
			apiVersion: v,
			containers: { total: info.Containers, running: info.ContainersRunning },
			images: info.Images
		};
	} catch {
		return { installed: true, running: false, version: null, apiVersion: null, ...empty };
	}
});

defineOp('docker.install', async (_p, ctx) => {
	const step = jobStep(ctx);
	await platform().installDocker(step, (line) => ctx.emit('log', { line }));
	// default bind address: published ports stay on loopback unless Caddy fronts them
	if (!existsSync('/etc/docker/daemon.json')) {
		await mkdir('/etc/docker', { recursive: true });
		await writeFile(
			'/etc/docker/daemon.json',
			JSON.stringify(
				{
					ip: '127.0.0.1',
					'log-driver': 'json-file',
					'log-opts': { 'max-size': '10m', 'max-file': '3' }
				},
				null,
				2
			) + '\n',
			{ mode: 0o644 }
		);
		await step('systemctl', ['restart', 'docker'], { timeoutMs: 120_000 });
	}
	await step('systemctl', ['enable', '--now', 'docker'], { timeoutMs: 120_000 });
	apiVersion = null;
	let ver: string | null;
	try {
		await version();
		ver = json<{ ServerVersion: string }>(await api('GET', '/info')).ServerVersion;
	} catch {
		ver = null;
	}
	log.info({ version: ver }, 'docker installed');
	return { ok: true as const, version: ver };
});

// ---- containers --------------------------------------------------------------------------------
/** The engine lists a bare image id once the name moved to a newer image: show the name again. */
async function withImage(raw: RawContainer): Promise<DockerContainer> {
	const c = toContainer(raw);
	if (!isImageId(raw.Image)) return c;
	const image = await inspect(raw.Id).then(
		(d) => d.Config.Image,
		() => raw.Image
	);
	if (isImageId(image)) return c;
	const now = await localImage(image).catch(() => null);
	if (!now || now.Id === raw.ImageID) return { ...c, image };
	// the same image under another id (pulled by digest, as a restore does) is not an update:
	// compose would not recreate the container for it, and the flag would never go away
	const ran = raw.ImageID ? await localImage(raw.ImageID).catch(() => null) : null;
	return { ...c, image, imageUpdate: !ran || !sameImage(ran, now) };
}

defineOp('docker.containers', async ({ all, managed }) => {
	const filters = managed ? JSON.stringify({ label: [`${MANAGED_LABEL}=true`] }) : undefined;
	const list = json<RawContainer[]>(await api('GET', `/containers/json?${q({ all, filters })}`));
	return { containers: await Promise.all(list.map(withImage)) };
});

type RawInspect = {
	Id: string;
	/** Id of the image the container runs (its tag may have moved on). */
	Image: string;
	LogPath?: string;
	Name: string;
	Created: string;
	State: {
		Status: string;
		StartedAt?: string;
		ExitCode?: number;
		OOMKilled?: boolean;
		Health?: { Status: string };
	};
	Config: {
		Image: string;
		Cmd?: string[] | null;
		Env?: string[];
		Labels?: Record<string, string>;
		Tty?: boolean;
	};
	HostConfig: {
		LogConfig?: { Type?: string };
		RestartPolicy?: { Name?: string };
		PortBindings?: Record<string, { HostIp?: string; HostPort?: string }[] | null>;
		Memory?: number;
		NanoCpus?: number;
	};
	Mounts?: { Type: string; Source?: string; Name?: string; Destination: string }[];
	NetworkSettings?: {
		Networks?: Record<string, unknown>;
		Ports?: Record<string, { HostIp: string; HostPort: string }[] | null>;
	};
};

/** Json log file of every container (running or not); empty when docker is not available. */
export async function containerLogFiles(): Promise<{ id: string; path: string }[]> {
	try {
		const list = JSON.parse((await api('GET', '/containers/json?all=1')).body) as { Id: string }[];
		const out: { id: string; path: string }[] = [];
		for (const c of list) {
			const d = await inspect(c.Id).catch(() => null);
			if (d?.LogPath) out.push({ id: d.Id, path: d.LogPath });
		}
		return out;
	} catch {
		return [];
	}
}

/** The json log file of one container, or null when it has none / docker is down. */
export async function inspectLogPath(id: string): Promise<string | null> {
	return inspect(id).then(
		(d) => d.LogPath ?? null,
		() => null
	);
}

async function inspect(id: string): Promise<RawInspect> {
	return json<RawInspect>(await api('GET', `/containers/${encodeURIComponent(id)}/json`));
}

// a container named, by short id or by full id is one resource to the agent's lock
/** null for what Docker says it does not know; any other failure is thrown (Docker not answering). */
const unlessUnknown = <T>(e: unknown): T | null => {
	if (e instanceof AgentError && e.code === 'not_found') return null;
	throw e;
};

lockResolvers.container = async (ref) => {
	try {
		const c = await inspect(ref);
		return {
			id: c.Id,
			name: c.Name.replace(/^\//, ''),
			project: c.Config.Labels?.['com.docker.compose.project'] ?? null
		};
	} catch (e) {
		return unlessUnknown(e);
	}
};

lockResolvers.image = async (ref) => {
	try {
		const i = json<{ Id: string; RepoTags?: string[] | null }>(
			await api('GET', `/images/${encodeURIComponent(ref)}/json`, undefined, 10_000)
		);
		return { id: i.Id, tags: i.RepoTags ?? [] };
	} catch (e) {
		return unlessUnknown(e);
	}
};

defineOp('docker.container.inspect', async ({ id }) => {
	const c = await inspect(id);
	const image = await localImage(c.Image).catch(() => null);
	const ports: OpResult<'docker.container.inspect'>['ports'] = [];
	// a stopped container has no live bindings: the ones it is set up with are what it opens on start
	const live = c.NetworkSettings?.Ports ?? {};
	const bindings = Object.keys(live).length ? live : (c.HostConfig?.PortBindings ?? {});
	for (const [key, binds] of Object.entries(bindings)) {
		const [cp, proto] = key.split('/');
		if (!binds?.length)
			ports.push({ ip: null, host: null, container: Number(cp), proto: proto ?? 'tcp' });
		for (const b of binds ?? [])
			ports.push({
				ip: b.HostIp || null,
				host: Number(b.HostPort) || null,
				container: Number(cp),
				proto: proto ?? 'tcp'
			});
	}
	return {
		id: c.Id.slice(0, 12),
		name: c.Name.replace(/^\//, ''),
		image: c.Config.Image,
		state: c.State.Status,
		status: c.State.Status,
		created: c.Created,
		startedAt:
			c.State.StartedAt && !c.State.StartedAt.startsWith('0001') ? c.State.StartedAt : null,
		exitCode: c.State.ExitCode ?? null,
		oomKilled: c.State.OOMKilled === true,
		restartPolicy: c.HostConfig.RestartPolicy?.Name || 'no',
		env: c.Config.Env ?? [],
		imageEnv: image?.Config?.Env ?? [],
		cmd:
			JSON.stringify(c.Config.Cmd ?? []) === JSON.stringify(image?.Config?.Cmd ?? [])
				? []
				: (c.Config.Cmd ?? []),
		labels: c.Config.Labels ?? {},
		ports,
		mounts: (c.Mounts ?? []).map((m) => ({
			type: m.Type,
			// a volume's Source is its directory on disk; its name is what a form can mount again
			source: (m.Type === 'volume' ? m.Name : undefined) ?? m.Source ?? '',
			destination: m.Destination
		})),
		networks: Object.keys(c.NetworkSettings?.Networks ?? {}),
		memoryBytes: c.HostConfig.Memory ?? 0,
		nanoCpus: c.HostConfig.NanoCpus ?? 0,
		tty: Boolean(c.Config.Tty),
		health: c.State.Health?.Status ?? null,
		imageId: c.Image,
		imageDigests: (image?.RepoDigests ?? []).filter((d) => /@sha256:[a-f0-9]{64}$/.test(d))
	};
});

defineOp('docker.container.action', async ({ id, action, timeoutSec }) => {
	const cid = encodeURIComponent(id);
	if (action === 'remove')
		await api('DELETE', `/containers/${cid}?${q({ v: false, force: true })}`, undefined, 120_000);
	else if (action === 'kill') await api('POST', `/containers/${cid}/kill`);
	else {
		const r = await api(
			'POST',
			`/containers/${cid}/${action}?${q({ t: timeoutSec })}`,
			undefined,
			(timeoutSec + 30) * 1000
		).catch((e: unknown) => {
			// 304: already in that state
			if (e instanceof AgentError && e.detail && (e.detail as { status?: number }).status === 304)
				return null;
			throw e;
		});
		void r;
	}
	return { ok: true as const };
});

defineOp('docker.container.rename', async ({ id, name }) => {
	await api('POST', `/containers/${encodeURIComponent(id)}/rename?${q({ name })}`);
	return { ok: true as const };
});

defineOp('docker.container.create', async (p) => {
	if (p.network === undefined || p.network === DEFAULT_NETWORK)
		await ensureNetwork(DEFAULT_NETWORK);
	const r = json<{ Id: string }>(
		await api('POST', `/containers/create?${q({ name: p.name })}`, createBody(p), 120_000)
	);
	// one by one: creating a container on several networks at once needs API 1.44
	try {
		for (const name of p.extraNetworks ?? [])
			await api('POST', `/networks/${encodeURIComponent(name)}/connect`, { Container: r.Id });
	} catch (e) {
		// not started yet: leave no half-connected container behind under this name
		await api('DELETE', `/containers/${r.Id}?force=true`).catch(() => undefined);
		throw e;
	}
	if (p.start)
		try {
			await api('POST', `/containers/${r.Id}/start`, undefined, 120_000);
		} catch (e) {
			// it never ran (a port taken, a bad mount): no stopped container is left under this name,
			// so the same create can be tried again; its volumes stay
			await api('DELETE', `/containers/${r.Id}?force=true`).catch(() => undefined);
			throw e;
		}
	return { ok: true as const, id: r.Id.slice(0, 12) };
});

/** What the engine's pull takes: the repository, and the tag or the digest. */
export function pullRef(image: string): { fromImage: string; tag: string } {
	const [named = image, digest] = image.split('@');
	const i = named.lastIndexOf(':');
	const hasTag = i > named.lastIndexOf('/');
	const fromImage = hasTag ? named.slice(0, i) : named;
	return { fromImage, tag: digest ?? (hasTag ? named.slice(i + 1) : 'latest') };
}

// ---- images / volumes / prune ------------------------------------------------------------------
defineOp('docker.image.pull', async ({ image }, ctx) => {
	const { fromImage, tag } = pullRef(image);
	const v = await version();
	const res = await rawRequest('POST', `/v${v}/images/create?${q({ fromImage, tag })}`, {
		timeoutMs: 30 * 60_000,
		headers: await engineAuth(image)
	});
	if ((res.statusCode ?? 0) >= 400)
		throw new AgentError('exec_failed', dockerMessage(await readAll(res)) ?? 'pull failed');
	const abort = () => res.destroy();
	ctx.signal.addEventListener('abort', abort, { once: true });
	let buf = '';
	let error: string | null = null;
	res.setEncoding('utf8');
	for await (const chunk of res) {
		buf += chunk as string;
		let nl: number;
		while ((nl = buf.indexOf('\n')) >= 0) {
			const line = buf.slice(0, nl).trim();
			buf = buf.slice(nl + 1);
			if (!line) continue;
			try {
				const j = JSON.parse(line) as {
					status?: string;
					id?: string;
					progressDetail?: { current?: number; total?: number };
					error?: string;
				};
				if (j.error) error = j.error;
				else
					ctx.emit('progress', {
						status: j.status ?? '',
						id: j.id,
						current: j.progressDetail?.current,
						total: j.progressDetail?.total
					});
			} catch {
				/* partial */
			}
		}
	}
	ctx.signal.removeEventListener('abort', abort);
	if (ctx.signal.aborted) throw new AgentError('cancelled', 'pull cancelled');
	if (error) throw new AgentError('exec_failed', error);
	return { ok: true as const, image: `${fromImage}:${tag}` };
});

defineOp('docker.images', async () => {
	const list = json<
		{
			Id: string;
			RepoTags?: string[] | null;
			RepoDigests?: string[] | null;
			Size: number;
			Created: number;
		}[]
	>(await api('GET', '/images/json'));
	return {
		images: list.map((i) => {
			const tags = (i.RepoTags ?? []).filter((t) => t !== '<none>:<none>');
			return {
				id: i.Id.replace(/^sha256:/, '').slice(0, 12),
				tags,
				digests: i.RepoDigests ?? [],
				size: i.Size,
				created: new Date(i.Created * 1000).toISOString(),
				dangling: tags.length === 0
			};
		})
	};
});

defineOp('docker.image.remove', async ({ id }) => {
	await api(
		'DELETE',
		`/images/${encodeURIComponent(id)}?${q({ force: false })}`,
		undefined,
		120_000
	);
	return { ok: true as const };
});

defineOp('docker.volumes', async () => {
	const r = json<{
		Volumes?:
			| {
					Name: string;
					Driver: string;
					Mountpoint: string;
					CreatedAt?: string;
					Labels?: Record<string, string> | null;
			  }[]
			| null;
	}>(await api('GET', '/volumes'));
	// the list call already carries each container's mounts: no inspect per container
	const used = new Set<string>();
	for (const c of json<RawContainer[]>(await api('GET', `/containers/json?${q({ all: true })}`)))
		for (const m of c.Mounts ?? []) if (m.Type === 'volume' && m.Name) used.add(m.Name);
	return {
		volumes: (r.Volumes ?? []).map((v) => ({
			name: v.Name,
			driver: v.Driver,
			mountpoint: v.Mountpoint,
			created: v.CreatedAt ?? null,
			labels: v.Labels ?? {},
			inUse: used.has(v.Name)
		}))
	};
});

defineOp('docker.volume.remove', async ({ name }) => {
	await api('DELETE', `/volumes/${encodeURIComponent(name)}`, undefined, 120_000);
	return { ok: true as const };
});

defineOp('docker.volume.create', async ({ name }) => {
	const r = json<{ Name: string }>(
		await api('POST', '/volumes/create', { Name: name, Driver: 'local' }, 60_000)
	);
	return { ok: true as const, name: r.Name };
});

// ---- networks ----------------------------------------------------------------------------------
type RawNetwork = {
	Id: string;
	Name: string;
	Driver: string;
	Scope: string;
	Internal?: boolean;
	EnableIPv6?: boolean;
	Options?: Record<string, string> | null;
	Labels?: Record<string, string> | null;
	IPAM?: {
		Driver?: string;
		Config?: { Subnet?: string; Gateway?: string; IPRange?: string }[] | null;
	};
	Containers?: Record<string, { Name: string }> | null;
};

/** The create body that makes `n` again as it was (its subnet too). */
export const networkAgain = (n: RawNetwork) => ({
	Name: n.Name,
	Driver: n.Driver || 'bridge',
	Internal: n.Internal ?? false,
	EnableIPv6: n.EnableIPv6 ?? false,
	CheckDuplicate: true,
	Options: n.Options ?? {},
	Labels: n.Labels ?? {},
	...(n.IPAM?.Config?.length
		? { IPAM: { Driver: n.IPAM.Driver ?? 'default', Config: n.IPAM.Config } }
		: {})
});
const BUILTIN_NETWORKS = new Set(['bridge', 'host', 'none']);

defineOp('docker.networks', async ({ containers }) => {
	const list = json<RawNetwork[]>(await api('GET', '/networks'));
	// the list call leaves Containers empty; one inspect per network fills it, all at once, and
	// only when the caller shows the attached containers (a name picker does not)
	const full = containers
		? await Promise.all(
				list.map((n) =>
					api('GET', `/networks/${n.Id}`)
						.then((r) => json<RawNetwork>(r))
						.catch(() => n)
				)
			)
		: list;
	const networks: OpResult<'docker.networks'>['networks'] = list.map((n, i) => ({
		id: n.Id.slice(0, 12),
		name: n.Name,
		driver: n.Driver,
		scope: n.Scope,
		internal: n.Internal ?? false,
		subnet: n.IPAM?.Config?.[0]?.Subnet ?? null,
		containers: Object.values(full[i]?.Containers ?? {}).map((c) => c.Name),
		builtin: BUILTIN_NETWORKS.has(n.Name),
		managed: (n.Labels ?? {})[MANAGED_LABEL] === 'true' || n.Name === DEFAULT_NETWORK
	}));
	networks.sort((a, b) => a.name.localeCompare(b.name));
	return { networks };
});

defineOp('docker.network.create', async ({ name, internal }) => {
	if (BUILTIN_NETWORKS.has(name)) throw new AgentError('conflict', `${name} is built in`);
	const n = json<{ Id: string }>(
		await api('POST', '/networks/create', {
			Name: name,
			Driver: 'bridge',
			Internal: internal,
			CheckDuplicate: true,
			Options: { 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' },
			Labels: { [MANAGED_LABEL]: 'true' }
		})
	);
	return { ok: true as const, id: n.Id.slice(0, 12) };
});

defineOp('docker.network.remove', async ({ name }) => {
	if (BUILTIN_NETWORKS.has(name) || name === DEFAULT_NETWORK)
		throw new AgentError('forbidden', `${name} cannot be removed`);
	await api('DELETE', `/networks/${encodeURIComponent(name)}`, undefined, 60_000);
	return { ok: true as const };
});

defineOp('docker.network.update', async ({ name, newName, internal }) => {
	if (BUILTIN_NETWORKS.has(name) || name === DEFAULT_NETWORK)
		throw new AgentError('forbidden', `${name} cannot be changed`);
	const target = newName ?? name;
	if (target !== name && (BUILTIN_NETWORKS.has(target) || target === DEFAULT_NETWORK))
		throw new AgentError('conflict', `${target} is reserved`);
	const full = json<RawNetwork>(await api('GET', `/networks/${encodeURIComponent(name)}`));
	if (Object.keys(full.Containers ?? {}).length > 0)
		throw new AgentError('conflict', `${name} has containers attached`);
	// the new name must be free before the old network goes, or the rename loses the network
	if (target !== name) {
		const taken = await api('GET', `/networks/${encodeURIComponent(target)}`).then(
			() => true,
			() => false
		);
		if (taken) throw new AgentError('conflict', `${target} already exists`);
	}
	await api('DELETE', `/networks/${encodeURIComponent(name)}`, undefined, 60_000);
	try {
		const n = json<{ Id: string }>(
			await api('POST', '/networks/create', {
				Name: target,
				Driver: full.Driver || 'bridge',
				Internal: internal,
				CheckDuplicate: true,
				Options: { 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' },
				Labels: { ...(full.Labels ?? {}), [MANAGED_LABEL]: 'true' }
			})
		);
		return { ok: true as const, id: n.Id.slice(0, 12) };
	} catch (e) {
		// the old network is gone and the new one was refused: the old one comes back as it was,
		// so a failed change never loses the network
		await api('POST', '/networks/create', networkAgain(full)).catch((err: unknown) =>
			log.error({ err, network: name }, 'docker: the network could not be made again')
		);
		throw e;
	}
});

type HubTagRow = { name: string; last_updated?: string | null };

/** One page of a repository's tags, newest first. A busy repository pushes `latest` off the page
 * (nginx has it around 84th), so it is looked up on its own and added at the end. */
export async function hubTags(
	repo: string,
	limit: number,
	get: (url: string) => Promise<Response>
): Promise<{ name: string; updatedAt: string | null }[]> {
	const base = `https://hub.docker.com/v2/repositories/${repo}/tags`;
	const r = await get(`${base}?page_size=${limit}&ordering=last_updated`);
	if (!r.ok)
		throw new AgentError(
			r.status === 404 ? 'not_found' : 'exec_failed',
			`Docker Hub tags: HTTP ${r.status}`
		);
	const rows = ((await r.json()) as { results?: HubTagRow[] }).results ?? [];
	if (rows.length >= limit && !rows.some((t) => t.name === 'latest')) {
		// optional: a repository may have no `latest`, and the list is useful without it
		const one = await get(`${base}/latest`).catch(() => null);
		if (one?.ok) rows.push((await one.json()) as HubTagRow);
	}
	return rows.map((t) => ({ name: t.name, updatedAt: t.last_updated ?? null }));
}

defineOp('docker.image.tags', async ({ name, limit }) => {
	// Docker Hub's public API (the engine has no remote tag listing); "nginx" lives under "library"
	const repo = (name.includes('/') ? name : `library/${name}`)
		.split('/')
		.map(encodeURIComponent)
		.join('/');
	const signal = withTimeout(20_000);
	return { tags: await hubTags(repo, limit, (url) => fetch(url, { signal })) };
});

type RawImage = {
	Id: string;
	Created?: string;
	RootFS?: { Layers?: string[] | null };
	RepoDigests?: string[] | null;
	Architecture?: string;
	Config?: Parameters<typeof readConfig>[0] & { Env?: string[] | null };
};
/** Two image ids of the same content: built at the same moment from the same layers. */
export const sameImage = (a: Omit<RawImage, 'Id'>, b: Omit<RawImage, 'Id'>): boolean =>
	!!a.Created &&
	a.Created === b.Created &&
	!!a.RootFS?.Layers?.length &&
	JSON.stringify(a.RootFS.Layers) === JSON.stringify(b.RootFS?.Layers);

const localImage = async (ref: string): Promise<RawImage> =>
	json<RawImage>(
		await api('GET', `/images/${ref.split('/').map(encodeURIComponent).join('/')}/json`)
	);

/**
 * Registries send a layer's address as a redirect to their storage, so redirects are followed;
 * fetch drops the authorization header when one leads to another server.
 */
const registryFetch =
	(signal: AbortSignal) =>
	(url: string, headers: Record<string, string>, method?: 'GET' | 'HEAD'): Promise<Response> =>
		fetch(url, { headers, method, signal });

defineOp('docker.registries.set', async ({ accounts }) => {
	await saveAccounts(accounts);
	return { ok: true as const };
});

defineOp('docker.registry.check', async (login) => {
	await checkLogin(login, registryFetch(withTimeout(20_000)));
	return { ok: true as const };
});

defineOp('docker.image.config', async ({ image, local: here }) => {
	if (here) {
		const local = await localImage(image);
		return {
			supported: true,
			architectures: local.Architecture ? [local.Architecture] : [],
			...readConfig(local.Config),
			env: local.Config?.Env ?? []
		};
	}
	const arch = process.arch === 'x64' ? 'amd64' : process.arch;
	const signal = withTimeout(20_000);
	try {
		return await registryConfig(
			image,
			arch,
			registryFetch(signal),
			await accountFor(registryOf(image))
		);
	} catch (e) {
		// private or unlisted registry, no network: an image that is already here still answers
		const local = await localImage(image).catch(() => null);
		if (!local) throw e;
		return {
			supported: true,
			architectures: local.Architecture ? [local.Architecture] : [],
			...readConfig(local.Config)
		};
	}
});

/**
 * For each image: the digest it has here (from the pull) and the one its registry gives for the tag
 * now; `update` when they differ. One image at a time, each with its own timeout: a slow or missing
 * registry costs that image only.
 */
defineOp('docker.image.updates', async ({ images }) => {
	const out: OpResult<'docker.image.updates'>['images'] = [];
	for (const image of images) {
		throwIfCancelled();
		const local = await localImage(image).catch(() => null);
		const here = (local?.RepoDigests ?? [])
			.map((d) => d.split('@')[1] ?? '')
			.filter((d) => /^sha256:[a-f0-9]{64}$/.test(d));
		let remote: string | null = null;
		let error: string | null = null;
		try {
			const signal = withTimeout(15_000);
			remote = await registryDigest(
				image,
				registryFetch(signal),
				await accountFor(registryOf(image))
			);
		} catch (e) {
			error = e instanceof Error ? e.message.slice(0, 200) : 'failed';
		}
		out.push({
			image,
			local: here[0] ?? null,
			remote,
			update: remote !== null && here.length > 0 && !here.includes(remote),
			error
		});
	}
	return { images: out };
});

defineOp('docker.image.search', async ({ term, limit }) => {
	type Raw = { name: string; description: string; star_count: number; is_official: boolean };
	const list = json<Raw[]>(await api('GET', `/images/search?${q({ term, limit: String(limit) })}`));
	return {
		images: list.map((r) => ({
			name: r.name,
			description: r.description ?? '',
			stars: r.star_count ?? 0,
			official: r.is_official ?? false
		}))
	};
});

/** Unnamed volumes holding a PostgreSQL cluster: what a container left there may be the only copy. */
async function forgottenClusters(): Promise<string[]> {
	const list = json<{ Volumes?: { Name: string; Mountpoint: string }[] | null }>(
		await api('GET', `/volumes?${q({ filters: JSON.stringify({ dangling: ['true'] }) })}`)
	);
	const out: string[] = [];
	for (const v of list.Volumes ?? [])
		if (/^[a-f0-9]{64}$/.test(v.Name) && existsSync(`${v.Mountpoint}/PG_VERSION`)) out.push(v.Name);
	return out;
}

/** Volume cleanup that leaves some alone: the engine's own has no filter by name. */
async function pruneVolumesBut(kept: readonly string[]) {
	const usage = json<{
		Volumes?: { Name: string; UsageData?: { Size: number; RefCount: number } | null }[] | null;
	}>(await api('GET', '/system/df?type=volume', undefined, 120_000));
	let reclaimedBytes = 0;
	let deleted = 0;
	for (const v of usage.Volumes ?? []) {
		if (v.UsageData?.RefCount !== 0 || kept.includes(v.Name)) continue;
		// taken by a container meanwhile: refused by the engine, and rightly so
		const gone = await api('DELETE', `/volumes/${encodeURIComponent(v.Name)}`).then(
			() => true,
			() => false
		);
		if (!gone) continue;
		deleted++;
		reclaimedBytes += Math.max(0, v.UsageData.Size);
	}
	return { ok: true as const, reclaimedBytes, deleted };
}

defineOp('docker.prune', async ({ what }) => {
	if (what === 'volumes') {
		const kept = await forgottenClusters();
		if (kept.length) return { ...(await pruneVolumesBut(kept)), kept: kept.length };
	}
	const paths = {
		// the panel's databases stay: one that is stopped is not one that is not needed
		containers: `/containers/prune?${q({ filters: JSON.stringify({ 'label!': ['atc.database'] }) })}`,
		images: `/images/prune?${q({ filters: JSON.stringify({ dangling: ['true'] }) })}`,
		unusedImages: `/images/prune?${q({ filters: JSON.stringify({ dangling: ['false'] }) })}`,
		volumes: `/volumes/prune?${q({ filters: JSON.stringify({ all: ['true'] }) })}`,
		buildCache: '/build/prune',
		networks: '/networks/prune'
	} as const;
	const r = json<{
		SpaceReclaimed?: number;
		ContainersDeleted?: unknown[] | null;
		ImagesDeleted?: unknown[] | null;
		VolumesDeleted?: unknown[] | null;
		NetworksDeleted?: unknown[] | null;
		CachesDeleted?: unknown[] | null;
	}>(await api('POST', paths[what], undefined, 600_000));
	const deleted = (
		r.ContainersDeleted ??
		r.ImagesDeleted ??
		r.VolumesDeleted ??
		r.NetworksDeleted ??
		r.CachesDeleted ??
		[]
	).length;
	return { ok: true as const, reclaimedBytes: r.SpaceReclaimed ?? 0, deleted };
});

// ---- logs / stats ------------------------------------------------------------------------------
async function logStream(id: string, query: Record<string, string | number | boolean | undefined>) {
	const [v, ins] = await Promise.all([version(), inspect(id)]);
	const res = await rawRequest(
		'GET',
		`/v${v}/containers/${encodeURIComponent(id)}/logs?${q({ stdout: true, stderr: true, ...query })}`,
		{ timeoutMs: 0 }
	);
	if ((res.statusCode ?? 0) >= 400)
		throw new AgentError('exec_failed', dockerMessage(await readAll(res)) ?? 'logs failed');
	return { res, tty: Boolean(ins.Config.Tty) };
}

/** Feeds a log response into onLine, handling both framings. */
async function consumeLogs(
	res: http.IncomingMessage,
	tty: boolean,
	onLine: (stream: 'out' | 'err', line: string) => void
): Promise<void> {
	const splitter = new LineSplitter();
	let rest: Buffer = Buffer.alloc(0);
	for await (const chunk of res) {
		const b = chunk as Buffer;
		if (tty) {
			splitter.push({ stream: 'out', data: b }, onLine);
			continue;
		}
		const parsed = parseMultiplexed(Buffer.concat([rest, b]));
		rest = Buffer.from(parsed.rest);
		for (const f of parsed.frames) splitter.push(f, onLine);
	}
	splitter.flush(onLine);
}

/** The last lines straight from the log file; null for a log driver that keeps none. The engine's own
 * `tail` never answers for a log that was truncated (see json-log.ts). */
async function fileTail(id: string, count: number): Promise<LogRecord[] | null> {
	const c = await inspect(id);
	return c.LogPath && c.HostConfig.LogConfig?.Type === 'json-file'
		? tailJsonLog(c.LogPath, count)
		: null;
}

defineOp('docker.logs', async ({ id, tail, since }) => {
	const own = await fileTail(id, tail);
	if (own) {
		const from = (since ?? 0) * 1000;
		return {
			lines: own
				.filter((r) => !from || Date.parse(r.time) >= from)
				.map(({ stream, line }) => ({ stream, line }))
		};
	}
	const { res, tty } = await logStream(id, { tail, since });
	const lines: { stream: 'out' | 'err'; line: string }[] = [];
	await consumeLogs(res, tty, (stream, line) => {
		if (lines.length < 5000) lines.push({ stream, line });
	});
	return { lines };
});

defineOp('docker.logs.follow', async ({ id, tail }, ctx) => {
	// the engine only follows; the lines before that moment come from the file
	const own = await fileTail(id, 1);
	const { res, tty } = await logStream(id, { follow: true, tail: own ? 0 : tail });
	const opened = Date.now();
	const abort = () => res.destroy();
	ctx.signal.addEventListener('abort', abort, { once: true });
	try {
		for (const r of (own && (await fileTail(id, tail))) ?? [])
			if (!(Date.parse(r.time) > opened))
				ctx.emit('log', { stream: r.stream, line: r.line, at: r.time });
		await consumeLogs(res, tty, (stream, line) =>
			ctx.emit('log', { stream, line, at: new Date().toISOString() })
		);
	} catch (e) {
		if (!ctx.signal.aborted) throw e;
	} finally {
		ctx.signal.removeEventListener('abort', abort);
	}
	return { ended: true as const };
});

const STATS_PARALLEL = 4;

defineOp('docker.stats', async ({ ids }) => {
	const running =
		ids ?? json<RawContainer[]>(await api('GET', '/containers/json')).map((c) => c.Id.slice(0, 12));
	// each one-shot stats call makes the engine read the container's cgroup for a moment; a few at a
	// time keep that flat however many containers run
	const stats = await mapLimit(running, STATS_PARALLEL, async (id) => {
		try {
			const s = json<RawStats>(
				await api(
					'GET',
					`/containers/${encodeURIComponent(id)}/stats?${q({ stream: false, 'one-shot': true })}`,
					undefined,
					15_000
				)
			);
			return { id, ...computeStats(s) };
		} catch {
			return null;
		}
	});
	return { stats: stats.filter((s): s is NonNullable<typeof s> => s !== null) };
});

/** The file into `to`, unpacked `layers` times on the way. */
const feed = (file: string, layers: number, to: Writable): Promise<void> =>
	pipeline([
		createReadStream(file),
		...Array.from({ length: layers }, () => createGunzip()),
		to
	] as [Readable, ...Duplex[], Writable]);
const MAX_GZIP_LAYERS = 3;

/** How many times a file is gzipped (0 = not at all); read to its end, so a cut-off one is refused. */
export async function gzipLayers(file: string): Promise<number> {
	let layers = 0;
	for (; layers < MAX_GZIP_LAYERS; layers++) {
		let head = Buffer.alloc(0);
		const first = new Writable({
			write(chunk: Buffer, _enc, done) {
				head = Buffer.concat([head, chunk]).subarray(0, 2);
				done(head.length === 2 ? new Error('enough') : null);
			}
		});
		await feed(file, layers, first).catch((e: Error) => {
			if (e.message !== 'enough') throw damaged(e);
		});
		if (head[0] !== 0x1f || head[1] !== 0x8b) break;
	}
	if (layers > 0)
		await feed(file, layers, new Writable({ write: (_chunk, _enc, done) => done() })).catch(
			(e: Error) => {
				throw damaged(e);
			}
		);
	return layers;
}
const damaged = (e: Error) =>
	new AgentError('bad_request', `the compressed file is damaged: ${e.message}`);

// ---- exec (dumps / restores) -------------------------------------------------------------------
defineOp('docker.exec', async ({ id, cmd, env, stdoutFile, stdinFile, gunzip, timeoutMs }, ctx) => {
	const layers = stdinFile && gunzip ? await gzipLayers(stdinFile) : 0;
	const args = ['exec', '-i', ...env.flatMap((e) => ['-e', e]), id, ...cmd];
	return new Promise((resolve, reject) => {
		const child = spawn(DOCKER_BIN, args, {
			env: { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root' },
			stdio: [stdinFile ? 'pipe' : 'ignore', 'pipe', 'pipe'],
			detached: true
		});
		const stdout = child.stdout!;
		const stderr = child.stderr!;
		let bytes = 0;
		let settled = false;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			fn();
		};
		const kill = () => {
			if (child.pid) {
				try {
					process.kill(-child.pid, 'SIGTERM');
				} catch {
					/* gone */
				}
			}
		};
		const timer = setTimeout(() => {
			kill();
			finish(() => reject(new AgentError('timeout', 'docker exec timed out')));
		}, timeoutMs);
		ctx.signal.addEventListener('abort', kill, { once: true });
		if (stdinFile && child.stdin) {
			// a command that ends before it has read everything tells why itself
			child.stdin.on('error', () => undefined);
			feed(stdinFile, layers, child.stdin).catch((e: NodeJS.ErrnoException) => {
				if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_PREMATURE_CLOSE')
					finish(() => reject(new AgentError('exec_failed', `stdin: ${e.message}`)));
			});
		}
		if (stdoutFile) {
			const out = createWriteStream(stdoutFile, { mode: 0o600 });
			out.on('error', (e) =>
				finish(() => reject(new AgentError('exec_failed', `stdout: ${e.message}`)))
			);
			stdout.on('data', (c: Buffer) => (bytes += c.length));
			stdout.pipe(out);
		} else {
			let buf = '';
			stdout.setEncoding('utf8');
			stdout.on('data', (c: string) => {
				bytes += Buffer.byteLength(c);
				buf += c;
				let nl: number;
				while ((nl = buf.indexOf('\n')) >= 0) {
					ctx.emit('log', { stream: 'out', line: buf.slice(0, nl) });
					buf = buf.slice(nl + 1);
				}
			});
		}
		let errTail = '';
		stderr.setEncoding('utf8');
		stderr.on('data', (c: string) => {
			errTail = (errTail + c).slice(-4000);
			for (const line of c.split('\n')) if (line) ctx.emit('log', { stream: 'err', line });
		});
		child.on('error', (e) =>
			finish(() => reject(new AgentError('exec_failed', `docker exec: ${e.message}`)))
		);
		child.on('close', (code) => {
			const done = () => finish(() => resolve({ ok: true as const, exitCode: code ?? -1, bytes }));
			if (stdoutFile) void stat(stdoutFile).then(done, done);
			else done();
			void errTail;
		});
	});
});

// ---- networks ----------------------------------------------------------------------------------
async function ensureNetwork(name: string): Promise<{ id: string; created: boolean }> {
	try {
		const n = json<{ Id: string }>(await api('GET', `/networks/${encodeURIComponent(name)}`));
		return { id: n.Id.slice(0, 12), created: false };
	} catch (e) {
		if (!(e instanceof AgentError) || e.code !== 'not_found') throw e;
	}
	const n = json<{ Id: string }>(
		await api('POST', '/networks/create', {
			Name: name,
			Driver: 'bridge',
			Options: { 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' },
			Labels: { [MANAGED_LABEL]: 'true' }
		})
	);
	return { id: n.Id.slice(0, 12), created: true };
}

defineOp('docker.network.ensure', async ({ name }) => ({
	ok: true as const,
	...(await ensureNetwork(name))
}));

// ---- compose -----------------------------------------------------------------------------------
/** `docker compose ps --format json` (one object per line, or one array on older versions). */
export function composeStates(
	text: string
): { service: string; state: string; exitCode: number }[] {
	const rows: unknown[] = [];
	const t = text.trim();
	if (!t) return [];
	try {
		const v = JSON.parse(t) as unknown;
		rows.push(...(Array.isArray(v) ? (v as unknown[]) : [v]));
	} catch {
		for (const line of t.split('\n'))
			try {
				rows.push(JSON.parse(line));
			} catch {
				// not a row
			}
	}
	return rows.flatMap((r) => {
		const o = r as { Service?: unknown; State?: unknown; ExitCode?: unknown };
		return typeof o.Service === 'string'
			? [
					{
						service: o.Service,
						state: typeof o.State === 'string' ? o.State : 'unknown',
						exitCode: typeof o.ExitCode === 'number' ? o.ExitCode : 0
					}
				]
			: [];
	});
}

defineOp('docker.compose', async ({ project, dir, file, verb, removeVolumes }, ctx) => {
	const base = [
		'compose',
		'-p',
		project,
		'--project-directory',
		dir,
		'-f',
		`${dir}/${file}`,
		'--progress',
		'plain'
	];
	const env = await composeEnv();
	// with the `env_file` entries left as they are: resolved, their content is in `environment` and
	// nothing says which file it came from. A Compose that does not know the flag reads them as before.
	const read = (flags: string[]) =>
		exec(DOCKER_BIN, [...base, 'config', '--format', 'json', ...flags], {
			timeoutMs: 60_000,
			cwd: dir,
			env
		});
	const cfg = await read(['--no-env-resolution'])
		.catch((e: unknown) => {
			const said =
				e instanceof AgentError ? (e.detail as { stderr?: string } | undefined) : undefined;
			if (/unknown flag/i.test(said?.stderr ?? '')) return read([]);
			throw e;
		})
		.catch((e: unknown) => {
			throw new AgentError(
				'bad_request',
				`compose config: ${e instanceof Error ? e.message : String(e)}`
			);
		});
	let parsed: unknown;
	try {
		parsed = JSON.parse(cfg.stdout);
	} catch {
		throw new AgentError('bad_request', 'compose config is not JSON');
	}
	const dangers = composeDangers(parsed, dir);
	if (dangers.length)
		throw new AgentError('forbidden', `compose file not allowed: ${dangers.join('; ')}`, {
			dangers
		});
	if (verb === 'config') return { ok: true as const, output: cfg.stdout.slice(0, 256 * 1024) };
	const args =
		verb === 'up'
			? ['up', '-d', '--remove-orphans']
			: verb === 'down'
				? ['down', ...(removeVolumes ? ['-v'] : [])]
				: verb === 'ps'
					? ['ps', '--all', '--format', 'json']
					: [verb];
	if (verb === 'ps') {
		const r = await exec(DOCKER_BIN, [...base, ...args], { timeoutMs: 60_000, cwd: dir });
		return { ok: true as const, output: r.stdout.slice(0, 256 * 1024) };
	}
	const code = await stream(DOCKER_BIN, [...base, ...args], ctx, 30 * 60_000, env);
	if (code !== 0) {
		// half done: what each service is left in goes to the log and the error, so the panel
		// shows which ones run and which do not
		const ps = await exec(DOCKER_BIN, [...base, 'ps', '--all', '--format', 'json'], {
			timeoutMs: 60_000,
			cwd: dir,
			okCodes: [0, 1]
		}).catch(() => null);
		const services = composeStates(ps?.stdout ?? '');
		for (const sv of services)
			ctx.emit('log', {
				line: `after the failure: ${sv.service} ${sv.state}${sv.exitCode ? ` (exit ${sv.exitCode})` : ''}`
			});
		throw new AgentError('exec_failed', `docker compose ${verb} exited with ${code}`, {
			code,
			services
		});
	}
	return { ok: true as const, output: '' };
});
