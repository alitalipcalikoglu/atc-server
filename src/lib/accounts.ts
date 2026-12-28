// What Settings › Users shows of an account and of an open invitation.
import type { Role } from './access.js';

export type AccountView = {
	id: number;
	username: string;
	role: Role;
	totpEnabled: boolean;
	createdAt: string;
	/** Null: never signed in, or every session of it has ended. */
	lastSeenAt: string | null;
	/** Open sign-ins. */
	sessions: number;
};
export type InviteView = { id: string; username: string; role: Role; expiresAt: string };

/** The link of an invitation. What follows `#` never leaves the browser: no log and no other site sees it. */
export const inviteLink = (origin: string, username: string, token: string): string =>
	`${origin}/invite#${username}:${token}`;

export function readInvite(hash: string): { username: string; token: string } | null {
	const [, username, token] = /^#([a-z0-9_.-]{3,32}):([\w-]{43})$/.exec(hash) ?? [];
	return username && token ? { username, token } : null;
}
