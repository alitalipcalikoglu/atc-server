// What changes the mail server, its records or its files does so one after another: an edit, a
// set-up with its taking back, the writing of the files at a start, the forgetting after a removal.
// A restore out of a backup has the mail server to itself: whatever else would change it is refused.
import { AsyncLocalStorage } from 'node:async_hooks';
import { runningJob } from '#lib/server/platform/jobs.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import * as m from '#lib/paraglide/messages.js';

export const MAIL_JOB = 'mail.server';

const turns = oneAtATime();
let held: symbol | null = null;
/** What those are told who want to change something meanwhile. */
let why = (): string => m.mail_error_restoring();
/** Set in all the holder of the mail server does, the jobs it starts included. */
const holder = new AsyncLocalStorage<symbol>();
const beside = new Set<Promise<unknown>>();

/** Whether a restore or the removal, and not this caller, has the mail server now. */
export const mailHeld = (): boolean => held !== null && holder.getStore() !== held;
export function refuseHeldMail(): void {
	if (mailHeld()) throw new Error(why());
}

/** Never wait for a job of the mail server inside a turn: the job takes a turn of its own. */
export const inMailTurn = <T>(work: () => Promise<T>): Promise<T> =>
	turns(() => {
		refuseHeldMail();
		return work();
	});

/** The same for what comes round again by itself: left out while a restore has the mail server. */
export const inMailTurnOrNot = (work: () => Promise<void>): Promise<void> =>
	turns(() => (mailHeld() ? Promise.resolve() : work()));

/** Work on the mail itself that holds up no edit, but every restore: the deletion of a mailbox. */
export async function besideMail<T>(work: () => Promise<T>): Promise<T> {
	refuseHeldMail();
	const going = work();
	beside.add(going);
	try {
		return await going;
	} finally {
		beside.delete(going);
	}
}

/**
 * The mail server for this work alone, once the edit and the deletions under way have ended.
 * `removing`: the work is the job of the mail server that removes it.
 */
export async function holdMail<T>(work: () => Promise<T>, removing = false): Promise<T> {
	if (held !== null && holder.getStore() === held) return work();
	const mine = Symbol('restore');
	await turns(() => {
		refuseHeldMail();
		if (!removing && runningJob(MAIL_JOB)) throw new Error(m.mail_error_busy());
		held = mine;
		why = removing ? () => m.mail_error_removing() : () => m.mail_error_restoring();
		return Promise.resolve();
	});
	try {
		await Promise.allSettled([...beside]);
		return await holder.run(mine, work);
	} finally {
		held = null;
	}
}
