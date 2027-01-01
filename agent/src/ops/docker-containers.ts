// Containers: list, create, act on, logs, figures and commands inside them. Part of docker.ts, which everything imports.
import { setTimeout as sleep } from 'node:timers/promises';
import type { DockerContainer, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { cleanup, currentSignal } from '../cancel.ts';
import { log } from '../log.ts';
import { onHalfRestart, restartNotWanted, startedAgain } from '../half-restart.ts';
import { lockResolvers } from '../resource-lock.ts';
import {
	api,
	createBody,
	DEFAULT_NETWORK,
	dockerRoot,
	isImageId,
	json,
	MANAGED_LABEL,
	q,
	type RawContainer,
	toContainer
} from './docker-engine.ts';
import { localImage, sameImage } from './docker-images.ts';
import { ensureNetwork, UNDO_MS } from './docker-networks.ts';
import { defineOp } from './registry.ts';
import { containerStaysIn } from './stray-mounts.ts';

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
 * was asked again for every container at every list.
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
		FinishedAt?: string;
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
		AutoRemove?: boolean;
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

/**
 * The log file of each container, by its id: the same for as long as the container lives and Docker's
 * data folder stays where it is.
 */
const logPaths = new Map<string, string>();

/** Json log file of every container (running or not); empty when docker is not available. */
export async function containerLogFiles(): Promise<{ id: string; path: string }[]> {
	try {
		const list = JSON.parse((await api('GET', '/containers/json?all=1')).body) as { Id: string }[];
		const root = await dockerRoot();
		const ids = new Set(list.map((c) => c.Id));
		for (const id of logPaths.keys()) if (!ids.has(id)) logPaths.delete(id);
		const out: { id: string; path: string }[] = [];
		for (const id of ids) {
			// one that did not answer is asked again the next time
			const known = logPaths.get(id);
			const path = known?.startsWith(`${root}/`) ? known : await inspectLogPath(id);
			if (!path) continue;
			logPaths.set(id, path);
			out.push({ id, path });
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

/** A time of the engine; it says the year 1 for what never was. */
const happened = (at: string | undefined): string | null =>
	at && !at.startsWith('0001') ? at : null;

export async function inspect(id: string): Promise<RawInspect> {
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
		startedAt: happened(c.State.StartedAt),
		finishedAt: happened(c.State.FinishedAt),
		exitCode: c.State.ExitCode ?? null,
		oomKilled: c.State.OOMKilled === true,
		restartPolicy: c.HostConfig.RestartPolicy?.Name || 'no',
		...(c.HostConfig.AutoRemove && { autoRemove: true }),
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

/** When a container last ended, in seconds; null while it runs or when that is not known. */
async function finishedAt(id: string): Promise<number | null> {
	try {
		const c = await inspect(id);
		const at = c.State.Status === 'running' ? NaN : Date.parse(c.State.FinishedAt ?? '');
		return at > 0 ? Math.floor(at / 1000) : null;
	} catch {
		return null;
	}
}

/**
 * Whether somebody asked for the end of a container in the minutes before it (`docker stop`, the
 * panel, a compose command): the engine notes a `stop` or a `kill` then, and only a `die` when it ended by
 * itself. Many programs end with a code of failure when they are told to stop.
 */
defineOp('docker.container.stopAsked', async ({ id }) => {
	const now = Math.floor(Date.now() / 1000);
	const ended = await finishedAt(id);
	const r = await api(
		'GET',
		`/events?${q({
			since: Math.min(now, ended ?? now) - 600,
			until: now,
			filters: JSON.stringify({ container: [id], event: ['kill', 'stop'] })
		})}`
	);
	return { asked: r.body.includes('"Action"') };
});

/** What a container goes by: what was asked for, its id and its name. */
const namesOf = (id: string): Promise<string[]> =>
	api('GET', `/containers/${encodeURIComponent(id)}/json`, undefined, 20_000).then(
		(r) => {
			const { Id, Name } = json<{ Id?: string; Name?: string }>(r);
			return [id, ...(Id ? [Id] : []), ...(Name ? [Name.replace(/^\//, '')] : [])];
		},
		() => [id]
	);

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
	if (action === 'stop' || action === 'kill' || action === 'remove')
		await restartNotWanted('container', () => namesOf(id));
	// what could not be started again is not stopped for a while either
	if (action === 'start') await containerStaysIn(id);
	else if (action === 'restart' || comesBack) await containerStaysIn(id, true);
	if (action === 'remove')
		await api('DELETE', `/containers/${cid}?${q({ v: false, force: true })}`, undefined, 120_000);
	else if (action === 'kill') await api('POST', `/containers/${cid}/kill`);
	else if (action === 'restart') {
		await startedAgain(
			{ kind: 'container', id },
			() => step('stop'),
			async () => {
				// and again once it no longer runs: it may have put a link there in between
				await containerStaysIn(id);
				await step('start');
			},
			(2 * timeoutSec + 60) * 1000
		);
	} else await step(action);
	return { ok: true as const };
});

onHalfRestart('container', async ({ id }) => {
	await containerStaysIn(id);
	await api('POST', `/containers/${encodeURIComponent(id)}/start`, undefined, 60_000).catch(
		(e: unknown) => {
			if ((e as { detail?: { status?: number } }).detail?.status !== 304) throw e;
		}
	);
});

defineOp('docker.container.rename', async ({ id, name }) => {
	await api('POST', `/containers/${encodeURIComponent(id)}/rename?${q({ name })}`);
	return { ok: true as const };
});

/**
 * A step that takes back a container half made. Under a signal of its own: after a cancel (the
 * panel's patience ended, its connection went) no request was sent any more, so the container
 * stayed and kept its name.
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
