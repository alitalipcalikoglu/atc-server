// The rules of a change on trial that the pages use too: which changes can shut somebody out, and
// how long each area waits. Without the schema library (see undo.ts for the records).

export const UNDO_AREAS = ['ssh', 'firewall'] as const;
export type UndoArea = (typeof UNDO_AREAS)[number];

/** How long a change waits to be kept. SSH has to be tried from a second window first. */
export const UNDO_MINUTES: Record<UndoArea, number> = { ssh: 10, firewall: 5 };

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
