// The way back of a change of an installed app that has begun, as it stands in the database.
import { z } from 'zod';
import { decryptSecret } from '#lib/server/crypto.js';
import { type ImagePins } from '#lib/server/docker/image-pins.js';
import { type InstallRow } from '#lib/server/store/store.js';
import { webMove } from '#lib/server/store/web-target.js';

/**
 * What an update that has begun needs to be undone: written to the database before anything
 * changes. In memory only, it was lost with a panel that ended half way; the stack stayed with
 * some services new and some old, and the next try took that half-new state for "the previous
 * one".
 */
const updateJournal = z.object({
	version: z.string(),
	compose: z.string(),
	env: z.string(),
	pins: z.custom<ImagePins>((v) => typeof v === 'object' && v !== null),
	at: z.string(),
	/** The file was edited by hand: what comes back stays known as edited. None: before 1.68.11. */
	edited: z.boolean().optional(),
	/** Another address was being set, not a version: the site before, and the one made for it. */
	address: z.object({ siteId: z.string().nullable(), made: z.string().nullable() }).optional(),
	/** Services that come back by their tag, or with one image for all their containers. */
	doubts: z.array(z.string()).optional(),
	/** The sites that lead to another service or port with the new version. */
	web: webMove.optional()
});
export type UpdateJournal = z.infer<typeof updateJournal>;
export const journalOf = (row: Pick<InstallRow, 'pendingUpdate'>): UpdateJournal | null =>
	row.pendingUpdate ? updateJournal.parse(JSON.parse(decryptSecret(row.pendingUpdate))) : null;
