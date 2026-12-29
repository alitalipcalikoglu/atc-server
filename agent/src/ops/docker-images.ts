// Images, volumes and cleaning up; what registries say about an image. Part of docker.ts, which everything imports.
import { fetchOut } from '../fetch-out.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { defineOp } from './registry.ts';
import { holdVolume, releaseVolume, type VolumeInfo } from '../volume-hold.ts';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { engineAuth, saveAccounts, accountFor, registryOf } from '../registry-accounts.ts';
import { dataKind, staysBehind, volumeHolds, type Holds } from '../data-kinds.ts';
import { readConfig, checkLogin, registryConfig, registryDigest } from '../registry-config.ts';
import { throwIfCancelled } from '../cancel.ts';
import { jsonBounded } from '../bounded-body.ts';
import {
	version,
	rawRequest,
	q,
	dockerMessage,
	readAll,
	json,
	api,
	type RawContainer,
	withTimeout,
	COMPOSE_LABEL
} from './docker-engine.ts';
import { LINE_PARSED, Lines } from '../lines.ts';
import { PASSING, pullAgain, pullPause } from './pull-retry.ts';
import { setTimeout as sleep } from 'node:timers/promises';

/** What the engine's pull takes: the repository, and the tag or the digest. */
export function pullRef(image: string): { fromImage: string; tag: string } {
	const [named = image, digest] = image.split('@');
	const i = named.lastIndexOf(':');
	const hasTag = i > named.lastIndexOf('/');
	const fromImage = hasTag ? named.slice(0, i) : named;
	return { fromImage, tag: digest ?? (hasTag ? named.slice(i + 1) : 'latest') };
}

// ---- images / volumes / prune ------------------------------------------------------------------
async function pullOnce(
	image: string,
	ctx: { signal: AbortSignal; emit: (event: 'progress', data: unknown) => void }
): Promise<{ ok: true; image: string }> {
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
	let error: string | null = null;
	const lines = new Lines(
		(raw) => {
			const line = raw.trim();
			if (!line) return;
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
				/* not a line of the engine */
			}
		},
		{ max: LINE_PARSED }
	);
	for await (const chunk of res) lines.pushBytes(chunk as Buffer);
	lines.end();
	ctx.signal.removeEventListener('abort', abort);
	if (ctx.signal.aborted) throw new AgentError('cancelled', 'pull cancelled');
	if (error) throw new AgentError('exec_failed', error);
	return { ok: true as const, image: `${fromImage}:${tag}` };
}

/** One image, asked for again when the registry's trouble passes, as for the images of a stack. */
defineOp('docker.image.pull', async ({ image }, ctx) => {
	for (let turn = 0; ; turn++)
		try {
			return await pullOnce(image, ctx);
		} catch (e) {
			const wait = pullPause.ms[turn];
			if (ctx.signal.aborted || wait === undefined || !PASSING.test(errMessage(e))) throw e;
			ctx.emit('progress', { status: pullAgain(wait) });
			await sleep(wait, undefined, { signal: ctx.signal });
		}
});

defineOp('docker.images', async ({ shared }) => {
	const list = json<
		{
			Id: string;
			RepoTags?: string[] | null;
			RepoDigests?: string[] | null;
			Size: number;
			SharedSize?: number;
			Created: number;
		}[]
	>(await api('GET', `/images/json${shared ? '?shared-size=true' : ''}`, undefined, 120_000));
	return {
		images: list.map((i) => {
			const tags = (i.RepoTags ?? []).filter((t) => t !== '<none>:<none>');
			return {
				id: i.Id.replace(/^sha256:/, '').slice(0, 12),
				tags,
				digests: i.RepoDigests ?? [],
				size: i.Size,
				// -1: not worked out
				...(shared && (i.SharedSize ?? -1) >= 0 ? { shared: i.SharedSize } : {}),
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

defineOp('docker.dataKinds', async ({ paths }) => {
	// a few at a time: each is some folders read from a disk that other work reads too
	const kinds = await mapLimit([...new Set(paths)], 4, async (path) => ({
		path,
		kind: await dataKind(path)
	}));
	return { kinds: kinds.flatMap((k) => (k.kind ? [{ path: k.path, kind: k.kind }] : [])) };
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
					Options?: Record<string, string> | null;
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
			inUse: used.has(v.Name),
			...(Object.keys(v.Options ?? {}).length > 0 ? { options: v.Options! } : {})
		}))
	};
});

defineOp('docker.volume.hold', async ({ name, release }) => {
	if (release) {
		await releaseVolume(name);
		return { held: false };
	}
	const v = json<VolumeInfo>(await api('GET', `/volumes/${encodeURIComponent(name)}`));
	return { held: await holdVolume(name, v) };
});

defineOp('docker.volume.remove', async ({ name }) => {
	await api('DELETE', `/volumes/${encodeURIComponent(name)}`, undefined, 120_000);
	return { ok: true as const };
});

defineOp('docker.volume.create', async ({ name, stack }) => {
	const Labels = stack && {
		[COMPOSE_LABEL]: stack,
		'com.docker.compose.volume': name.startsWith(`${stack}_`) ? name.slice(stack.length + 1) : name
	};
	const r = json<{ Name: string }>(
		await api(
			'POST',
			'/volumes/create',
			{ Name: name, Driver: 'local', ...(Labels ? { Labels } : {}) },
			60_000
		)
	);
	return { ok: true as const, name: r.Name };
});

type HubTagRow = { name: string; last_updated?: string | null };
/** A page of a hundred tags with every platform of each is a few hundred kilobytes. */
export const HUB_ANSWER_MAX = 4 * 1024 * 1024;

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
	const rows =
		(await jsonBounded<{ results?: HubTagRow[] }>(r, HUB_ANSWER_MAX, 'Docker Hub tags')).results ??
		[];
	if (rows.length >= limit && !rows.some((t) => t.name === 'latest')) {
		// optional: a repository may have no `latest`, and the list is useful without it
		const one = await get(`${base}/latest`).catch(() => null);
		if (one?.ok) {
			const latest = await jsonBounded<HubTagRow>(one, HUB_ANSWER_MAX, 'Docker Hub tag').catch(
				() => null
			);
			if (latest) rows.push(latest);
		}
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
	return { tags: await hubTags(repo, limit, (url) => fetchOut(url, { signal })) };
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

export const localImage = async (ref: string): Promise<RawImage> =>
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
		fetchOut(url, { headers, method, signal });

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
			env: local.Config?.Env ?? [],
			id: local.Id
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

/** What each of the volumes named holds; one without anything that matters is left out. */
async function heldVolumes(names: ReadonlySet<string>): Promise<Map<string, Exclude<Holds, null>>> {
	const list = json<{ Volumes?: { Name: string; Mountpoint: string }[] | null }>(
		await api('GET', '/volumes')
	);
	const out = new Map<string, Exclude<Holds, null>>();
	for (const v of list.Volumes ?? []) {
		const holds = names.has(v.Name) ? await volumeHolds(v.Mountpoint) : null;
		if (holds) out.set(v.Name, holds);
	}
	return out;
}
defineOp('docker.volumeData', async ({ names }) => ({
	volumes: [...(await heldVolumes(new Set(names)))].map(([name, holds]) => ({ name, holds }))
}));

type Failed = { name: string; reason: string };
/** Deletes each by itself: one the engine refuses is told with its reason and holds up no other. */
async function each(names: readonly string[], remove: (name: string) => Promise<unknown>) {
	const gone = new Set<string>();
	const failed: Failed[] = [];
	for (const name of names)
		await remove(name).then(
			() => gone.add(name),
			(e: unknown) => failed.push({ name, reason: errMessage(e).slice(0, 500) })
		);
	return { gone, ...(failed.length ? { failed: failed.slice(0, 1000) } : {}) };
}

/**
 * Removes the volumes named, those still unused. The engine's own clean-up takes every unused one:
 * the data of a stack that is stopped went with it.
 */
async function pruneVolumes(names: ReadonlySet<string>) {
	const usage = json<{
		Volumes?: { Name: string; UsageData?: { Size: number; RefCount: number } | null }[] | null;
	}>(await api('GET', '/system/df?type=volume', undefined, 120_000));
	const free = (usage.Volumes ?? []).filter(
		(v) => v.UsageData?.RefCount === 0 && names.has(v.Name)
	);
	// asked again: what is in one may be the only copy
	const held = await heldVolumes(new Set(free.map((v) => v.Name)));
	const going = free.filter((v) => !staysBehind(v.Name, held.get(v.Name) ?? null));
	const { gone, failed } = await each(
		going.map((v) => v.Name),
		(name) => api('DELETE', `/volumes/${encodeURIComponent(name)}`)
	);
	return {
		ok: true as const,
		reclaimedBytes: going
			.filter((v) => gone.has(v.Name))
			.reduce((n, v) => n + Math.max(0, v.UsageData?.Size ?? 0), 0),
		deleted: gone.size,
		...(free.length > going.length ? { kept: free.length - going.length } : {}),
		...(failed ? { failed } : {})
	};
}

/** Removes the containers named (ids), those still stopped: the engine refuses one that runs. */
async function pruneContainers(ids: ReadonlySet<string>) {
	const list = json<{ Id: string; State: string; SizeRw?: number; Labels?: object | null }[]>(
		await api('GET', `/containers/json?${q({ all: true, size: true })}`, undefined, 120_000)
	).filter(
		(c) =>
			ids.has(c.Id.slice(0, 12)) &&
			!['running', 'restarting', 'paused'].includes(c.State) &&
			// the panel's databases stay: one that is stopped is not one that is not needed
			!('atc.database' in (c.Labels ?? {}))
	);
	const { gone, failed } = await each(
		list.map((c) => c.Id),
		(id) => api('DELETE', `/containers/${id}`)
	);
	return {
		ok: true as const,
		reclaimedBytes: list.filter((c) => gone.has(c.Id)).reduce((n, c) => n + (c.SizeRw ?? 0), 0),
		deleted: gone.size,
		...(failed ? { failed: failed.map((f) => ({ ...f, name: f.name.slice(0, 12) })) } : {})
	};
}

defineOp('docker.buildCache', async () => {
	const usage = json<{
		BuildCache?: { Size?: number; InUse?: boolean; Shared?: boolean }[] | null;
	}>(await api('GET', '/system/df?type=build-cache', undefined, 120_000));
	const free = (usage.BuildCache ?? []).filter((c) => !c.InUse);
	// what an image shares stays on the disk as long as the image does
	const own = free.filter((c) => !c.Shared);
	return { count: free.length, bytes: own.reduce((n, c) => n + Math.max(0, c.Size ?? 0), 0) };
});

defineOp('docker.prune', async ({ what, names }) => {
	if (what === 'volumes') return pruneVolumes(new Set(names));
	if (what === 'containers') return pruneContainers(new Set(names));
	const paths = {
		images: `/images/prune?${q({ filters: JSON.stringify({ dangling: ['true'] }) })}`,
		unusedImages: `/images/prune?${q({ filters: JSON.stringify({ dangling: ['false'], 'label!': ['atc.build'] }) })}`,
		// all: without it the engine leaves what images share and the images that build
		buildCache: '/build/prune?all=true',
		networks: '/networks/prune'
	} as const;
	const r = json<{
		SpaceReclaimed?: number;
		ImagesDeleted?: unknown[] | null;
		NetworksDeleted?: unknown[] | null;
		CachesDeleted?: unknown[] | null;
	}>(await api('POST', paths[what], undefined, 600_000));
	const deleted = (r.ImagesDeleted ?? r.NetworksDeleted ?? r.CachesDeleted ?? []).length;
	return { ok: true as const, reclaimedBytes: r.SpaceReclaimed ?? 0, deleted };
});
