// Images and volumes; what registries say about an image. Part of docker.ts, which everything imports.
import { mountOf, mountPoints } from '../mounts.ts';
import { fetchOut } from '../fetch-out.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { defineOp } from './registry.ts';
import { holdVolume, releaseVolume, type VolumeInfo } from '../volume-hold.ts';
import { mapLimit } from '../../../src/lib/shared/limit.ts';
import { engineAuth, saveAccounts, accountFor, registryOf } from '../registry-accounts.ts';
import { dataKind } from '../data-kinds.ts';
import { readConfig, checkLogin, registryConfig, registryDigest } from '../registry-config.ts';
import { contentOf } from '../image-content.ts';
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
import { lstat, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isProtected, realPathOf } from '../protected-paths.ts';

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
	const of = (state: 'unread' | 'cut') => kinds.filter((k) => k.kind === state).map((k) => k.path);
	return {
		kinds: kinds.flatMap(({ path, kind }) =>
			kind && kind !== 'unread' && kind !== 'cut' ? [{ path, kind }] : []
		),
		unread: of('unread'),
		cut: of('cut')
	};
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

/** Writable by its owner alone, or by anybody who can only take away what is his own (/tmp). */
const onlyRootChanges = (s: { uid: number; mode: number }, root: number): boolean =>
	s.uid === root && ((s.mode & 0o022) === 0 || (s.mode & 0o1000) !== 0);

/**
 * The folder of a volume, made where it is to be. The place it is made in has to be there, with the
 * disk it was chosen on (`mount`): one that is not mounted leaves an empty folder of its name, and
 * the backups of other servers would fill the system's own disk. Docker opens the path as root at every start, long after this look:
 * nobody but root may be able to put something else in the place of a folder on the way.
 */
export async function volumeFolder(
	folder: string,
	mount?: string,
	root = 0,
	mounted: () => Promise<string[]> = mountPoints
): Promise<string | null> {
	const points = await mounted();
	if (mount && !points.includes(mount))
		throw new AgentError('conflict', `${mount}: the disk is not connected`);
	if (isProtected(folder) || (await realPathOf(folder)) !== folder)
		throw new AgentError('forbidden', `${folder}: a link or a protected folder`);
	const depot = dirname(folder);
	const place = dirname(depot);
	const above: string[] = [];
	for (let at = place; ; at = dirname(at)) {
		above.push(at);
		if (at === '/') break;
	}
	for (const dir of above.reverse()) {
		const s = await lstat(dir).catch(() => null);
		if (!s?.isDirectory()) throw new AgentError('not_found', `${dir}: no such folder`);
		if (!onlyRootChanges(s, s.uid === 0 ? 0 : root))
			throw new AgentError('forbidden', `${dir}: another user may change this folder`);
	}
	for (const dir of [depot, folder]) {
		await mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
			if (e.code !== 'EEXIST') throw e;
		});
		const s = await lstat(dir);
		if (!s.isDirectory() || !onlyRootChanges(s, root))
			throw new AgentError('forbidden', `${dir}: another user may change this folder`);
	}
	return mountOf(points, folder);
}

defineOp('docker.volume.create', async ({ name, stack, folder, mount }) => {
	const on = folder ? { mount: await volumeFolder(folder, mount) } : {};
	const DriverOpts = folder && { type: 'none', o: 'bind', device: folder };
	const Labels = stack && {
		[COMPOSE_LABEL]: stack,
		'com.docker.compose.volume': name.startsWith(`${stack}_`) ? name.slice(stack.length + 1) : name
	};
	const r = json<{ Name: string }>(
		await api(
			'POST',
			'/volumes/create',
			{
				Name: name,
				Driver: 'local',
				...(Labels ? { Labels } : {}),
				...(DriverOpts ? { DriverOpts } : {})
			},
			60_000
		)
	);
	return { ok: true as const, name: r.Name, ...on };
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
			id: local.Id,
			content: contentOf(local)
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
