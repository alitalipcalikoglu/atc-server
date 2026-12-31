// Lines of the audit log that a request without a session causes: a wrong password, a wrong code, a
// wrong setup token. Anybody on the network can cause them, as often as they like, so an address
// gets a few lines in a quarter of an hour and the rest is counted: one line says how many more
// there were once the quarter is over. Attempts that were refused unseen because their address or
// name is locked are only ever counted.
//
// before: every request to a locked sign-in wrote a line, forced the database to the disk
// and told every open page; a bot that went on trying filled the disk.
import { audit, type GuestAction } from './audit.js';
import { networkOf } from '#lib/server/platform/network.js';
import { getDb, type Db } from '#lib/server/db/index.js';

/** Lines one address may write in one window. */
export const GUEST_LINES = 20;
export const GUEST_WINDOW_MS = 15 * 60_000;
/** Addresses kept count of at once; past it the counts go to one common line. */
export const GUEST_ADDRESSES = 5000;
/** Not an address: what was counted for the addresses there was no room for. */
const OTHERS = '';

type Tally = { since: number; written: number; more: Map<string, number> };
const tallies = new Map<string, Tally>();
let lastLook = 0;

/** By the /64 on IPv6: one device has all of it, and each address of it would get its own lines. */
function tallyOf(address: string, now: number): Tally {
	const ip = address === OTHERS ? OTHERS : networkOf(address);
	const known = tallies.get(ip);
	if (known) return known;
	const key = tallies.size >= GUEST_ADDRESSES && ip !== OTHERS ? OTHERS : ip;
	let tally = tallies.get(key);
	if (!tally) {
		tally = { since: now, written: key === OTHERS ? GUEST_LINES : 0, more: new Map() };
		tallies.set(key, tally);
	}
	return tally;
}

/**
 * Writes the lines of the addresses whose window is over: one for each action that had more than
 * was written, with how many. Looked at as lines arrive (once a minute at most) and by the nightly
 * maintenance; `all` is for a stop of the panel.
 */
export function flushGuests(now = Date.now(), database: Db = getDb(), all = false): number {
	let lines = 0;
	lastLook = now;
	for (const [ip, tally] of tallies) {
		// (one that began later than now: the clock was set back)
		if (!all && now >= tally.since && now - tally.since < GUEST_WINDOW_MS) continue;
		tallies.delete(ip);
		for (const [action, count] of tally.more) {
			audit(
				'unknown',
				action,
				undefined,
				{ count, since: new Date(tally.since).toISOString() },
				ip === OTHERS ? undefined : ip,
				database
			);
			lines++;
		}
	}
	return lines;
}

const look = (now: number, database: Db): void => {
	// (before it: the clock was set back)
	if (now - lastLook >= 60_000 || now < lastLook) flushGuests(now, database);
};

/** A line for something a request without a session did, while its address has lines left. */
export function auditGuest(
	actor: string,
	action: GuestAction,
	detail: Record<string, unknown> | undefined,
	ip: string,
	database: Db = getDb(),
	now = Date.now()
): void {
	look(now, database);
	const tally = tallyOf(ip, now);
	if (tally.written < GUEST_LINES) {
		tally.written++;
		audit(actor, action, undefined, detail, ip, database);
	} else tally.more.set(action, (tally.more.get(action) ?? 0) + 1);
}

/** Counts something that gets no line of its own: `action` names the line that will say how many. */
export function countGuest(
	action: GuestAction,
	ip: string,
	database: Db = getDb(),
	now = Date.now()
): void {
	look(now, database);
	const { more } = tallyOf(ip, now);
	more.set(action, (more.get(action) ?? 0) + 1);
}

/** For tests. */
export function forgetGuests(): void {
	tallies.clear();
	lastLook = 0;
}
