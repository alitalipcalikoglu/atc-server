// // The stacks and containers whose data a backup takes, as Docker and the agent tell of them.
import { COMPOSE_LABEL } from '#lib/docker.js';
import { agent } from '#lib/server/agent/client.js';
import {
	type DataKind,
	type DockerSource,
	dockerSources
} from '#lib/server/backup/backup-docker.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import {
	dockerStatus,
	inspectContainer,
	listContainers,
	listVolumes
} from '#lib/server/docker/docker.js';
import { listStacks } from '#lib/server/docker/stacks.js';
import { contentHere } from '#lib/server/images/image-releases.js';
import { log } from '#lib/server/log.js';
import { builtImage } from '#lib/shared/built-image.js';
import { DEPOT_STACK } from '#lib/shared/depot-stack.js';
import { errMessage } from '#lib/shared/error-message.js';
import { mapLimit } from '#lib/shared/limit.js';

const KINDS_AT_ONCE = 2000;

/** Containers inspected at once while the sources are read. */
const INSPECT_PARALLEL = 4;

/**
 * What the files of the folders tell of. An agent that cannot say (one from before this, during
 * an update) leaves the names of the images to go by, as it was. `unread` hears why nothing was told;
 * `unseen` are the folders that were not looked through (no right to read one below, too many): a
 * database among them may be copied as files.
 */
async function dataKinds(
	paths: string[],
	unread: (why: string) => void
): Promise<{ kinds: Map<string, DataKind>; unseen: Set<string> }> {
	const out = new Map<string, DataKind>();
	const unseen = new Set<string>();
	// (the agent takes this many at once; before, the rest was left out without a word)
	for (let i = 0; i < paths.length; i += KINDS_AT_ONCE) {
		const some = paths.slice(i, i + KINDS_AT_ONCE);
		const ask = () => agent.call('docker.dataKinds', { paths: some }, { timeoutMs: 120_000 });
		const answer = await ask()
			.catch(ask)
			.catch((err: unknown) => {
				log.warn({ err }, 'the kinds of data in the volumes could not be read');
				unread(errMessage(err));
				return { kinds: [], unread: [], cut: [] };
			});
		for (const path of [...answer.unread, ...answer.cut]) unseen.add(path);
		for (const k of answer.kinds) out.set(k.path, k.kind);
	}
	return { kinds: out, unseen };
}

/** What the engine says about each container, by name. */
export async function inspectAll(
	containers: readonly { id: string; name: string }[]
): Promise<Map<string, Awaited<ReturnType<typeof inspectContainer>>>> {
	const details: (readonly [string, Awaited<ReturnType<typeof inspectContainer>>])[] = [];
	for (let i = 0; i < containers.length; i += INSPECT_PARALLEL)
		details.push(
			...(await Promise.all(
				containers
					.slice(i, i + INSPECT_PARALLEL)
					.map(async (c) => [c.name, await inspectContainer(c.id)] as const)
			))
		);
	return new Map(details);
}

/** Every container there is, what the engine says about each, and the volumes. */
export type DockerRead = {
	containers: Awaited<ReturnType<typeof listContainers>>;
	details: Awaited<ReturnType<typeof inspectAll>>;
	volumes: Awaited<ReturnType<typeof listVolumes>>;
};

/**
 * The stacks and containers of the panel that hold data; none without a running Docker. With
 * `only`, just that stack and its containers are inspected (a backup before a store update).
 * `unread` hears why the data of some folders could not be told: the backup is no whole one then.
 */
export async function listDockerSources(
	db: Db = getDb(),
	only?: string,
	unread: (why: string) => void = () => undefined,
	/** What the caller has read of Docker a moment ago: asked for once, not twice. */
	read?: DockerRead
): Promise<DockerSource[]> {
	// the backups of other servers are in no backup of this one: they would fill its repository
	const stacks = listStacks(db).filter(
		(s) => s.name !== DEPOT_STACK && (only === undefined || s.name === only)
	);
	const every =
		read?.containers ??
		(await listContainers(true).catch(async (err: unknown) => {
			// a server that never had Docker has nothing of it to save, and its backup is whole; one that
			// has stacks and lost Docker, or whose Docker does not answer, is told of
			const here =
				stacks.length > 0 || (await dockerStatus().catch(() => null))?.installed !== false;
			if (here) throw err;
			return [];
		}));
	const containers = every.filter((c) =>
		only === undefined
			? stacks.some((s) => s.name === c.composeProject) || c.labels['atc.kind'] === 'container'
			: c.composeProject === only
	);
	if (stacks.length === 0 && containers.length === 0) return [];
	const details = read
		? new Map(
				containers.flatMap((c) => {
					const d = read.details.get(c.name);
					return d ? [[c.name, d] as const] : [];
				})
			)
		: await inspectAll(containers);
	const volumes = read?.volumes ?? (await listVolumes());
	// of one stack only what it uses: the volumes of all the others have nothing to say here
	const used = new Set([...details.values()].flatMap((d) => d.mounts.map((x) => x.source)));
	const folders = [
		...volumes
			.filter((v) => only === undefined || used.has(v.name) || v.labels[COMPOSE_LABEL] === only)
			.map((v) => v.mountpoint),
		...[...details.values()].flatMap((d) =>
			d.mounts.filter((x) => x.type === 'bind').map((x) => x.source)
		)
	].filter((path) => path.startsWith('/'));
	const { kinds, unseen } = await dataKinds([...new Set(folders)], unread);
	const sources = dockerSources(stacks, containers, volumes, details, kinds);
	const placeOf = new Map(volumes.map((v) => [v.name, v.mountpoint]));
	const unseenOf = (s: DockerSource): string[] => [
		...new Set(
			containers
				.filter((c) => (s.kind === 'stack' ? c.composeProject : c.name) === s.name)
				.flatMap((c) => details.get(c.name)?.mounts ?? [])
				.map((x) => (x.type === 'volume' ? (placeOf.get(x.source) ?? x.source) : x.source))
				.filter((path) => unseen.has(path))
		)
	];
	return mapLimit(sources, INSPECT_PARALLEL, async (found) => {
		const dark = unseenOf(found);
		const s = dark.length > 0 ? { ...found, unseen: dark } : found;
		const image = containers.find(
			(c) => c.composeProject === s.name && c.image.startsWith(builtImage(s.name, ''))
		)?.image;
		// an image that went since is no reason for no backup
		const built = image && (await contentHere(image, agent).catch(() => null));
		return built ? { ...s, built } : s;
	});
}
