// Changes on trial. A change to SSH or to the firewall that can shut the administrator out is kept
// only when somebody says so within a few minutes; otherwise the server puts the state from before
// it back by itself. The checks before such a change see the server from the inside: a firewall of
// the provider in front of the new SSH port, or a rule that closes the very way the panel is
// reached, they cannot know (audit 2026-12-23: such a change stayed for good).
import { z } from 'zod';

export const UNDO_AREAS = ['ssh', 'firewall'] as const;
export type UndoArea = (typeof UNDO_AREAS)[number];
export const undoArea = z.enum(UNDO_AREAS);

/** How long a change waits to be kept. SSH has to be tried from a second window first. */
export const UNDO_MINUTES: Record<UndoArea, number> = { ssh: 10, firewall: 5 };

/** A change that waits: when the earlier state comes back, and since when it waits. */
export const undoWaiting = z.object({ deadline: z.string(), armedAt: z.string() });
export type UndoWaiting = z.infer<typeof undoWaiting>;
/** The last change nobody kept: when the earlier state was put back, or why it could not be. */
export const undoDone = z.object({
	at: z.string(),
	ok: z.boolean(),
	error: z.string().max(600).optional()
});
export type UndoDone = z.infer<typeof undoDone>;
/** Changes nobody kept that were put back (or could not be), until the panel has said so. */
export const undoneList = z.array(undoDone.extend({ area: undoArea })).max(8);
export type Undone = z.infer<typeof undoneList>[number];
/** What `ssh.config` and `firewall.status` add to their answer; nothing when nothing waits. */
export const undoFields = { undo: undoWaiting.optional(), undone: undoDone.optional() };

type SshAccess = { port: number; permitRootLogin: string; passwordAuthentication: boolean };
/** How much each way of `PermitRootLogin` lets root do; a higher one shuts out nobody a lower let in. */
const ROOT_REACH: Record<string, number> = {
	no: 0,
	'forced-commands-only': 1,
	'prohibit-password': 2,
	'without-password': 2,
	yes: 3
};
function rootTightens(before: string, next: string): boolean {
	if (before === next) return false;
	const [was, is] = [ROOT_REACH[before], ROOT_REACH[next]];
	// a way not known here: taken as one that may shut root out
	return was === undefined || is === undefined || is < was;
}
/**
 * Whether new SSH settings can keep somebody out whom the earlier ones let in: another port, no
 * password any more, less for root. Opening up (a password again, root again) shuts nobody out.
 */
export const sshTightens = (before: SshAccess, next: SshAccess): boolean =>
	next.port !== before.port ||
	(before.passwordAuthentication && !next.passwordAuthentication) ||
	rootTightens(before.permitRootLogin, next.permitRootLogin);

/** A rule of that action refuses somebody when it is added. `limit` lets in, more slowly. */
export const ruleRefuses = (action: string): boolean => /^(deny|reject)\b/i.test(action);
/** A rule of that action lets somebody in, who may be shut out when it goes. */
export const ruleLetsIn = (action: string): boolean => /^(allow|limit)\b/i.test(action);
