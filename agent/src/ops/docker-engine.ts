// The Docker Engine API over its socket, and the shapes it answers with. Part of docker.ts, which everything imports.
import http from 'node:http';
import type { DockerContainer, OpParams } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { access, constants } from 'node:fs';
import { currentSignal } from '../cancel.ts';
import { Lines } from '../lines.ts';

/** A fetch signal that ends at the timeout or when the op is cancelled. */
export const withTimeout = (ms: number): AbortSignal => {
	const op = currentSignal();
	return op ? AbortSignal.any([AbortSignal.timeout(ms), op]) : AbortSignal.timeout(ms);
};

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

type OnLine = (stream: 'out' | 'err', line: string) => void;
/**
 * Turns frames into lines per stream, as a terminal would draw them: a progress bar that only
 * returns the carriage is a line for each of its states, and a line that never ends comes in pieces
 * (see lines.ts).
 */
export class LineSplitter {
	private readers: Partial<Record<'out' | 'err', Lines>> = {};
	private onLine: OnLine = () => undefined;
	private reader(stream: 'out' | 'err'): Lines {
		return (this.readers[stream] ??= new Lines((line) => this.onLine(stream, line), { cr: true }));
	}
	push(frame: Frame, onLine: OnLine): void {
		this.onLine = onLine;
		this.reader(frame.stream).pushBytes(frame.data);
	}
	flush(onLine: OnLine): void {
		this.onLine = onLine;
		for (const s of ['out', 'err'] as const) this.readers[s]?.end();
	}
}

type RawPort = { IP?: string; PrivatePort: number; PublicPort?: number; Type: string };
export type RawContainer = {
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
		...(c.ImageID ? { imageId: c.ImageID.replace(/^sha256:/, '').slice(0, 12) } : {}),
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

export type RawStats = {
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
	if (p.tmpfs) hostConfig.Tmpfs = Object.fromEntries(p.tmpfs.map((path) => [path, '']));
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
			Retries: p.healthcheck.retries,
			// The first look came after a whole interval: whoever made or restarted a database waited ten
			// seconds for one that answered in the first. Every second while it starts, and a slow start
			// is no failure
			StartPeriod: 60 * 1e9,
			StartInterval: 1e9
		};
	return body;
}

// ---- engine client -----------------------------------------------------------------------------
type Resp = { status: number; body: string; headers: http.IncomingHttpHeaders };
let apiVersion: string | null = null;
/** The engine may have been replaced: its version is asked for again. */
export const forgetVersion = (): void => void (apiVersion = null);

export function rawRequest(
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
							// "no such container" is an answer of Docker; without Docker nothing is known
							e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'unavailable' : 'exec_failed',
							`docker: ${e.message}`
						)
			)
		);
		if (data !== undefined) req.write(data);
		req.end();
	});
}

export async function readAll(res: http.IncomingMessage, max = 32 * 1024 * 1024): Promise<string> {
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

export async function version(): Promise<string> {
	if (apiVersion) return apiVersion;
	apiVersion = negotiateApi(await ping());
	return apiVersion;
}

export async function api(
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

export function dockerMessage(text: string): string | null {
	try {
		const j = JSON.parse(text) as { message?: string };
		return j.message ?? null;
	} catch {
		return text.trim() || null;
	}
}

export const json = <T>(r: Resp): T => JSON.parse(r.body) as T;
export const q = (o: Record<string, string | number | boolean | undefined>) =>
	Object.entries(o)
		.filter(([, v]) => v !== undefined)
		.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
		.join('&');

export function installed(): Promise<boolean> {
	return new Promise((r) => access(DOCKER_BIN, constants.X_OK, (e) => r(!e)));
}

// ---- data folder ---------------------------------------------------------------------------------
export const DEFAULT_DOCKER_ROOT = '/var/lib/docker';
const ROOT_TTL_MS = 10 * 60_000;
export let root: { path: string; at: number } | null = null;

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
