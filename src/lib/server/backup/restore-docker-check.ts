// Whether a container or a stack can be brought back out of an opened backup, before anything is
// touched; the page of the backup asks the same.
import * as m from '#lib/paraglide/messages.js';
import type { Archive } from '#lib/server/backup/archive.js';
import {
	type DockerSource,
	dumpName,
	parseDockerSources,
	serviceTag,
	sourceTag
} from '#lib/server/backup/backup-docker.js';
import { filesOf, withTags } from '#lib/server/backup/restore-docker-steps.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { stack } from '#lib/server/db/schema.js';
import type { DockerVolume } from '#lib/server/docker/docker.js';
import { getSetting } from '#lib/server/settings.js';
import type { DockerContainer, ResticSnapshot } from '#lib/shared/agent/ops.js';
import { eq } from 'drizzle-orm';

/** What the backup knew about Docker; empty for backups made before it was part of them. */
export function archivedDocker(
	archive: Pick<Archive, 'db' | 'reveal'>
): ReturnType<typeof parseDockerSources> {
	const value = getSetting('docker_sources_enc', archive.db);
	return value ? parseDockerSources(archive.reveal(value)) : { sources: [], unreadable: 0 };
}
export const archivedSources = (archive: Pick<Archive, 'db' | 'reveal'>): DockerSource[] =>
	archivedDocker(archive).sources;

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
	const paths = filesOf(snapshots, source)?.paths ?? [];
	// a folder that is a link is saved by what lies in it (agent/src/ops/restic.ts)
	const copied = { has: (at: string) => paths.some((p) => p === at || p.startsWith(`${at}/`)) };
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
