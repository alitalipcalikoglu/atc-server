// Tells the administrator what somebody else in their account would do first: sign in from a place
// never seen, change the password, switch two-step sign-in off, make a key for the API. The audit
// log had all of it, and nobody reads that until something is wrong.
import { and, eq, gte, isNotNull } from 'drizzle-orm';
import { describeUserAgent } from '#lib/server/auth/sessions.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { auditLog, loginAttempt, session, user } from '#lib/server/db/schema.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say, type EventText } from '#lib/server/notify/text.js';
import { sameNetwork } from '#lib/server/platform/network.js';

export const SIGNED_IN = 'auth.login.ok';

/** A notice never stands in the way of what it tells of. */
function tell(work: () => void): void {
	try {
		work();
	} catch (err) {
		log.error({ err }, 'account notice not written');
	}
}

/**
 * Whether the account was never signed in to from there, by its sign-ins, the audit log and the open
 * sessions. The sign-ins go along when the account gets another name (the log does not, and after a
 * new name nothing was known: no notice went out); the log remembers longer.
 * Asked before the new session is made. False when nothing is known yet: the first sign-in of all.
 */
export function newPlace(
	who: { id: number; username: string },
	ip: string,
	db: Db = getDb()
): boolean {
	// what an account of the same name did before this one was made says nothing of it
	const made = db.select({ at: user.createdAt }).from(user).where(eq(user.id, who.id)).get();
	const since = made?.at ?? '';
	const seen = [
		...db
			.selectDistinct({ ip: loginAttempt.ip })
			.from(loginAttempt)
			.where(
				and(
					eq(loginAttempt.username, who.username),
					eq(loginAttempt.ok, true),
					gte(loginAttempt.at, since)
				)
			)
			.all(),
		...db
			.selectDistinct({ ip: auditLog.ip })
			.from(auditLog)
			.where(
				and(
					eq(auditLog.action, SIGNED_IN),
					eq(auditLog.actor, who.username),
					isNotNull(auditLog.ip),
					gte(auditLog.at, since)
				)
			)
			.all(),
		...db.select({ ip: session.ip }).from(session).where(eq(session.userId, who.id)).all()
	].flatMap((r) => r.ip ?? []);
	return seen.length > 0 && !seen.some((known) => sameNetwork(known, ip));
}

export function tellSignIn(
	username: string,
	ip: string,
	userAgent: string | null,
	db: Db = getDb()
): void {
	const d = describeUserAgent(userAgent);
	tell(() =>
		notify(
			'account.signin',
			{
				severity: 'warning',
				title: say('account_signin', { user: username }),
				body: say('account_signin_body', { ip, device: d ?? '?' }),
				data: { user: username, ip }
			},
			{ db }
		)
	);
}

const CHANGES = {
	password: (user: string) => say('account_password', { user }),
	username: (user: string, name: string) => say('account_username', { user, name }),
	twoStepOn: (user: string) => say('account_two_step_on', { user }),
	recoveryCodes: (user: string) => say('account_recovery_codes', { user }),
	twoStepOff: (user: string) => say('account_two_step_off', { user }),
	passkey: (user: string, name: string) => say('account_passkey', { user, name }),
	invited: (user: string, name: string) => say('account_invited', { user, name }),
	admin: (user: string, name: string) => say('account_admin', { user, name }),
	viewer: (user: string, name: string) => say('account_viewer', { user, name }),
	deleted: (user: string, name: string) => say('account_deleted', { user, name }),
	apiKey: (user: string, name: string) => say('account_api_key', { user, name })
} satisfies Record<string, (user: string, name: string) => EventText>;

export function tellAccountChange(
	what: keyof typeof CHANGES,
	username: string,
	ip: string,
	name = '',
	db: Db = getDb()
): void {
	tell(() =>
		notify(
			'account.changed',
			{
				severity: 'warning',
				title: CHANGES[what](username, name),
				body: say('account_changed_body', { ip }),
				data: { user: username, ip, change: what }
			},
			{ db }
		)
	);
}
