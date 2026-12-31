// Databases, stacks and single containers out of an opened backup. Data is prepared first, then the
// old container goes and its volumes are set aside; they are deleted only once the new one answers.
import { STACK_FILE } from '#lib/server/docker/compose-run.js';
import { insertStack } from '#lib/server/docker/stack-restore.js';
import { CONTENT_TAG_PREFIX, IMAGE_TAG, markedWith } from '#lib/backups.js';
import { archivedBuild, putBuild } from '#lib/server/images/build-restore.js';
import { loadSaved, SAVED_IMAGE } from '#lib/server/images/image-saved.js';
import { putStoreLink } from '#lib/server/store/install-restore.js';
import { dirname } from 'node:path';
import { COMPOSE_LABEL, SERVICE_LABEL } from '#lib/docker.js';
import { MAIL_STACK } from '#lib/shared/mail-stack.js';
import * as m from '#lib/paraglide/messages.js';
import { keepCopies } from '#lib/server/docker/stack-plan.js';
import { planOf, watchServices } from '#lib/server/docker/stack-watch.js';
import type { Archive } from '#lib/server/backup/archive.js';
import {
	type DockerDatabase,
	type DockerSource,
	dumpName,
	LOAD_SCRIPT,
	parseDockerSources,
	READY_SCRIPT,
	serviceTag,
	sourceTag,
	specOf
} from '#lib/server/backup/backup-docker.js';
import { INCONSISTENT_TAG, progressLines } from '#lib/server/backup/backup-runs.js';
import {
	assertNoMounts,
	bringFolder,
	exists,
	idOf,
	remove,
	type RestoreContext,
	setAside,
	wholeSqlite
} from '#lib/server/backup/restore-context.js';
import {
	create,
	type Definition,
	type DockerCtx,
	down,
	errorText,
	fileOf,
	filesOf,
	start,
	until,
	up,
	withTags
} from '#lib/server/backup/restore-docker-steps.js';
import { restoreLinkedSites } from '#lib/server/backup/restore-files.js';
import {
	bringImages,
	checkPins,
	createPinned,
	imagesOf,
	localImage,
	writeOldImages
} from '#lib/server/backup/restore-images.js';
import { putMailRecords } from '#lib/server/backup/restore-panel.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { pullWithProgress } from '#lib/server/databases/containers.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { stack } from '#lib/server/db/schema.js';
import {
	type ContainerCreateInput,
	type DockerVolume,
	inspectContainer,
	listContainers,
	listImages,
	listVolumes,
	placeContainer
} from '#lib/server/docker/docker.js';
import { pinnedRef } from '#lib/server/docker/image-pins.js';
import {
	MAX_COMPOSE_BYTES,
	stackHooks,
	stackJob,
	type StackRow,
	STACKS_DIR
} from '#lib/server/docker/stacks.js';
import { fake } from '#lib/server/fake.js';
import { log } from '#lib/server/log.js';
import { mailRuns, switchMail } from '#lib/server/mail/service.js';
import { getMail } from '#lib/server/mail/store.js';
import { follow } from '#lib/server/platform/jobs.js';
import type { JournalStep } from '#lib/server/platform/undo-steps.js';
import { getSetting } from '#lib/server/settings.js';
import type { DockerContainer, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

/** What the backup knew about Docker; empty for backups made before it was part of them. */
export function archivedSources(archive: Pick<Archive, 'db' | 'reveal'>): DockerSource[] {
	const value = getSetting('docker_sources_enc', archive.db);
	return value ? parseDockerSources(archive.reveal(value)) : [];
}

/** The volumes of a source whose data is mounted from elsewhere, in the backup or on this server. */
export function outsideVolumes(
	source: DockerSource,
	now: readonly Pick<DockerVolume, 'name' | 'options'>[]
): string[] {
	const here = new Set(
		now.filter((v) => Object.keys(v.options ?? {}).length > 0).map((v) => v.name)
	);
	return source.volumes.filter((v) => v.outside === true || here.has(v.name)).map((v) => v.name);
}

/**
 * Volumes and databases of a source the backup has nothing of. A database counts when its dump or
 * its own files are there. One lacking both used to be hidden by any other part of the stack: the
 * restore went on and put an empty database in the place of the present one.
 */
export function missingData(source: DockerSource, snapshots: readonly ResticSnapshot[]): string[] {
	const tag = sourceTag(source);
	const copied = new Set(filesOf(snapshots, source)?.paths ?? []);
	const dumped = source.databases.filter((d) =>
		withTags(snapshots, tag, serviceTag(dumpName(source, d)))
	);
	const covered = new Set(dumped.flatMap((d) => d.volumes));
	const known = new Set(source.volumes.map((v) => v.name));
	const lost = new Set(
		source.volumes.filter((v) => !covered.has(v.name) && !copied.has(v.path)).map((v) => v.name)
	);
	return [
		...lost,
		...source.databases
			.filter((d) => !dumped.includes(d))
			.filter((d) => {
				const folders = d.folders ?? [];
				// where its data lies is not known: only the files of the source could hold it
				if (d.volumes.length + folders.length === 0) return source.volumes.length === 0;
				// a volume without a name is in no copy of the files: only the dump would have it
				return (
					d.volumes.some((v) => lost.has(v) || !known.has(v)) || folders.some((f) => !copied.has(f))
				);
			})
			.map((d) => dumpName(source, d))
	];
}

/**
 * The service whose file asks for fewer containers than there are dumps (one scaled by hand); null:
 * none, or not known. Asked before anything is stopped: a dump without its container has no place.
 */
export function overCrowded(
	source: Pick<DockerSource, 'databases'>,
	/** Containers per service, as the saved file asks for them. */
	copies: ReadonlyMap<string, number> | undefined
): string | null {
	const over = source.databases.find(
		(d) =>
			source.databases.filter((x) => x.service === d.service).length >
			(copies?.get(d.service) ?? Infinity)
	);
	return over?.service ?? null;
}

export function dockerBlocked(
	source: DockerSource,
	snapshots: readonly ResticSnapshot[],
	containers: readonly DockerContainer[],
	db: Db = getDb()
): string | null {
	const missing = missingData(source, snapshots);
	if (missing.length) {
		// before 1.93.9 the dumps of several containers of one service had one name
		const alike = source.databases.filter(
			(d) =>
				missing.includes(dumpName(source, d)) &&
				dumpName(source, d) !== d.service &&
				withTags(snapshots, sourceTag(source), serviceTag(d.service))
		);
		const names = alike.map((d) => dumpName(source, d));
		const rest = missing.filter((name) => !names.includes(name));
		return [
			...(alike.length ? [m.restore_error_dumps_alike({ service: alike[0].service })] : []),
			...(rest.length ? [m.restore_error_no_data_of({ names: rest.join(', ') })] : [])
		].join(' ');
	}
	if (source.kind === 'container') {
		if (!source.spec) return m.restore_error_no_data();
		const there = containers.find((c) => c.name === source.name);
		const own = there?.labels['atc.kind'] === 'container' && !there.composeProject;
		return there && !own ? m.restore_error_container({ name: source.name }) : null;
	}
	const known = db.select().from(stack).where(eq(stack.name, source.name)).get();
	const stranger = !known && containers.some((c) => c.composeProject === source.name);
	return stranger ? m.restore_error_container({ name: source.name }) : null;
}

/**
 * The old container as the journal keeps it. Its variables (passwords, keys) are not
 * written into the journal as they are: encrypted with the panel's key.
 */
export function journalDefinition(d: Extract<Definition, { kind: 'container' }>) {
	return { ...d, spec: { ...d.spec, env: {} }, envEnc: encryptSecret(JSON.stringify(d.spec.env)) };
}
/** The old container or stack, read back from the journal. */
function definitionOf(
	old: NonNullable<Extract<JournalStep, { op: 'docker-back' }>['old']>
): Definition {
	if (old.kind === 'stack') return old;
	const { envEnc, ...rest } = old;
	const env = envEnc
		? z.record(z.string(), z.string()).parse(JSON.parse(decryptSecret(envEnc)))
		: (old.spec.env as Record<string, string>);
	return { ...rest, spec: { ...(rest.spec as ContainerCreateInput), env } };
}
/**
 * Makes the old container or stack again with the very images it ran. By the tag, a tag
 * that moved on since would start another version on the old data. The image by id when it is
 * still here, else by digest from the registry; without either the step ends, and the old data
 * waits where it is (another version is never started on it unasked).
 */
async function createOld(ctx: DockerCtx, d: Definition): Promise<void> {
	if (d.kind === 'stack') {
		if (fileOf(d) === STACK_FILE) return create(ctx, d);
		const images = await listImages();
		for (const [service, image] of Object.entries(d.images ?? {}))
			if (!localImage(images, image)) {
				if (!image.includes('@sha256:'))
					throw new Error(m.restore_error_old_image({ name: service, image }));
				await pullWithProgress(ctx.a, image, ctx.emit).catch((e: unknown) => {
					throw new Error(m.restore_error_old_image({ name: service, image }), { cause: e });
				});
			}
		ctx.emit(`-- images of the old containers: ${Object.values(d.images ?? {}).join(', ')}`);
		await writeOldImages(ctx, d);
		return create(ctx, d);
	}
	if (!d.imageId && !d.imageRef) return create(ctx, d);
	for (const name of new Set(['atc', ...d.spec.networks]))
		await ctx.a.call('docker.network.ensure', { name }, { timeoutMs: 60_000 });
	if (d.imageId)
		try {
			return void (await placeContainer({ ...d.spec, image: d.imageId }, false, ctx.a));
		} catch (e) {
			if (!/no such image|not found/i.test(errorText(e))) throw e;
		}
	const gone = d.imageRef ?? d.imageId ?? d.spec.image;
	if (!d.imageRef) throw new Error(m.restore_error_old_image({ name: d.name, image: gone }));
	ctx.emit(`-- image ${(d.imageId ?? '').slice(0, 19)} is gone here: ${d.imageRef}`);
	try {
		await pullWithProgress(ctx.a, d.imageRef, ctx.emit);
	} catch (e) {
		throw new Error(m.restore_error_old_image({ name: d.name, image: gone }), { cause: e });
	}
	await placeContainer({ ...d.spec, image: d.imageRef }, false, ctx.a);
}

/**
 * Starts what ran before the restore, and only that. Before: a stack stopped on purpose, or a
 * container stopped by hand, was started by a restore that was taken back. A journal written
 * before the state was kept starts everything, as it did then.
 */
async function startOld(ctx: DockerCtx, d: Definition): Promise<void> {
	if (d.kind === 'container') {
		if (d.running === false) return ctx.emit(`-- ${d.name} was stopped: left stopped`);
		return void (await start(ctx, d.name));
	}
	/** What came back is told when it does not stay up; there is nothing further to go back to. */
	const upAgain = async (): Promise<void> => {
		await up(ctx, d);
		await watchRestored(ctx, d).catch((e: unknown) => ctx.emit(`!! ${errorText(e)}`));
	};
	if (!d.running && !d.runningContainers) return upAgain();
	const made = await containersOf(d);
	if (made.length === 0) return;
	// by container (before: replicas of one service, some stopped by hand); 1.51.0 kept services
	const key = (c: DockerContainer) =>
		d.runningContainers ? c.name : (c.labels[SERVICE_LABEL] ?? c.name);
	const ran = new Set(d.runningContainers ?? d.running);
	// all of them ran: as `up` starts them, in the order of their dependencies
	if (made.every((c) => ran.has(key(c)))) return upAgain();
	for (const c of made)
		if (ran.has(key(c))) await start(ctx, c.name);
		else ctx.emit(`-- ${c.name} was stopped: left stopped`);
}

const containersOf = async (d: Pick<Definition, 'kind' | 'name'>) =>
	(await listContainers(true)).filter((c) =>
		d.kind === 'stack' ? c.composeProject === d.name : c.name === d.name
	);
/** Makes a volume; one of a stack with its label, by which backups and clean-ups know it. */
const makeVolume = (ctx: DockerCtx, name: string, stack?: string) =>
	ctx.a.call('docker.volume.create', { name, ...(stack ? { stack } : {}) }, { timeoutMs: 60_000 });
/** Volumes that belong to the definition on this server, by name. */
async function volumesOf(
	source: Pick<DockerSource, 'name'> & { volumes: readonly { name: string }[] }
): Promise<Map<string, string>> {
	const names = new Set(source.volumes.map((v) => v.name));
	return new Map(
		(await listVolumes())
			.filter((v) => names.has(v.name) || v.labels[COMPOSE_LABEL] === source.name)
			.map((v) => [v.name, v.mountpoint])
	);
}

/** A volume another container works with cannot be exchanged underneath it. */
async function assertNotShared(
	own: readonly DockerContainer[],
	volumes: ReadonlyMap<string, string>
): Promise<void> {
	for (const c of await listContainers(true)) {
		if (own.some((o) => o.id === c.id)) continue;
		const shared = (await inspectContainer(c.id)).mounts.find(
			(x) => x.type === 'volume' && volumes.has(x.source)
		);
		if (shared) throw new Error(m.restore_error_shared({ volume: shared.source, name: c.name }));
	}
}

/** Puts a folder in place of what a volume holds. */
async function fillVolume(ctx: DockerCtx, mountpoint: string, from: string): Promise<void> {
	if (await exists(ctx.a, mountpoint)) await remove(ctx.a, mountpoint);
	await ctx.a.call(
		'fs.transfer',
		{ from, to: mountpoint, move: true },
		{ timeoutMs: UNLIMITED_MS }
	);
	await ctx.a.call('fs.sync', { paths: [mountpoint] }, { timeoutMs: 600_000 });
}

/**
 * A folder of the server that a database keeps its files in: empty when a dump is loaded next, else
 * what the backup has of it (`from`). The present one is set aside.
 */
export async function freshFolder(
	ctx: RestoreContext,
	folder: string,
	from: string | null
): Promise<void> {
	const { a, undo } = ctx;
	const fill = from !== null && (await exists(a, from));
	// only "not there" means not there; an agent that did not answer or a disk that failed
	// ends the restore before anything changed, or a folder that is there would be taken for none
	const st = await a
		.call('fs.stat', { path: folder }, { timeoutMs: 20_000 })
		.catch((e: unknown) => {
			if (e instanceof AgentError && e.code === 'not_found') return null;
			throw e;
		});
	// a backup without any of it: the files that came with the stack's own folder are used
	if (from !== null && !fill) return;
	if (st) await setAside(ctx, folder);
	// what moves in keeps what it is: only that goes when the restore is taken back
	const id = fill ? await idOf(a, from) : undefined;
	await undo.add(`remove ${folder}`, { op: 'remove', path: folder, ...(id ? { id } : {}) });
	if (fill) {
		// there already in most cases; anything else shows its reason here, the move only that it failed
		await a
			.call('fs.mkdir', { path: dirname(folder) })
			.catch((err: unknown) => log.warn({ err, folder }, 'restore: parent folder not made'));
		await a.call('fs.transfer', { from, to: folder, move: true }, { timeoutMs: UNLIMITED_MS });
	} else if (st) {
		await a.call('fs.mkdir', { path: folder, mode: st.mode & 0o7777 });
		await a.call('fs.chown', {
			path: folder,
			user: String(st.uid),
			group: String(st.gid),
			recursive: false
		});
	}
}

/**
 * The container a dump is loaded into: the one it was taken from, by name. Under another name it is
 * the only one of its service; one of several would be a guess.
 */
export function ownContainer<T extends Pick<DockerContainer, 'name' | 'labels'>>(
	list: readonly T[],
	d: Pick<DockerDatabase, 'service' | 'containerName'>,
	ofStack: boolean,
	/** The only database of its service: whatever the one container is called, it is that one's. */
	alone = true
): T | undefined {
	if (!ofStack) return list[0];
	const same = list.filter((c) => c.labels[SERVICE_LABEL] === d.service);
	return (
		same.find((c) => c.name === d.containerName) ??
		(alone && same.length === 1 ? same[0] : undefined)
	);
}

/** One question whether a database is ready; the wait around it asks again. */
const READY_ASK_MS = 10_000;

async function loadDump(ctx: RestoreContext, d: DockerDatabase, name: string, file: string) {
	const run = (script: string, stdinFile?: string, timeoutMs = UNLIMITED_MS) =>
		ctx.a.call(
			'docker.exec',
			{ id: name, cmd: ['sh', '-c', script], env: [], stdinFile, timeoutMs },
			{
				timeoutMs: Math.min(timeoutMs + 20_000, UNLIMITED_MS),
				onEvent: (e, data) => e === 'log' && ctx.emit(String((data as { line: string }).line))
			}
		);
	await start(ctx, name);
	await until(name, () =>
		run(READY_SCRIPT[d.engine], undefined, READY_ASK_MS).then(
			(r) => r.exitCode === 0,
			() => false
		)
	);
	ctx.emit(`-- load ${d.service}`);
	const r = await run(LOAD_SCRIPT[d.engine], file);
	if (r.exitCode !== 0) throw new Error(`${d.service}: load exited with ${r.exitCode}`);
}

/** Everything that should run does, and no health check says otherwise. */
export const settledDown = (list: readonly Pick<DockerContainer, 'state' | 'status'>[]): boolean =>
	list.length > 0 &&
	list.every(
		(c) =>
			(c.state === 'running' && !/\((health: starting|unhealthy)\)/.test(c.status)) ||
			// a helper that does its work once and ends
			(c.state === 'exited' && /^Exited \(0\)/.test(c.status))
	);

/** What stands ready before the present one is stopped. */
type Brought = {
	work: string;
	dumps: { database: DockerDatabase; file: string }[];
	folder: Awaited<ReturnType<typeof bringFolder>> | null;
	pins: Awaited<ReturnType<typeof bringImages>>;
	/** The volumes there are now, with their folders. */
	before: Map<string, string>;
	/** The volumes the backup has. */
	brought: Set<string>;
	exchanged: [string, string][];
	/** Where each of them waits while the new one is made. */
	aside: Record<string, string>;
	/** The ones Compose had made. */
	labelled: string[];
};

async function assertRoom(ctx: DockerCtx, source: DockerSource, dir: string): Promise<void> {
	if (source.databases.length < 2) return;
	const { plan } = await planOf({ project: source.name, dir, file: STACK_FILE }, ctx.a);
	const crowd = overCrowded(source, plan?.copies);
	if (crowd) throw new Error(m.restore_error_copies({ service: crowd }));
}

/** First: everything out of the repository, on the disk the volumes are on, and looked at. */
async function bringOut(ctx: RestoreContext, source: DockerSource, dir: string): Promise<Brought> {
	const { a, undo, emit, stamp } = ctx;
	const { name } = source;
	const before = await volumesOf(source);
	const anyPath = [...before.values()][0] ?? source.volumes[0]?.path;
	const dockerRoot = anyPath?.split('/volumes/')[0] ?? '/var/lib/docker';
	const work = `${dockerRoot}/atc-restore-${stamp}`;
	// where each volume waits while the new one is made, named before anything moves: the panel's
	// start finds every one of them, also when it ended in the middle of the moves
	// Only what the backup brings is exchanged. A volume made after the backup has no other copy: it
	// was set aside with the rest and then deleted, without a word
	const brought = new Set(source.volumes.map((v) => v.name));
	const exchanged = [...before].filter(([v]) => brought.has(v));
	const aside = Object.fromEntries(exchanged.map(([v]) => [v, `${work}/before/${v}`]));
	const labelled = (await listVolumes())
		.filter((v) => before.has(v.name) && v.labels[COMPOSE_LABEL] === name)
		.map((v) => v.name);
	// the only copy of the old data: never deleted while a volume still waits in there
	await undo.add('temporary files', {
		op: 'remove',
		path: work,
		keepWhile: Object.values(aside)
	});
	await a.call('fs.mkdir', { path: work, mode: 0o700 });
	ctx.finish.push(() => remove(a, work));
	const tag = sourceTag(source);
	const files = filesOf(ctx.snapshots, source);
	if (files) {
		emit(`-- files ${files.id.slice(0, 8)}`);
		if (files.tags.includes(INCONSISTENT_TAG))
			emit(
				'-- note: this copy was taken from live database files after a failed dump; it may not be consistent'
			);
		await ctx.restic.call(
			'restic.restore',
			{ repo: ctx.repo!.spec, snapshot: files.id, target: `${work}/files`, include: [] },
			{ timeoutMs: UNLIMITED_MS, onEvent: progressLines(emit) }
		);
	}
	for (const v of files ? source.volumes : [])
		await wholeSqlite(ctx, `${work}/files`, v.path, `${work}/files${v.path}`);
	const dumps: { database: DockerDatabase; file: string }[] = [];
	for (const d of source.databases) {
		const called = dumpName(source, d);
		const snapshot = withTags(ctx.snapshots, tag, serviceTag(called));
		if (!snapshot) continue;
		const file = `${work}/${called}.sql`;
		emit(`-- dump ${called} ${snapshot.id.slice(0, 8)}`);
		await ctx.restic.call(
			'restic.dump',
			{
				repo: ctx.repo!.spec,
				snapshot: snapshot.id,
				path: `/docker/${called}.sql`,
				outFile: file
			},
			{ timeoutMs: UNLIMITED_MS }
		);
		dumps.push({ database: d, file });
	}
	// a server that never had a stack has no folder for them
	if (source.kind === 'stack' && !(await exists(a, dirname(dir))))
		await a.call('fs.mkdir', { path: dirname(dir), mode: 0o750 });
	const folder = source.kind === 'stack' ? await bringFolder(ctx, dir) : null;
	if (folder && !folder.found) throw new Error(m.restore_error_no_data());

	// what came out is looked at once more while the present one still runs
	const dumpedVolumes = new Set(dumps.flatMap((x) => x.database.volumes));
	const lacking: string[] = [];
	for (const v of source.volumes)
		if (!dumpedVolumes.has(v.name) && !(await exists(a, `${work}/files${v.path}`)))
			lacking.push(v.name);
	for (const d of source.databases)
		if (!dumps.some((x) => x.database === d))
			for (const f of d.folders ?? []) if (!(await exists(a, `${work}/files${f}`))) lacking.push(f);
	for (const { database: d, file } of dumps)
		if ((await a.call('fs.stat', { path: file }, { timeoutMs: 20_000 })).size === 0)
			lacking.push(dumpName(source, d));
	if (lacking.length)
		throw new Error(m.restore_error_no_data_of({ names: [...new Set(lacking)].join(', ') }));

	const built = folder && archivedBuild(ctx, name);
	if (built) {
		const path = `${folder.at}/${STACK_FILE}`;
		const file = await a.call(
			'fs.read',
			{ path, maxBytes: MAX_COMPOSE_BYTES },
			{ timeoutMs: 20_000 }
		);
		const saved = withTags(ctx.snapshots, tag, IMAGE_TAG);
		const content = saved ? markedWith(saved.tags, CONTENT_TAG_PREFIX) : (source.built ?? null);
		const loaded =
			saved &&
			(await loadSaved(name, file.content, {
				content,
				agent: a,
				emit,
				file: `${work}/image.tar`,
				dump: () =>
					ctx.restic.call(
						'restic.dump',
						{
							repo: ctx.repo!.spec,
							snapshot: saved.id,
							path: `/${SAVED_IMAGE}`,
							outFile: `${work}/image.tar`
						},
						{ timeoutMs: UNLIMITED_MS }
					)
			}));
		const compose = loaded ?? file.content;
		const other =
			(await stackHooks.beforeRestore(built, compose, emit, a, {
				newer: ctx.newerImages,
				content
			})) ??
			loaded ??
			null;
		if (other !== null)
			await a.call('fs.write', {
				path,
				content: other,
				encoding: 'utf8',
				mode: 0o640,
				createOnly: false
			});
	}
	const pins = await bringImages(ctx, source.images ?? {});
	if (folder) {
		await checkPins(ctx, { name, dir: folder.at }, pins);
		await assertRoom(ctx, source, folder.at);
	}
	return { work, dumps, folder, pins, before, brought, exchanged, aside, labelled };
}

/** Second: the current one goes; its volumes move aside. */
async function setPresentAside(
	ctx: RestoreContext,
	source: DockerSource,
	dir: string,
	had: boolean,
	{ work, before, brought, exchanged, aside, labelled }: Brought
): Promise<void> {
	const { a, undo, emit } = ctx;
	const { name } = source;
	const there = await containersOf(source);
	await assertNotShared(there, before);
	const old: Definition | null =
		source.kind === 'stack'
			? had
				? {
						kind: 'stack',
						name,
						dir,
						images: await imagesOf(there),
						runningContainers: there.filter((c) => c.state === 'running').map((c) => c.name)
					}
				: null
			: there.length > 0
				? await inspectContainer(there[0].id).then((d) => ({
						kind: 'container' as const,
						name,
						spec: specOf(d),
						running: there[0].state === 'running',
						imageId: d.imageId,
						...(pinnedRef(d.image, d.imageDigests ?? [])
							? { imageRef: pinnedRef(d.image, d.imageDigests ?? [])! }
							: {})
					}))
				: null;
	await undo.add('old containers', {
		op: 'docker-back',
		name: source.name,
		volumes: source.volumes.map((v) => v.name),
		before: Object.fromEntries(before),
		aside,
		labelled,
		old: old && (old.kind === 'stack' ? old : journalDefinition(old))
	});
	if (old) {
		emit('-- stop');
		await down(ctx, old);
	}
	await a.call('fs.mkdir', { path: `${work}/before`, mode: 0o700 });
	for (const v of before.keys())
		if (!brought.has(v)) emit(`-- volume ${v} is not in the backup: left as it is`);
	for (const [v, path] of exchanged) {
		emit(`-- set aside volume ${v}`);
		// from here on the data is there and nowhere else
		await a.call('fs.rename', { from: path, to: aside[v], overwrite: false });
		await a.call('docker.volume.remove', { name: v }, { timeoutMs: 60_000 });
	}
}

/** Third: the one from the backup, with its data in it, until it runs. */
async function putNew(
	ctx: RestoreContext,
	source: DockerSource,
	next: Definition,
	putStack: () => Promise<void>,
	{ work, dumps, folder, pins }: Brought
): Promise<void> {
	const { a, undo, emit } = ctx;
	const { name } = source;
	if (folder) {
		await folder.put();
		await putStack();
	}
	for (const d of source.databases)
		for (const f of d.folders ?? [])
			await freshFolder(ctx, f, dumps.some((x) => x.database === d) ? null : `${work}/files${f}`);
	// made by hand, not by the compose file: it has to be there before the services are
	for (const v of source.volumes) if (v.external) await makeVolume(ctx, v.name);
	await undo.add(
		'new containers',
		next.kind === 'stack'
			? { op: 'compose-down', project: next.name, dir: next.dir }
			: { op: 'container-remove', name: next.name },
		() => down(ctx, next)
	);
	await createPinned(ctx, next, pins);
	// Compose makes the volumes of the services it starts and no others: the data of a service that
	// is gone from the file, or waits behind a profile, was passed over and its last copy deleted
	let made = await volumesOf(source);
	for (const v of source.volumes) {
		if (made.has(v.name)) continue;
		emit(`-- volume ${v.name} is used by no service that starts: made by itself`);
		await makeVolume(ctx, v.name, source.kind === 'stack' && !v.external ? name : undefined);
	}
	made = await volumesOf(source);
	for (const v of source.volumes) {
		const from = `${work}/files${v.path}`;
		if (!(await exists(a, from))) continue;
		const at = made.get(v.name);
		if (at === undefined) throw new Error(m.restore_error_no_data_of({ names: v.name }));
		emit(`-- fill volume ${v.name}`);
		await fillVolume(ctx, at, from);
	}
	for (const { database: d, file } of dumps) {
		const own = ownContainer(
			await containersOf(next),
			d,
			next.kind === 'stack',
			dumpName(source, d) === d.service
		);
		if (!own) throw new Error(m.restore_error_no_answer({ name: dumpName(source, d) }));
		await loadDump(ctx, d, own.name, file);
	}
	await up(ctx, next);
	// as after any start of a stack: a service that is missing, a copy too few, one that ended
	const watched = next.kind === 'stack' && (await watchRestored(ctx, next));
	if (!watched) await until(name, async () => settledDown(await containersOf(next)));
}

/**
 * Holds a stack that was started to what its file asks for; false: the answer said nothing of it.
 * A list of the containers that are there never showed the ones that are not, and a file that asks
 * for none at all was taken for a failure.
 */
async function watchRestored(
	ctx: DockerCtx,
	d: Extract<Definition, { kind: 'stack' }>
): Promise<boolean> {
	const file = { project: d.name, dir: d.dir, file: fileOf(d) };
	const copies = await watchServices(file, ctx.emit, ctx.a);
	if (copies) keepCopies(d.name, copies);
	return copies !== null;
}

export async function restoreDockerItem(ctx: RestoreContext, id: string): Promise<void> {
	const { archive, db, undo, emit, stamp } = ctx;
	const source = archivedSources(archive).find((s) => sourceTag(s) === id);
	if (!source) throw new Error(m.restore_error_gone());
	const blocked = dockerBlocked(source, ctx.snapshots, await listContainers(true), db);
	if (blocked) throw new Error(blocked);
	// A volume whose data Docker mounts from elsewhere cannot be set aside and put back like a
	// folder of its own: the files would land under the mount and be covered by it at the first
	// start (before: that restore ended as done with the old data in place).
	const elsewhere = outsideVolumes(source, await listVolumes());
	if (elsewhere.length > 0)
		throw new Error(
			m.restore_error_outside_volume({ names: elsewhere.join(', '), count: elsewhere.length })
		);
	await assertNoMounts(source.databases.flatMap((d) => d.folders ?? []));
	const { name } = source;
	const dir = `${STACKS_DIR()}/${name}`;
	const next: Definition =
		source.kind === 'stack'
			? { kind: 'stack', name, dir }
			: { kind: 'container', name, spec: source.spec! };
	const currentRow = db.select().from(stack).where(eq(stack.name, name)).get();
	let mailCame = false;
	const putStack = async () => {
		const saved = archive.db.select().from(stack).where(eq(stack.name, name)).get();
		const row: StackRow = saved ?? { name, dir, createdAt: stamp, updatedAt: stamp };
		if (!currentRow)
			db.transaction((tx) => {
				insertStack(tx, { ...row, dir });
				undo.write('record', { op: 'delete', table: 'stack', key: name });
			});
		putStoreLink(ctx, name);
		putBuild(ctx, name);
		if (name === MAIL_STACK && getSetting('mail', archive.db)) {
			putMailRecords(ctx);
			mailCame = true;
		}
		await undo.saved();
	};
	/**
	 * The mail server is started anew with files made from the records of this server and with this
	 * server's certificate. Part of the restore: one that does not run with them is taken back
	 * (before: it was a step of the clean-up, whose failure was only a line in the log).
	 */
	const startMail = async () => {
		if (!mailCame) return;
		const on = getMail(db)?.enabled ?? false;
		await follow(switchMail(on, db), emit);
		// not `settledDown`: a mail server that ended without a fault is no helper that did its work
		if (on) await until(name, async () => mailRuns(await listContainers(true)));
	};
	// the stand-in for restic keeps no files, and all below is about them (the real tests run it)
	if (fake()) {
		if (source.kind === 'stack') {
			await putStack();
			await follow(stackJob({ name, dir, createdAt: '', updatedAt: '' }, 'up'), emit);
			await startMail();
		}
		return;
	}

	const got = await bringOut(ctx, source, dir);
	await setPresentAside(ctx, source, dir, currentRow !== undefined, got);
	await putNew(ctx, source, next, putStack, got);
	await startMail();
	await restoreLinkedSites(
		ctx,
		(s) =>
			s.kind === 'container' &&
			(source.kind === 'stack' ? (s.container ?? '').startsWith(`${name}/`) : s.container === name)
	);
}

/**
 * The journal's step for the containers a Docker restore replaced: the new volumes go, each old one
 * still waiting where it was set aside comes back, and the old containers are made and started
 * again. Safe to run again: a volume already back waits nowhere, a container already made is not
 * made twice.
 */
export async function putDockerBack(
	step: Extract<JournalStep, { op: 'docker-back' }>,
	ctx: DockerCtx
): Promise<void> {
	const source = { name: step.name, volumes: step.volumes.map((name) => ({ name })) };
	const before = new Map(Object.entries(step.before));
	const waiting = new Map<string, string>();
	for (const [v, path] of Object.entries(step.aside))
		if (await exists(ctx.a, path)) waiting.set(v, path);
	// only the volumes the restore added go. One still waiting for its old data is filled in
	// place, not removed: after a cut in the middle, the old containers made by then use it, and
	// the engine would refuse to remove it
	for (const v of (await volumesOf(source)).keys())
		if (!before.has(v))
			await ctx.a.call('docker.volume.remove', { name: v }, { timeoutMs: 60_000 });
	const old = step.old ? definitionOf(step.old) : null;
	try {
		// a stack is always made to the end: after a cut in the middle some of its containers are
		// there and some not, and `compose create` adds only what is missing
		if (old && (old.kind === 'stack' || (await containersOf(old)).length === 0))
			await createOld(ctx, old);
		const now = await volumesOf(source);
		for (const [v, path] of waiting) {
			if (!now.has(v)) await makeVolume(ctx, v, step.labelled?.includes(v) ? step.name : undefined);
			await fillVolume(ctx, before.get(v)!, path);
		}
		if (old) await startOld(ctx, old);
		// made and started from the pinned file: it has done its work
		if (old?.kind === 'stack' && fileOf(old) !== STACK_FILE)
			await ctx.a
				.call('fs.delete', { paths: [`${old.dir}/${fileOf(old)}`], recursive: false })
				.catch(() => undefined);
	} catch (e) {
		// the admin hears where the old data waits: it is there and nowhere else
		const left = [];
		for (const path of waiting.values()) if (await exists(ctx.a, path)) left.push(path);
		if (!left.length) throw e;
		throw new Error(`${errorText(e)}. ${m.restore_error_kept({ path: dirname(left[0]) })}`, {
			cause: e
		});
	}
}
