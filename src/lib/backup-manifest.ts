// The list of what one whole backup saved, written into the repository as a small snapshot of its
// own. The panel's database records the same; this one is for when the database is not there (a new
// server, a lost panel). A tag of its own per backup would split restic's retention into groups of
// one (it groups by host and tags), so the list is a snapshot, not a tag on each part.
import { z } from 'zod';

export const MANIFEST_TAG = 'manifest';
/** The name lists written before 1.45.0 have; they are found by their time. */
export const MANIFEST_FILE = 'atc-backup-manifest.json';
/** Enough of an id to tell snapshots apart. */
const SHORT = 16;
/** Most parts a list names (the list goes to restic through a file, not an argument). */
export const MANIFEST_PARTS_MAX = 5000;
/** The largest list read back. */
export const MANIFEST_READ_MAX = 512 * 1024;

/**
 * The file a list is saved as names the file snapshot it is for: a restore finds it by its path,
 * however many backups ran meanwhile. Not a tag: restic's retention groups by tags, and a tag of
 * its own would keep every list forever.
 */
export const manifestFile = (filesId: string): string =>
	`atc-backup-manifest-${filesId.slice(0, SHORT)}.json`;

/** Whether `short` of a list names the snapshot, also by the id it had before a repair. */
const names = (s: { id: string; original?: string }, short: string): boolean =>
	s.id.startsWith(short) || (s.original?.startsWith(short) ?? false);

/** The list of the backup a file snapshot belongs to, among `all`, by its file name. */
export const manifestFor = <T extends { paths: readonly string[]; tags: readonly string[] }>(
	all: readonly T[],
	files: { id: string; original?: string }
): { list: T; path: string } | undefined => {
	for (const id of [files.id, files.original]) {
		const path = id && `/${manifestFile(id)}`;
		const list = path && all.find((s) => s.tags.includes(MANIFEST_TAG) && s.paths.includes(path));
		if (list) return { list, path };
	}
	return undefined;
};

const shortId = z.string().regex(/^[0-9a-f]{8,64}$/);
const manifest = z.object({
	atc: z.literal('backup'),
	v: z.literal(1),
	files: shortId,
	parts: z.array(shortId).max(MANIFEST_PARTS_MAX),
	/**
	 * How the backup went when its list was written (since 1.48.0): a panel without its records
	 * (another server, a lost database) tells a whole backup from one with warnings by this.
	 */
	status: z.enum(['ok', 'warning', 'partial', 'failed']).optional()
});
export type ManifestStatus = NonNullable<z.infer<typeof manifest>['status']>;

/**
 * The list as a restore reads it back; the same checks as on reading, so a list that could not be
 * read (more than MANIFEST_PARTS_MAX parts, larger than MANIFEST_READ_MAX) is never written.
 */
export function manifestText(
	files: string,
	parts: readonly string[],
	status?: ManifestStatus
): string {
	const text = JSON.stringify(
		manifest.parse({
			atc: 'backup',
			v: 1,
			files: files.slice(0, SHORT),
			parts: parts.map((p) => p.slice(0, SHORT)),
			...(status ? { status } : {})
		})
	);
	if (new TextEncoder().encode(text).length > MANIFEST_READ_MAX)
		throw new Error(`the list of parts is larger than ${MANIFEST_READ_MAX} bytes`);
	return text;
}

/** The ids of `all` a manifest names as parts of the backup of `filesId`; null when it names another. */
export function partsInManifest(
	text: string,
	filesId: string,
	all: readonly { id: string; original?: string }[]
): Set<string> | null {
	return manifestParts(text, filesId, all)?.found ?? null;
}

/**
 * The parts a list names, split into those `all` holds and how many it does not (gone, or past the
 * end of a list that was cut); null for a list of another backup or not a list.
 */
export function manifestParts(
	text: string,
	filesId: string,
	all: readonly { id: string; original?: string }[]
): { found: Set<string>; missing: number } | null {
	let data: z.infer<typeof manifest>;
	try {
		data = manifest.parse(JSON.parse(text));
	} catch {
		return null;
	}
	const files = all.find((s) => s.id === filesId) ?? { id: filesId };
	if (!names(files, data.files)) return null;
	const found = new Set(all.filter((s) => data.parts.some((p) => names(s, p))).map((s) => s.id));
	const missing = data.parts.filter((p) => !all.some((s) => names(s, p))).length;
	return { found, missing };
}

/** How the backup went, as its list says; null for a list written before 1.48.0 or unreadable. */
export function manifestStatus(text: string): ManifestStatus | null {
	try {
		return manifest.parse(JSON.parse(text)).status ?? null;
	} catch {
		return null;
	}
}
