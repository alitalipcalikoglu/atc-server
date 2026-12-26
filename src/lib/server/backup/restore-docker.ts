// Databases, stacks and single containers out of an opened backup. Data is prepared first, then the
// old container goes and its volumes are set aside; they are deleted only once the new one answers.
import { MAIL_STACK } from '#lib/docker.js';
import { mailRuns, switchMail } from '#lib/server/mail/service.js';
import { getMail } from '#lib/server/mail/store.js';
import { putMailRecords } from '#lib/server/backup/restore-panel.js';
import { createHash, randomBytes } from 'node:crypto';
import { log } from '#lib/server/log.js';
import { fake } from '#lib/server/fake.js';
import type { JournalStep } from '#lib/server/platform/undo-steps.js';
import { dirname } from 'node:path';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { COMPOSE_LABEL, SERVICE_LABEL } from '#lib/docker.js';
import type { Archive } from '#lib/server/backup/archive.js';
import {
	LOAD_SCRIPT,
	READY_SCRIPT,
	parseDockerSources,
	serviceTag,
	sourceTag,
	specOf,
	type DockerDatabase,
	type DockerSource
} from '#lib/server/backup/backup-docker.js';
import {
	databaseStdin,
	dbTag,
	INCONSISTENT_TAG,
	progressLines
} from '#lib/server/backup/backups.js';
import {
	answers,
	databaseBack,
	provisionDatabase,
	pullWithProgress,
	withDataVolume
} from '#lib/server/databases/containers.js';
import {
	containerNameFor,
	getDatabase,
	listDatabases,
	volumeFor
} from '#lib/server/databases/rows.js';
import { DUMPS_DIR } from '#lib/server/databases/dumps.js';
import { withDatabase } from '#lib/server/databases/holds.js';
import { restoreDatabase } from '#lib/server/databases/load.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { database, site, stack, storeInstall, storeTemplate } from '#lib/server/db/schema.js';
import {
	inspectContainer,
	listContainers,
	listImages,
	listVolumes,
	placeContainer,
	type ContainerCreateInput,
	type DockerVolume
} from '#lib/server/docker/docker.js';
import { follow } from '#lib/server/platform/jobs.js';
import {
	bringFolder,
	exists,
	idOf,
	remove,
	assertNoMounts,
	setAside,
	wholeSqlite,
	type RestoreContext
} from '#lib/server/backup/restore-context.js';
import { putRow, restoreLinkedSites } from '#lib/server/backup/restore-files.js';
import { getSetting } from '#lib/server/settings.js';
import {
	MAX_COMPOSE_BYTES,
	STACK_FILE,
	STACKS_DIR,
	stackJob,
	type StackRow
} from '#lib/server/docker/stacks.js';
import {
	notPinned,
	pinImages,
	pullsAnew,
	resolvedImages
} from '#lib/server/store/compose-import.js';
import { pinnedRef, type ImagePins } from '#lib/server/docker/image-pins.js';
import type { DockerContainer, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/server/platform/error-text.js';
import * as m from '#lib/paraglide/messages.js';

const withTags = (snapshots: readonly ResticSnapshot[], ...tags: string[]) =>
	snapshots.find((s) => tags.every((t) => s.tags.includes(t)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WAIT_TRIES = 180;
async function until(what: string, test: () => Promise<boolean>, ms = 1000): Promise<void> {
	for (let i = 0; i < WAIT_TRIES; i++) {
		if (await test()) return;
		await sleep(ms);
	}
	throw new Error(m.restore_error_no_answer({ name: what }));
}

const notThere = (e: unknown): boolean => e instanceof AgentError && e.code === 'not_found';

/**
 * Stops a container before it goes, so that a database closes its files. One that is not there is
 * gone already. A stop that failed is said and the removal still tried; a removal that failed is
 * thrown with its own reason: what comes next would only fail on "the name is in use" and hide it
 * (audit 2026-12-23).
 */
export async function takeAway(ctx: DockerCtx, name: string): Promise<void> {
	const act = (action: 'stop' | 'remove') =>
		ctx.a.call(
			'docker.container.action',
			{ id: name, action, timeoutSec: 60 },
			{ timeoutMs: 180_000 }
		);
	await act('stop').catch((e: unknown) => {
		if (!notThere(e)) ctx.emit(`-- ${name} was not stopped: ${errMessage(e)}`);
	});
	await act('remove').catch((e: unknown) => {
		if (!notThere(e)) throw new Error(`${name} was not removed: ${errMessage(e)}`, { cause: e });
	});
}

// ---- databases ---------------------------------------------------------------------------------
/** Why a database of the backup cannot be restored right now. */
export function databaseBlocked(
	row: DatabaseRow,
	snapshots: readonly ResticSnapshot[],
	containers: readonly DockerContainer[],
	db: Db = getDb()
): string | null {
	if (!withTags(snapshots, dbTag(row.id))) return m.restore_error_no_dump();
	const other = listDatabases(db).find(
		(r) => r.id !== row.id && r.port !== null && r.port === row.port
	);
	if (other) return m.restore_error_port({ port: row.port!, name: other.name });
	// a container of this name that the panel has no record of belongs to somebody else
	const stranger =
		!getDatabase(row.id, db) && containers.some((c) => c.name === containerNameFor(row.id));
	return stranger ? m.restore_error_container({ name: containerNameFor(row.id) }) : null;
}

/** Stops a container and gives it another name; one that is not there is nothing to set aside. */
async function stopAside(a: RestoreContext['a'], name: string, aside: string): Promise<void> {
	const gone = (e: unknown) => {
		if (!(e instanceof AgentError && e.code === 'not_found')) throw e;
		return null;
	};
	const stopped = await a
		.call(
			'docker.container.action',
			{ id: name, action: 'stop', timeoutSec: 60 },
			{ timeoutMs: 180_000 }
		)
		.catch(gone);
	if (stopped)
		await a.call('docker.container.rename', { id: name, name: aside }, { timeoutMs: 60_000 });
}

/** A database out of a backup; held alone throughout, so no dump, update or removal runs under it. */
export const restoreDatabaseItem = (ctx: RestoreContext, id: string): Promise<void> =>
	withDatabase(id, () => restoreDatabaseHeld(ctx, id));

async function restoreDatabaseHeld(ctx: RestoreContext, id: string): Promise<void> {
	const { archive, db, a, undo, emit, stamp } = ctx;
	const saved = getDatabase(id, archive.db);
	if (!saved) throw new Error(m.restore_error_gone());
	const blocked = databaseBlocked(saved, ctx.snapshots, await listContainers(true), db);
	if (blocked) throw new Error(blocked);
	const recorded = getDatabase(id, db);
	// where the data of the one in use really is: what is taken away at the end is that volume
	const current = recorded && (await withDataVolume(recorded, a, db));
	const taken = new Set((await listVolumes()).map((v) => v.name));
	const row: DatabaseRow = {
		...saved,
		passwordEnc: archive.secret(saved.passwordEnc),
		rootPasswordEnc: saved.rootPasswordEnc && archive.secret(saved.rootPasswordEnc),
		// never the volume that is in use: it stays untouched until the restored one answers
		volume: taken.has(volumeFor(id)) ? `${volumeFor(id)}-${stamp}` : volumeFor(id)
	};

	const { filename } = databaseStdin(row);
	const path = `${DUMPS_DIR()}/${id}/restore-${stamp}${filename.slice(filename.lastIndexOf('.'))}`;
	await a.call('fs.mkdir', { path: `${DUMPS_DIR()}/${id}` }).catch(() => undefined);
	// its failure is the cleanup loop's to say: a dump left behind holds the whole database again
	const dropDump = () => remove(a, path);
	await undo.add('temporary dump', { op: 'remove', path });
	ctx.finish.push(dropDump);
	const snapshot = withTags(ctx.snapshots, dbTag(id))!.id;
	emit(`-- dump ${snapshot.slice(0, 8)}`);
	await ctx.restic.call(
		'restic.dump',
		{ repo: ctx.repo!.spec, snapshot, path: `/${filename}`, outFile: path },
		{ timeoutMs: UNLIMITED_MS }
	);

	// Before anything is stopped: with the registry out of reach the database in use goes on
	// (audit 2026-12-23: it was removed first, and neither the new nor the old one came up).
	if (!fake()) await pullWithProgress(a, row.image, emit);

	const dropVolume = (name: string) =>
		a.call('docker.volume.remove', { name }, { timeoutMs: 60_000 }).catch((e: unknown) => {
			if (!notThere(e)) throw new Error(`volume ${name} was not removed: ${errMessage(e)}`);
		});
	if (current) {
		// Set aside under another name, not removed: taking the restore back needs no image and
		// no registry, and brings back the very container that ran. After the record below is the
		// old one again.
		const aside = `${current.containerName}-before-${stamp}`;
		await undo.add('old database', { op: 'db-back', id, name: current.containerName, aside }, () =>
			databaseBack(id, current.containerName, aside, { agent: a, db, emit })
		);
		emit(`-- stop ${current.containerName}`);
		if (fake()) await takeAway(ctx, current.containerName);
		else await stopAside(a, current.containerName, aside);
		ctx.finish.push(async () => {
			await takeAway(ctx, aside);
			if (current.volume !== row.volume) await dropVolume(current.volume);
		});
	}
	const write = {
		table: 'database' as const,
		insert: (r: DatabaseRow) => void db.insert(database).values(r).run(),
		update: (r: DatabaseRow) => void db.update(database).set(r).where(eq(database.id, r.id)).run(),
		remove: (key: string) => void db.delete(database).where(eq(database.id, key)).run()
	};
	await putRow(undo, 'record', write, current, row);
	await undo.add(
		'new database',
		// the volume of the one in use never: a new one only when that one was taken
		{
			op: 'container-remove',
			name: row.containerName,
			...(current?.volume === row.volume ? {} : { volume: row.volume })
		},
		async () => {
			await takeAway(ctx, row.containerName);
			await dropVolume(row.volume);
		}
	);
	await follow(provisionDatabase(row, { db, agent: a, pulled: true }), emit);
	emit('-- load');
	const dump = {
		id: 0,
		databaseId: id,
		path,
		size: 0,
		status: 'ok' as const,
		error: null,
		createdAt: '',
		finishedAt: null
	};
	await follow(restoreDatabase(row, dump, { agent: a, scratch: true }), emit);
	if (!(await answers(row, a))) throw new Error(m.restore_error_no_answer({ name: row.name }));
}

// ---- stacks and containers ---------------------------------------------------------------------
/** What the backup knew about Docker; empty for backups made before it was part of them. */
export function archivedSources(archive: Pick<Archive, 'db' | 'reveal'>): DockerSource[] {
	const value = getSetting('docker_sources_enc', archive.db);
	return value ? parseDockerSources(archive.reveal(value)) : [];
}
type Definition =
	| {
			kind: 'stack';
			name: string;
			dir: string;
			images?: ImagePins;
			/** Journals of 1.51.0: the services that ran. */
			running?: string[];
			/** The containers that ran, by name: each replica on its own. */
			runningContainers?: string[];
	  }
	| {
			kind: 'container';
			name: string;
			spec: ContainerCreateInput;
			imageId?: string;
			imageRef?: string;
			running?: boolean;
	  };
/** What the Docker steps need of a restore: also what the panel's start has. */
type DockerCtx = Pick<RestoreContext, 'a' | 'emit'>;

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

/** The copy of the volumes and folders of a source: its snapshot that is no dump. */
const filesOf = (snapshots: readonly ResticSnapshot[], source: DockerSource) =>
	snapshots.find(
		(s) => s.tags.includes(sourceTag(source)) && !s.tags.some((t) => t.startsWith('service:'))
	);

/**
 * Volumes and databases of a source the backup has nothing of. A database counts when its dump or
 * its own files are there. One lacking both used to be hidden by any other part of the stack: the
 * restore went on and put an empty database in the place of the present one (audit 2026-12-26).
 */
export function missingData(source: DockerSource, snapshots: readonly ResticSnapshot[]): string[] {
	const tag = sourceTag(source);
	const copied = new Set(filesOf(snapshots, source)?.paths ?? []);
	const dumped = source.databases.filter((d) => withTags(snapshots, tag, serviceTag(d.service)));
	const covered = new Set(dumped.flatMap((d) => d.volumes));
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
				return d.volumes.some((v) => lost.has(v)) || folders.some((f) => !copied.has(f));
			})
			.map((d) => d.service)
	];
}

export function dockerBlocked(
	source: DockerSource,
	snapshots: readonly ResticSnapshot[],
	containers: readonly DockerContainer[],
	db: Db = getDb()
): string | null {
	const missing = missingData(source, snapshots);
	if (missing.length) return m.restore_error_no_data_of({ names: missing.join(', ') });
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
 * The stack's file with the images its old containers ran (review: a create from it, then an `up`
 * from the stack's own file, saw another config and made the containers again from the tag). Kept
 * beside the stack's file: that one is never changed, so a cut leaves nothing to put back.
 */
export const oldImagesFile = (images: ImagePins): string => {
	// the same name when the journal is read again, and no name a file of the user has
	const of = createHash('sha256').update(JSON.stringify(images, Object.keys(images).sort()));
	return `.atc-old-images-${of.digest('hex').slice(0, 16)}.yaml`;
};
const fileOf = (d: { images?: ImagePins }) =>
	d.images && Object.keys(d.images).length > 0 ? oldImagesFile(d.images) : STACK_FILE;
const compose = (
	ctx: DockerCtx,
	d: { name: string; dir: string; images?: ImagePins },
	verb: 'up' | 'create' | 'down'
) =>
	ctx.a.call(
		'docker.compose',
		{
			project: d.name,
			dir: d.dir,
			// down finds the containers by their project, whatever file they were made from
			file: verb === 'down' ? STACK_FILE : fileOf(d),
			verb,
			removeVolumes: false
		},
		{
			timeoutMs: 30 * 60_000,
			onEvent: (_e, data) => ctx.emit(String((data as { line?: string }).line ?? ''))
		}
	);
async function create(ctx: DockerCtx, d: Definition): Promise<void> {
	if (d.kind === 'stack') return void (await compose(ctx, d, 'create'));
	for (const name of new Set(['atc', ...d.spec.networks]))
		await ctx.a.call('docker.network.ensure', { name }, { timeoutMs: 60_000 });
	await pullWithProgress(ctx.a, d.spec.image, ctx.emit);
	await placeContainer(d.spec, false, ctx.a);
}
/**
 * The old container as the journal keeps it. Review: its variables (passwords, keys) are not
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
 * Makes the old container or stack again with the very images it ran. Review: by the tag, a tag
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
 * The images it ran at the backup, by digest, brought here before anything is stopped: a tag that
 * moved on since would start another version on the old data. Without the image the restore ends,
 * unless the admin allowed today's image of the tag; a registry that does not answer is no reason to.
 */
async function bringImages(ctx: RestoreContext, pins: ImagePins): Promise<ImagePins> {
	const out: ImagePins = {};
	if (Object.keys(pins).length === 0) return out;
	const images = await listImages();
	for (const [name, pin] of Object.entries(pins)) {
		// review: here under another name (built here, its tag moved on): that one, not the registry
		const here = localImage(images, pin);
		if (here) {
			out[name] = here;
			continue;
		}
		try {
			await pullWithProgress(ctx.a, pin, ctx.emit);
			out[name] = pin;
		} catch (e) {
			// a registry that never had it (an image built here) answers with "access denied"
			const gone =
				/manifest unknown|not found|no such (image|manifest)|pull access denied|repository does not exist/i.test(
					errorText(e)
				);
			if (!gone) throw e;
			if (!ctx.newerImages)
				throw new Error(m.restore_error_image({ name, image: pin }), { cause: e });
			ctx.emit(`-- ${m.restore_note_newer_image({ name, image: pin })}`);
		}
	}
	return out;
}
/** The images of these services are not those of the backup: nothing is started from the file. */
class UnpinnedError extends Error {
	constructor(name: string, services: readonly string[]) {
		super(m.restore_error_unpinned({ name, services: services.join(', ') }));
	}
}
/** The stack's file as it is and with its images pinned. */
async function pinnedText(
	ctx: DockerCtx,
	d: { name: string; dir: string },
	pins: ImagePins
): Promise<{ written: string; pinned: string }> {
	const { content: written } = await ctx.a.call(
		'fs.read',
		{ path: `${d.dir}/${STACK_FILE}`, maxBytes: MAX_COMPOSE_BYTES },
		{ timeoutMs: 20_000 }
	);
	const { yaml: pinned, missed } = pinImages(written, pins);
	// review: a service whose image comes from an anchor or `extends` was left on its tag
	if (missed.length > 0) throw new UnpinnedError(d.name, missed);
	return { written, pinned };
}
/**
 * Whether the stack of the backup can be pinned, asked of the copy of its folder while the present
 * stack still runs. Another failure is no answer (a path only right in its own place): it is asked
 * again before the containers are made.
 */
async function checkPins(
	ctx: DockerCtx,
	d: { name: string; dir: string },
	pins: ImagePins
): Promise<void> {
	if (Object.keys(pins).length === 0) return;
	const { pinned } = await pinnedText(ctx, d, pins);
	// a name of its own, made new: the folder is the user's, and a file of theirs under a fixed name
	// was written over and deleted (review)
	const file = `.atc-pin-check-${randomBytes(6).toString('hex')}.yaml`;
	const path = `${d.dir}/${file}`;
	await ctx.a.call(
		'fs.write',
		{ path, content: pinned, encoding: 'utf8', mode: 0o640, createOnly: true },
		{ timeoutMs: 20_000 }
	);
	try {
		await assertPinned(ctx, d, file, pins);
	} catch (e) {
		if (e instanceof UnpinnedError) throw e;
		log.info({ err: e, stack: d.name }, 'restore: images not checked ahead');
	} finally {
		await ctx.a.call('fs.delete', { paths: [path], recursive: false }, { timeoutMs: 20_000 });
	}
}
/** Creates it with those images; what has none keeps the tag it was written with. */
async function createPinned(ctx: RestoreContext, d: Definition, pins: ImagePins): Promise<void> {
	if (d.kind === 'container') {
		const pin = pins[d.name];
		if (!pin) return create(ctx, d);
		ctx.emit(`-- image ${pin}`);
		// already here: not asked for at the registry again
		for (const name of new Set(['atc', ...d.spec.networks]))
			await ctx.a.call('docker.network.ensure', { name }, { timeoutMs: 60_000 });
		return void (await placeContainer({ ...d.spec, image: pin }, false, ctx.a));
	}
	const { written, pinned } = await pinnedText(ctx, d, pins);
	if (pinned !== written) {
		ctx.emit(
			`-- images pinned: ${Object.entries(pins)
				.map(([k, v]) => `${k} ${v}`)
				.join(', ')}`
		);
		await ctx.a.call(
			'fs.write',
			{
				path: `${d.dir}/${STACK_FILE}`,
				content: pinned,
				encoding: 'utf8',
				mode: 0o640,
				createOnly: false
			},
			{ timeoutMs: 20_000 }
		);
	}
	// also when nothing was written: the image of a service from an `include`d file is not in this
	// one, and it started on its tag unnoticed (review)
	if (Object.keys(pins).length > 0) await assertPinned(ctx, d, STACK_FILE, pins);
	return create(ctx, d);
}
/** Writes the stack's file with its old images pinned next to it (again after a cut: the same). */
async function writeOldImages(ctx: DockerCtx, d: Extract<Definition, { kind: 'stack' }>) {
	const own = (
		await ctx.a.call(
			'fs.read',
			{ path: `${d.dir}/${STACK_FILE}`, maxBytes: MAX_COMPOSE_BYTES },
			{ timeoutMs: 20_000 }
		)
	).content;
	// each by the name it has here (the one it was pulled under, or its id)
	const images = await listImages();
	const named = Object.fromEntries(
		Object.entries(d.images ?? {}).map(([service, image]) => [
			service,
			localImage(images, image) ?? image
		])
	);
	const { yaml, missed } = pinImages(own, named);
	// the old data waits where it is rather than start under another version
	if (missed.length > 0) throw new UnpinnedError(d.name, missed);
	await ctx.a.call(
		'fs.write',
		{
			path: `${d.dir}/${fileOf(d)}`,
			content: yaml,
			encoding: 'utf8',
			mode: 0o640,
			createOnly: false
		},
		{ timeoutMs: 20_000 }
	);
	await assertPinned(ctx, d, fileOf(d), named);
}
/**
 * Compose's own reading of a pinned file: each service it makes must run its pin. Review: a way of
 * writing YAML the line reader does not know (a quoted name, say) would leave a service on its tag.
 */
async function assertPinned(
	ctx: DockerCtx,
	d: Pick<Extract<Definition, { kind: 'stack' }>, 'name' | 'dir'>,
	file: string,
	pins: ImagePins
): Promise<void> {
	const { output } = await ctx.a.call(
		'docker.compose',
		{ project: d.name, dir: d.dir, file, verb: 'config', removeVolumes: false },
		{ timeoutMs: 120_000 }
	);
	const resolved = resolvedImages(output);
	let wrong = notPinned(resolved, pins);
	if (wrong.length > 0) {
		// a tag that names the very image of the pin here starts that image
		const images = await listImages();
		const anew = pullsAnew(output);
		wrong = wrong.filter((s) => anew.has(s) || !sameImage(images, resolved[s], pins[s]));
	}
	if (wrong.length > 0) throw new UnpinnedError(d.name, wrong);
}
/** Whether the name a service asks for and its pin are one image on this server. */
export function sameImage(
	images: readonly { id: string; tags: string[]; digests?: string[] }[],
	ref: string | null | undefined,
	pin: string
): boolean {
	if (!ref) return false;
	const named = images.find((i) => i.tags.some((t) => imageKey(t) === imageKey(ref)));
	// one built here is pinned by its short id already
	const pinned = images.some((i) => i.id === pin) ? pin : localImage(images, pin);
	return (
		named !== undefined &&
		pinned !== null &&
		(named.id === pinned || (named.digests?.includes(pinned) ?? false))
	);
}
/** `nginx`, `library/nginx:latest` and `docker.io/library/nginx:latest` are one name. */
const imageKey = (ref: string): string => {
	const bare = ref.replace(/^docker\.io\//, '').replace(/^library\//, '');
	return bare.slice(bare.lastIndexOf('/') + 1).includes(':') ? bare : `${bare}:latest`;
};
/**
 * How the image `ref` (a `repo@sha256:…` digest, or the `sha256:<64 hex>` id a container names) is
 * named here: the digest itself when an image here has it, else the id (12 hex, as the image list
 * gives it) of the image with that content, whatever its name now; null when none is here.
 * Review: the full id never matched the short ones, and an image built here, whose name moved on,
 * was asked for at a registry that never had it.
 */
export function localImage(
	images: readonly { id: string; digests?: string[] }[],
	ref: string
): string | null {
	if (images.some((i) => i.digests?.includes(ref))) return ref;
	const hash = /sha256:([a-f0-9]{64})$/.exec(ref)?.[1];
	if (!hash) return null;
	const same = images.find(
		(i) =>
			i.id === hash.slice(0, 12) || (i.digests ?? []).some((d) => d.endsWith(`@sha256:${hash}`))
	);
	return same?.id ?? null;
}
/** The image each service of a stack runs: by digest, or by id for one built here. */
async function imagesOf(containers: readonly { id: string }[]): Promise<ImagePins> {
	const out: ImagePins = {};
	for (const c of containers) {
		const d = await inspectContainer(c.id);
		const key = d.labels[SERVICE_LABEL] ?? d.name;
		const image = pinnedRef(d.image, d.imageDigests ?? []) ?? d.imageId;
		if (image && !(key in out)) out[key] = image;
	}
	return out;
}
const errorText = (e: unknown) => errMessage(e);

const start = (ctx: DockerCtx, name: string) =>
	ctx.a.call(
		'docker.container.action',
		{ id: name, action: 'start', timeoutSec: 30 },
		{ timeoutMs: 120_000 }
	);
const up = (ctx: DockerCtx, d: Definition) =>
	d.kind === 'stack' ? compose(ctx, d, 'up') : start(ctx, d.name);
/**
 * Starts what ran before the restore, and only that. Review: a stack stopped on purpose, or a
 * container stopped by hand, was started by a restore that was taken back. A journal written
 * before the state was kept starts everything, as it did then.
 */
async function startOld(ctx: DockerCtx, d: Definition): Promise<void> {
	if (d.kind === 'container') {
		if (d.running === false) return ctx.emit(`-- ${d.name} was stopped: left stopped`);
		return void (await start(ctx, d.name));
	}
	if (!d.running && !d.runningContainers) return void (await up(ctx, d));
	const made = await containersOf(d);
	if (made.length === 0) return;
	// by container (review: replicas of one service, some stopped by hand); 1.51.0 kept services
	const key = (c: DockerContainer) =>
		d.runningContainers ? c.name : (c.labels[SERVICE_LABEL] ?? c.name);
	const ran = new Set(d.runningContainers ?? d.running);
	// all of them ran: as `up` starts them, in the order of their dependencies
	if (made.every((c) => ran.has(key(c)))) return void (await up(ctx, d));
	for (const c of made)
		if (ran.has(key(c))) await start(ctx, c.name);
		else ctx.emit(`-- ${c.name} was stopped: left stopped`);
}
const down = (ctx: DockerCtx, d: Definition) =>
	d.kind === 'stack' ? compose(ctx, d, 'down') : takeAway(ctx, d.name);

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
	// review: only "not there" means not there; an agent that did not answer or a disk that failed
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

async function loadDump(ctx: RestoreContext, d: DockerDatabase, name: string, file: string) {
	const run = (script: string, stdinFile?: string) =>
		ctx.a.call(
			'docker.exec',
			{ id: name, cmd: ['sh', '-c', script], env: [], stdinFile, timeoutMs: UNLIMITED_MS },
			{
				timeoutMs: UNLIMITED_MS,
				onEvent: (e, data) => e === 'log' && ctx.emit(String((data as { line: string }).line))
			}
		);
	await start(ctx, name);
	await until(name, () =>
		run(READY_SCRIPT[d.engine]).then(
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

/**
 * A stack installed from the store comes back as a store app: its record (answers re-encrypted for
 * this server) and, for an own template this server lacks, the template, so it stays updatable. A
 * record already here is kept; the site made at install is linked only while it exists. The steps
 * that take them back are written in the same transaction; the caller awaits `undo.saved()`.
 */
export function putStoreLink(
	ctx: Pick<RestoreContext, 'archive' | 'db' | 'undo'>,
	name: string
): void {
	const { archive, db, undo } = ctx;
	const saved = archive.db.select().from(storeInstall).where(eq(storeInstall.stack, name)).get();
	if (!saved || db.select().from(storeInstall).where(eq(storeInstall.stack, name)).get()) return;
	const own =
		saved.source === 'custom'
			? archive.db.select().from(storeTemplate).where(eq(storeTemplate.id, saved.templateId)).get()
			: undefined;
	db.transaction((tx) => {
		if (own) {
			const added = tx.insert(storeTemplate).values(own).onConflictDoNothing().run().changes;
			if (added) undo.write('record', { op: 'delete', table: 'storeTemplate', key: own.id });
		}
		const siteId =
			saved.siteId && tx.select().from(site).where(eq(site.id, saved.siteId)).get()
				? saved.siteId
				: null;
		tx.insert(storeInstall)
			.values({ ...saved, siteId, valuesEnc: archive.secret(saved.valuesEnc) })
			.run();
		undo.write('record', { op: 'delete', table: 'storeInstall', key: name });
	});
}

export async function restoreDockerItem(ctx: RestoreContext, id: string): Promise<void> {
	const { archive, db, a, undo, emit, stamp } = ctx;
	const source = archivedSources(archive).find((s) => sourceTag(s) === id);
	if (!source) throw new Error(m.restore_error_gone());
	const blocked = dockerBlocked(source, ctx.snapshots, await listContainers(true), db);
	if (blocked) throw new Error(blocked);
	// A volume whose data Docker mounts from elsewhere cannot be set aside and put back like a
	// folder of its own: the files would land under the mount and be covered by it at the first
	// start (audit 2026-12-23: that restore ended as done with the old data in place).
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
				tx.insert(stack)
					.values({ ...row, dir })
					.run();
				undo.write('record', { op: 'delete', table: 'stack', key: name });
			});
		putStoreLink(ctx, name);
		if (name === MAIL_STACK && getSetting('mail', archive.db)) {
			putMailRecords(ctx);
			mailCame = true;
		}
		await undo.saved();
	};
	/**
	 * The mail server is started anew with files made from the records of this server and with this
	 * server's certificate. Part of the restore: one that does not run with them is taken back
	 * (review 2026-12-26: it was a step of the clean-up, whose failure was only a line in the log).
	 */
	const startMail = async () => {
		if (!mailCame) return;
		const on = getMail(db)?.enabled ?? false;
		await follow(switchMail(on, db), emit);
		// not `settledDown`: a mail server that ended without a fault is no helper that did its work
		if (on && !fake()) await until(name, async () => mailRuns(await listContainers(true)));
	};
	if (fake()) {
		if (source.kind === 'stack') {
			await putStack();
			await follow(stackJob({ name, dir, createdAt: '', updatedAt: '' }, 'up'), emit);
			await startMail();
		}
		return;
	}

	// 1. everything out of the repository, on the disk the volumes are on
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
		const snapshot = withTags(ctx.snapshots, tag, serviceTag(d.service));
		if (!snapshot) continue;
		const file = `${work}/${d.service}.sql`;
		emit(`-- dump ${d.service} ${snapshot.id.slice(0, 8)}`);
		await ctx.restic.call(
			'restic.dump',
			{
				repo: ctx.repo!.spec,
				snapshot: snapshot.id,
				path: `/docker/${d.service}.sql`,
				outFile: file
			},
			{ timeoutMs: UNLIMITED_MS }
		);
		dumps.push({ database: d, file });
	}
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
			lacking.push(d.service);
	if (lacking.length)
		throw new Error(m.restore_error_no_data_of({ names: [...new Set(lacking)].join(', ') }));

	const pins = await bringImages(ctx, source.images ?? {});
	if (folder) await checkPins(ctx, { name, dir: folder.at }, pins);

	// 2. the current one goes; its volumes move aside
	const there = await containersOf(source);
	await assertNotShared(there, before);
	const old: Definition | null =
		source.kind === 'stack'
			? currentRow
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

	// 3. the one from the backup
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
		const own = (await containersOf(next)).find((c) =>
			next.kind === 'stack' ? c.labels[SERVICE_LABEL] === d.service : true
		);
		if (!own) throw new Error(m.restore_error_no_answer({ name: d.service }));
		await loadDump(ctx, d, own.name, file);
	}
	await up(ctx, next);
	await until(name, async () => settledDown(await containersOf(next)));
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
	// only the volumes the restore added go. Review: one still waiting for its old data is filled in
	// place, not removed: after a cut in the middle, the old containers made by then use it, and
	// the engine would refuse to remove it
	for (const v of (await volumesOf(source)).keys())
		if (!before.has(v))
			await ctx.a.call('docker.volume.remove', { name: v }, { timeoutMs: 60_000 });
	const old = step.old ? definitionOf(step.old) : null;
	try {
		// a stack is always made to the end: after a cut in the middle some of its containers are
		// there and some not (review), and `compose create` adds only what is missing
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
