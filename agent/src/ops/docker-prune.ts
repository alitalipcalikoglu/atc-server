// The clean-up of Docker: what may go is looked at first, and only what was named goes, one by one.
import { BUILT_PREFIX } from '../../../src/lib/shared/built-image.ts';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { throwIfCancelled } from '../cancel.ts';
import { HOLDS_MS, volumeHolds } from '../data-kinds.ts';
import { staysBehind, type Holds } from '../../../src/lib/shared/volume-data.ts';
import { api, json, q, type RawContainer } from './docker-engine.ts';
import { localImage } from './docker-images.ts';
import { defineOp } from './registry.ts';

/**
 * What each of the volumes named holds, every one of them: one the engine does not list (any more) or
 * that there was no time for is 'unknown', never "nothing".
 */
async function heldVolumes(names: ReadonlySet<string>): Promise<Map<string, Holds>> {
	const list = json<{ Volumes?: { Name: string; Mountpoint: string }[] | null }>(
		await api('GET', '/volumes')
	);
	const at = new Map((list.Volumes ?? []).map((v) => [v.Name, v.Mountpoint]));
	const until = Date.now() + HOLDS_MS;
	return new Map(
		await mapLimit([...names], 4, async (name): Promise<[string, Holds]> => {
			throwIfCancelled();
			return [name, await volumeHolds(at.get(name) ?? '', { until })];
		})
	);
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
	const going = free.filter((v) => !staysBehind(v.Name, held.get(v.Name)!));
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

type FreeImage = { Id: string; RepoTags?: string[] | null; RepoDigests?: string[] | null };
const idOf = (i: { Id: string }): string => i.Id.replace(/^sha256:/, '').slice(0, 12);
const usedImages = async (): Promise<Set<string>> =>
	new Set(
		json<RawContainer[]>(await api('GET', `/containers/json?${q({ all: true })}`)).map(
			(c) => c.ImageID ?? ''
		)
	);
/** The bytes all layers take together; null when the engine did not tell. */
const layerBytes = (): Promise<number | null> =>
	api('GET', '/system/df?type=image', undefined, 120_000).then(
		(r) => json<{ LayersSize?: number }>(r).LayersSize ?? null,
		() => null
	);

/** Removes one image: by its id, or by each of its names when it has more than one. */
async function dropImage(image: FreeImage): Promise<void> {
	const remove = (ref: string) =>
		api('DELETE', `/images/${encodeURIComponent(ref)}?${q({ force: false })}`, undefined, 120_000);
	const tags = (image.RepoTags ?? []).filter((t) => t !== '<none>:<none>');
	const names = tags.length ? tags : (image.RepoDigests ?? []);
	const moved: string[] = [];
	try {
		await remove(image.Id);
	} catch (e) {
		// the engine takes no id that several names stand for. Not while a container uses it by now:
		// all its names but the last would go
		if (!(e instanceof AgentError && e.code === 'conflict') || names.length < 2) throw e;
		if ((await usedImages()).has(image.Id)) throw e;
		for (const name of names) {
			// a build or a pull may have given the name to another image since the list was read
			const now = await localImage(name).catch((err: unknown) => {
				if (err instanceof AgentError && err.code === 'not_found') return null;
				throw err;
			});
			if (now?.Id === image.Id) await remove(name);
			else if (now) moved.push(name);
		}
		if (moved.length)
			throw new AgentError(
				'conflict',
				`${moved.join(', ')}: another image has this name by now, it was left alone`
			);
	}
}

/**
 * Removes the images named (short ids), those no container uses. The engine's own clean-up takes
 * every unused one: what came to be unused after the owner looked went with the rest.
 */
async function pruneImages(ids: ReadonlySet<string>, danglingOnly: boolean) {
	const used = await usedImages();
	const tagsOf = (i: FreeImage) => (i.RepoTags ?? []).filter((t) => t !== '<none>:<none>');
	let left = json<FreeImage[]>(await api('GET', '/images/json', undefined, 120_000)).filter(
		(i) =>
			ids.has(idOf(i)) &&
			!used.has(i.Id) &&
			// what an app built here can go back to
			!tagsOf(i).some((t) => t.startsWith(BUILT_PREFIX)) &&
			(!danglingOnly || tagsOf(i).length === 0)
	);
	const before = await layerBytes();
	let deleted = 0;
	let failed: Failed[] = [];
	// an image others were built on goes after those: as long as a round gets one away, once more
	for (let gone = 1; gone > 0 && left.length > 0;) {
		throwIfCancelled();
		const round = await each(
			left.map((i) => i.Id),
			(id) => dropImage(left.find((i) => i.Id === id)!)
		);
		gone = round.gone.size;
		deleted += gone;
		failed = round.failed ?? [];
		left = left.filter((i) => !round.gone.has(i.Id));
	}
	const after = before === null ? null : await layerBytes();
	return {
		ok: true as const,
		reclaimedBytes: before === null || after === null ? 0 : Math.max(0, before - after),
		deleted,
		...(failed.length
			? {
					failed: failed.map((f) => {
						const image = left.find((i) => i.Id === f.name);
						return {
							...f,
							name: (image && tagsOf(image)[0]) ?? f.name.replace(/^sha256:/, '').slice(0, 12)
						};
					})
				}
			: {})
	};
}

defineOp('docker.prune', async ({ what, names }) => {
	const only = new Set(names);
	if (what === 'volumes') return pruneVolumes(only);
	if (what === 'containers') return pruneContainers(only);
	if (what !== 'buildCache') return pruneImages(only, what === 'images');
	// the engine's own clean-up: a cache has no owner and holds nothing a build does not make again.
	// `all`: without it the engine leaves what images share and the images that build
	const r = json<{ SpaceReclaimed?: number; CachesDeleted?: unknown[] | null }>(
		await api('POST', '/build/prune?all=true', undefined, 600_000)
	);
	return {
		ok: true as const,
		reclaimedBytes: r.SpaceReclaimed ?? 0,
		deleted: (r.CachesDeleted ?? []).length
	};
});
