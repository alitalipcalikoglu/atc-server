// Changes on trial. A change to SSH or to the firewall that can shut the administrator out is kept
// only when somebody says so within a few minutes; otherwise the server puts the state from before
// it back by itself. The checks before such a change see the server from the inside: a firewall of
// the provider in front of the new SSH port, or a rule that closes the very way the panel is
// reached, they cannot know (before: such a change stayed for good).
import { z } from 'zod';
import { UNDO_AREAS } from './undo-rules.js';

export const undoArea = z.enum(UNDO_AREAS);

/** A change that waits: when the earlier state comes back, and since when it waits. */
export const undoWaiting = z.object({ deadline: z.string(), armedAt: z.string() });
export type UndoWaiting = z.infer<typeof undoWaiting>;
/** The last change nobody kept: when the earlier state was put back, or why it could not be. */
export const undoDone = z.object({
	at: z.string(),
	ok: z.boolean(),
	error: z.string().max(600).optional(),
	/** Firewall rules that were there and went with the change. */
	gone: z.array(z.string().max(300)).max(20).optional()
});
export type UndoDone = z.infer<typeof undoDone>;
/** Changes nobody kept that were put back (or could not be), until the panel has said so. */
export const undoneList = z.array(undoDone.extend({ area: undoArea })).max(8);
export type Undone = z.infer<typeof undoneList>[number];
/** What `ssh.config` and `firewall.status` add to their answer; nothing when nothing waits. */
export const undoFields = { undo: undoWaiting.optional(), undone: undoDone.optional() };

export * from './undo-rules.js';
