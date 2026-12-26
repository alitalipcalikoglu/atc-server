// Containers: list, create, act on, logs, figures and commands inside them. Part of docker.ts, which everything imports.
import { cutLine, newestThatFit } from '../answer-fit.ts';
import http from 'node:http';
import type { DockerContainer, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { Writable, type Readable, type Duplex } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { createReadStream, createWriteStream } from 'node:fs';
import { defineOp } from './registry.ts';
import { ensureNetwork, UNDO_MS } from './docker-networks.ts';
import { containerStaysIn } from './stray-mounts.ts';
import { cleanup, currentSignal } from '../cancel.ts';
import { log } from '../log.ts';
import { localImage, sameImage } from './docker-images.ts';
import { lockResolvers } from '../resource-lock.ts';
import type { Names } from '../memory-watch.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { endMarked, EXEC_MARK } from '../marked.ts';
import { open } from 'node:fs/promises';
import { type LogRecord, tailJsonLog } from '../json-log.ts';
import {
	type RawContainer,
	toContainer,
	isImageId,
	MANAGED_LABEL,
	json,
	api,
	q,
	DEFAULT_NETWORK,
	createBody,
	version,
	rawRequest,
	dockerMessage,
	readAll,
	LineSplitter,
	parseMultiplexed,
	type RawStats,
	computeStats,
	DOCKER_BIN
} from './docker-engine.ts';
import { LINE_READ, Lines } from '../lines.ts';
import { caughtUp, gapLine, holdBack, LineMeter, type Flow } from '../output-flow.ts';

// ---- containers --------------------------------------------------------------------------------
/** On a container made from an image id: the name of the image, whose newer copy is an update. */
export const IMAGE_LABEL = 'atc.image';
/** The engine lists a bare image id once the name moved to a newer image: show the name again. */
async function withImage(raw: RawContainer): Promise<DockerContainer> {
	const c = toContainer(raw);
	if (!isImageId(raw.Image)) return c;
	const made = await madeFrom(raw);
	// made from an image by its id on purpose (a database keeps the image it runs when its
	// container is made again): the name it stands for is in a label
	const image = isImageId(made) ? (raw.Labels?.[IMAGE_LABEL] ?? made) : made;
	if (isImageId(image)) return c;
	const now = await localImage(image).catch(() => null);
	if (!now || now.Id === raw.ImageID) return { ...c, image };
	// the same image under another id (pulled by digest, as a restore does) is not an update:
	// compose would not recreate the container for it, and the flag would never go away
	const ran = raw.ImageID ? await localImage(raw.ImageID).catch(() => null) : null;
	return { ...c, image, imageUpdate: !ran || !sameImage(ran, now) };
}

/**
 * What each container was made from, by its id: that never changes while the container lives. It
 * was asked again for every container at every list (audit 2026-12-23).
 */
const madeBy = new Map<string, string>();
async function madeFrom(raw: RawContainer): Promise<string> {
	const known = madeBy.get(raw.Id);
	if (known !== undefined) return known;
	try {
		const made = (await inspect(raw.Id)).Config.Image;
		madeBy.set(raw.Id, made);
		return made;
	} catch {
		// not kept: the next list asks again
		return raw.Image;
	}
}
/** Containers whose image is looked up at one time. */
const IMAGE_LOOKUPS = 4;

defineOp('docker.containers', async ({ all, managed, images }) => {
	const filters = managed ? JSON.stringify({ label: [`${MANAGED_LABEL}=true`] }) : undefined;
	const list = json<RawContainer[]>(await api('GET', `/containers/json?${q({ all, filters })}`));
	if (images === false) return { containers: list.map(toContainer) };
	const containers = await mapLimit(list, IMAGE_LOOKUPS, withImage);
	// a whole list names every container there is: what is not in it is gone
	if (all && !managed) {
		const there = new Set(list.map((c) => c.Id));
		for (const id of madeBy.keys()) if (!there.has(id)) madeBy.delete(id);
	}
	return { containers };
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

defineOp('docker.container.action', async ({ id, action, timeoutSec, comesBack }) => {
	const cid = encodeURIComponent(id);
	const step = (what: 'start' | 'stop' | 'restart') =>
		api(
			'POST',
			`/containers/${cid}/${what}?${q({ t: timeoutSec })}`,
			undefined,
			(timeoutSec + 30) * 1000
		).catch((e: unknown) => {
			// 304: already in that state
			if (e instanceof AgentError && (e.detail as { status?: number } | undefined)?.status === 304)
				return null;
			throw e;
		});
	// what could not be started again is not stopped for a while either
	if (action === 'start' || action === 'restart' || comesBack) await containerStaysIn(id);
	if (action === 'remove')
		await api('DELETE', `/containers/${cid}?${q({ v: false, force: true })}`, undefined, 120_000);
	else if (action === 'kill') await api('POST', `/containers/${cid}/kill`);
	else if (action === 'restart') {
		await step('stop');
		// and again once it no longer runs: it may have put a link there in between
		await containerStaysIn(id);
		await step('start');
	} else await step(action);
	return { ok: true as const };
});

defineOp('docker.container.rename', async ({ id, name }) => {
	await api('POST', `/containers/${encodeURIComponent(id)}/rename?${q({ name })}`);
	return { ok: true as const };
});

/**
 * A step that takes back a container half made. Under a signal of its own: after a cancel (the
 * panel's patience ended, its connection went) no request was sent any more, so the container
 * stayed and kept its name (audit 2026-12-23).
 */
const undo = (step: () => Promise<unknown>): Promise<void> =>
	cleanup(step, UNDO_MS).then(
		() => undefined,
		(err: unknown) => log.warn({ err }, 'docker: a half-made container could not be removed')
	);

/** Removes the container of that name when this create made it: never started, made since `began`. */
async function dropHalfMade(name: string, began: number): Promise<void> {
	const it = await api('GET', `/containers/${encodeURIComponent(name)}/json`).then(
		(r) => json<{ Id: string; Created?: string; State?: { Status?: string } }>(r),
		() => null
	);
	if (!it || it.State?.Status !== 'created') return;
	// one that was there before would have refused the create with its name
	if (!(Date.parse(it.Created ?? '') >= began - 2000)) return;
	await api('DELETE', `/containers/${it.Id}?force=true`);
}

defineOp('docker.container.create', async (p) => {
	if (p.network === undefined || p.network === DEFAULT_NETWORK)
		await ensureNetwork(DEFAULT_NETWORK);
	const began = Date.now();
	let r: { Id: string };
	try {
		r = json<{ Id: string }>(
			await api('POST', `/containers/create?${q({ name: p.name })}`, createBody(p), 120_000)
		);
	} catch (e) {
		// cancelled while Docker was making it: the answer never came, the container may be there
		// and would keep the name
		if (currentSignal()?.aborted) await undo(() => dropHalfMade(p.name, began));
		throw e;
	}
	// one by one: creating a container on several networks at once needs API 1.44
	try {
		for (const name of p.extraNetworks ?? [])
			await api('POST', `/networks/${encodeURIComponent(name)}/connect`, { Container: r.Id });
	} catch (e) {
		// not started yet: leave no half-connected container behind under this name
		await undo(() => api('DELETE', `/containers/${r.Id}?force=true`));
		throw e;
	}
	if (p.start)
		try {
			await api('POST', `/containers/${r.Id}/start`, undefined, 120_000);
		} catch (e) {
			// it never ran (a port taken, a bad mount): no stopped container is left under this name,
			// so the same create can be tried again; its volumes stay
			await undo(() => api('DELETE', `/containers/${r.Id}?force=true`));
			throw e;
		}
	return { ok: true as const, id: r.Id.slice(0, 12) };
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
	onLine: (stream: 'out' | 'err', line: string) => void,
	/** Whom the lines go to: the engine is not read while they have not read what waits. */
	flow?: Flow
): Promise<void> {
	const splitter = new LineSplitter();
	let rest: Buffer = Buffer.alloc(0);
	for await (const chunk of res) {
		const b = chunk as Buffer;
		if (tty) splitter.push({ stream: 'out', data: b }, onLine);
		else {
			const parsed = parseMultiplexed(Buffer.concat([rest, b]));
			rest = Buffer.from(parsed.rest);
			for (const f of parsed.frames) splitter.push(f, onLine);
		}
		if (flow) await caughtUp(flow);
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

/** The names of the running containers by their full id, for the memory watch: asked in the
 * background, at most once in five seconds. */
export function containerNames(): Names {
	const names = new Map<string, string>();
	let asked = 0;
	return {
		of: (id) => names.get(id),
		ask: () => {
			if (Date.now() - asked < 5_000) return;
			asked = Date.now();
			void api('GET', '/containers/json', undefined, 10_000).then(
				(r) => {
					names.clear();
					for (const c of json<RawContainer[]>(r))
						names.set(c.Id, (c.Names?.[0] ?? c.Id.slice(0, 12)).replace(/^\//, ''));
				},
				() => undefined
			);
		}
	};
}
/**
 * Stops a container so that its restart rule does not bring it back, and looks whether it is: a
 * stop that met the start of its restart rule can end well and leave it running.
 */
export async function stopContainer(
	id: string,
	ask: typeof api = api,
	waitMs = 1_000
): Promise<void> {
	let why: unknown;
	for (let i = 0; i < 3; i++) {
		if (i > 0) await sleep(waitMs);
		try {
			await ask('POST', `/containers/${id}/stop?t=2`, undefined, 30_000);
			const c = json<{ State?: { Running?: boolean; Restarting?: boolean } }>(
				await ask('GET', `/containers/${id}/json`, undefined, 10_000)
			);
			if (!c.State?.Running && !c.State?.Restarting) return;
			why = new Error('it runs again after the stop');
		} catch (e) {
			// removed meanwhile: it does not come back either
			if (e instanceof AgentError && e.code === 'not_found') return;
			why = e;
		}
	}
	throw why;
}

defineOp('docker.logs', async ({ id, tail, since }) => {
	const own = await fileTail(id, tail);
	if (own) {
		const from = (since ?? 0) * 1000;
		return {
			lines: newestThatFit(
				own
					.filter((r) => !from || Date.parse(r.time) >= from)
					.map(({ stream, line }) => ({ stream, line: cutLine(line) }))
			)
		};
	}
	const { res, tty } = await logStream(id, { tail, since });
	const lines: { stream: 'out' | 'err'; line: string }[] = [];
	await consumeLogs(res, tty, (stream, line) => {
		if (lines.length < 5000) lines.push({ stream, line: cutLine(line) });
	});
	return { lines: newestThatFit(lines) };
});

defineOp('docker.logs.follow', async ({ id, tail }, ctx) => {
	// the engine only follows; the lines before that moment come from the file
	const own = await fileTail(id, 1);
	const { res, tty } = await logStream(id, { follow: true, tail: own ? 0 : tail });
	const opened = Date.now();
	const abort = () => res.destroy();
	ctx.signal.addEventListener('abort', abort, { once: true });
	// a container may write as fast as it likes: what goes to the reader is measured
	const meter = new LineMeter<{ stream: 'out' | 'err'; line: string; at: string }>(
		(l) => ctx.emit('log', l),
		(n) => ({ stream: 'err', line: gapLine(n), at: new Date().toISOString() })
	);
	try {
		for (const r of (own && (await fileTail(id, tail))) ?? [])
			if (!(Date.parse(r.time) > opened))
				ctx.emit('log', { stream: r.stream, line: r.line, at: r.time });
		await consumeLogs(
			res,
			tty,
			(stream, line) => meter.push({ stream, line, at: new Date().toISOString() }),
			ctx
		);
	} catch (e) {
		if (!ctx.signal.aborted) throw e;
	} finally {
		meter.flush();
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
const feed = (file: string, layers: number, to: Writable, signal?: AbortSignal): Promise<void> =>
	pipeline(
		[createReadStream(file), ...Array.from({ length: layers }, () => createGunzip()), to] as [
			Readable,
			...Duplex[],
			Writable
		],
		{ signal }
	);
const MAX_GZIP_LAYERS = 3;

/** How many times a file is gzipped (0 = not at all); read to its end, so a cut-off one is refused. */
export async function gzipLayers(file: string, signal?: AbortSignal): Promise<number> {
	// the whole file is read here, before the command: of a dump of gigabytes that took minutes
	// nobody could stop and no time limit counted (audit 2026-12-23)
	const stopped = (): AgentError | null =>
		signal?.aborted
			? signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
				? new AgentError('timeout', 'reading the compressed file timed out')
				: new AgentError('cancelled', 'docker exec cancelled')
			: null;
	let layers = 0;
	for (; layers < MAX_GZIP_LAYERS; layers++) {
		let head = Buffer.alloc(0);
		const first = new Writable({
			write(chunk: Buffer, _enc, done) {
				head = Buffer.concat([head, chunk]).subarray(0, 2);
				done(head.length === 2 ? new Error('enough') : null);
			}
		});
		await feed(file, layers, first, signal).catch((e: Error) => {
			if (e.message !== 'enough') throw stopped() ?? damaged(e);
		});
		if (head[0] !== 0x1f || head[1] !== 0x8b) break;
	}
	if (layers > 0)
		await feed(file, layers, new Writable({ write: (_chunk, _enc, done) => done() }), signal).catch(
			(e: Error) => {
				throw stopped() ?? damaged(e);
			}
		);
	return layers;
}
const damaged = (e: Error) =>
	new AgentError('bad_request', `the compressed file is damaged: ${e.message}`);

// ---- exec (dumps / restores) -------------------------------------------------------------------
/**
 * Writes `from` to `out` and resolves when every byte of it is in the file and the file is on the
 * disk: the stream has finished, the file is synced and is as long as what was read.
 */
export async function savedWhole(
	from: Readable,
	out: Writable,
	file: string,
	read: () => number
): Promise<void> {
	await pipeline(from, out);
	const handle = await open(file, 'r');
	try {
		await handle.sync();
		const { size } = await handle.stat();
		if (size !== read())
			throw new Error(`${size} bytes are in the file, ${read()} were written to it`);
	} finally {
		await handle.close();
	}
}

defineOp('docker.exec', async ({ id, cmd, env, stdoutFile, stdinFile, gunzip, timeoutMs }, ctx) => {
	const layers =
		stdinFile && gunzip
			? await gzipLayers(
					stdinFile,
					// a limit past what a timer can count is no limit
					timeoutMs < 2 ** 31
						? AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])
						: ctx.signal
				)
			: 0;
	if (ctx.signal.aborted) throw new AgentError('cancelled', 'docker exec cancelled');
	// the command carries a mark of its own: ending the docker client does not end what runs inside
	// the container, and by the mark it is found from here (marked.ts)
	const mark = randomUUID();
	const args = [
		'exec',
		'-i',
		'-e',
		`${EXEC_MARK}=${mark}`,
		...env.flatMap((e) => ['-e', e]),
		id,
		...cmd
	];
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
		/** Ends the client and the command inside the container; resolves once that one is gone. */
		const kill = async (): Promise<void> => {
			if (child.pid) {
				try {
					process.kill(-child.pid, 'SIGTERM');
				} catch {
					/* gone */
				}
			}
			await endMarked(EXEC_MARK, mark).catch(() => undefined);
		};
		// over only once the command is: the next dump or restore of this container must not start
		// beside it
		let ending: AgentError | null = null;
		let inside: Promise<void> = Promise.resolve();
		const end = (why: AgentError): void => {
			if (ending || settled) return;
			ending = why;
			inside = kill();
			// the client's end settles it (below); should that never come, this does
			void inside.then(() => setTimeout(() => finish(() => reject(why)), 2000).unref());
		};
		const timer = setTimeout(
			() => end(new AgentError('timeout', 'docker exec timed out')),
			timeoutMs
		);
		const onAbort = (): void => end(new AgentError('cancelled', 'docker exec cancelled'));
		ctx.signal.addEventListener('abort', onAbort, { once: true });
		if (ctx.signal.aborted) onAbort();
		if (stdinFile && child.stdin) {
			// a command that ends before it has read everything tells why itself
			child.stdin.on('error', () => undefined);
			feed(stdinFile, layers, child.stdin).catch((e: NodeJS.ErrnoException) => {
				if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_PREMATURE_CLOSE')
					finish(() => reject(new AgentError('exec_failed', `stdin: ${e.message}`)));
			});
		}
		/** The file is whole and on the disk; rejects with what stands in the way of that. */
		let written: Promise<void> = Promise.resolve();
		if (stdoutFile) {
			const out = createWriteStream(stdoutFile, { mode: 0o600 });
			stdout.on('data', (c: Buffer) => (bytes += c.length));
			// A dump counted as taken when the command had ended, with its last pieces still on
			// their way to the disk: one that failed there (a full or broken disk) left a dump cut
			// short that was trusted, and one that failed earlier left the command waiting in its
			// write for good, with its transaction open in the database (audit 2026-12-23).
			written = savedWhole(stdout, out, stdoutFile, () => bytes);
			// nobody reads the command any more: it is ended, in the container too
			written.catch((e: Error) => end(new AgentError('exec_failed', `stdout: ${e.message}`)));
		} else {
			// What waits for its line end has a bound (lines.ts): a command may never write one. The
			// panel reads these lines (a list of databases), so every one goes on, and the command
			// waits in its write while the panel has not read them (output-flow.ts).
			const out = new Lines((line) => ctx.emit('log', { stream: 'out', line }), {
				max: LINE_READ
			});
			const wait = holdBack(ctx, stdout);
			stdout.on('data', (c: Buffer) => {
				bytes += c.length;
				out.pushBytes(c);
				wait();
			});
			stdout.on('end', () => out.end());
		}
		const err = new Lines((line) => line && ctx.emit('log', { stream: 'err', line }));
		const waitErr = holdBack(ctx, stderr);
		stderr.on('data', (c: Buffer) => {
			err.pushBytes(c);
			waitErr();
		});
		stderr.on('end', () => err.end());
		child.on('error', (e) =>
			finish(() => reject(new AgentError('exec_failed', `docker exec: ${e.message}`)))
		);
		child.on('close', (code) => {
			ctx.signal.removeEventListener('abort', onAbort);
			// it was ended: the docker client says 0 when it is told to go, which is no success
			if (ending) {
				const why = ending;
				return void inside.then(() => finish(() => reject(why)));
			}
			void written.then(
				() => finish(() => resolve({ ok: true as const, exitCode: code ?? -1, bytes })),
				(e: Error) => finish(() => reject(new AgentError('exec_failed', `stdout: ${e.message}`)))
			);
		});
	});
});
