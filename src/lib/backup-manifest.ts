// The list of what one whole backup saved, written into the repository as a small snapshot of its
// own. The panel's database records the same; this one is for when the database is not there (a new
// server, a lost panel). A tag of its own per backup would split restic's retention into groups of
// one (it groups by host and tags), so the list is a snapshot, not a tag on each part.
import { z } from 'zod';

export const MANIFEST_TAG = 'manifest';
export const MANIFEST_FILE = 'atc-backup-manifest.json';
/** Enough of an id to tell snapshots apart; short enough for the list to be one argument. */
const SHORT = 16;
/** The longest list written: it is one argument of the command restic reads it from. */
export const MANIFEST_MAX = 2000;

const shortId = z.string().regex(/^[0-9a-f]{8,64}$/);
const manifest = z.object({
	atc: z.literal('backup'),
	v: z.literal(1),
	files: shortId,
	parts: z.array(shortId).max(500)
});

export const manifestText = (files: string, parts: readonly string[]): string =>
	JSON.stringify({
		atc: 'backup',
		v: 1,
		files: files.slice(0, SHORT),
		parts: parts.map((p) => p.slice(0, SHORT))
	});

/** The ids of `all` a manifest names as parts of the backup of `filesId`; null when it names another. */
export function partsInManifest(
	text: string,
	filesId: string,
	all: readonly { id: string }[]
): Set<string> | null {
	let data: z.infer<typeof manifest>;
	try {
		data = manifest.parse(JSON.parse(text));
	} catch {
		return null;
	}
	if (!filesId.startsWith(data.files)) return null;
	return new Set(all.filter((s) => data.parts.some((p) => s.id.startsWith(p))).map((s) => s.id));
}
