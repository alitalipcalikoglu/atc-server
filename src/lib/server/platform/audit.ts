import { AUDIT_ROWS_MAX } from '#lib/maintenance.js';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { deleteInChunks, keepNewest } from '#lib/server/db/chunked.js';
import { auditLog } from '#lib/server/db/schema.js';
import { keepWaiting, leftWaiting, noteWaiting, type WaitingLine } from './audit-waiting.js';
import { publishScopes, scopesOfAction } from './live.js';
import { log } from '#lib/server/log.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

/**
 * The most lines the audit log holds, whatever their age (Settings › Maintenance sets the days).
 * Lines are written for what people do, and some of them by requests nobody signed in for; without
 * a bound the log is a way to fill the disk. The oldest lines go first.
 */
export { AUDIT_ROWS_MAX };
/**
 * What a request without a session can have written (audit-guest.ts), and the most lines the log
 * keeps of each. Anybody on the network causes these, from as many addresses as they have: under
 * the one bound above they pushed out what the administrators did, oldest first, and the log of a
 * break-in could be emptied from outside by guessing passwords.
 */
export const GUEST_ACTIONS = [
	'auth.login.fail',
	'auth.totp.fail',
	'auth.passkey.fail',
	'setup.token.fail',
	'sites.password.fail'
] as const;
export type GuestAction = (typeof GUEST_ACTIONS)[number];
export const AUDIT_GUEST_ROWS_MAX = 50_000;
/** How many lines are written between two looks at the bound. */
const LOOK_EVERY = 500;
const written = new WeakMap<Db, number>();

/** The last line that reached the log server elsewhere (audit-export.ts); null: none is set. */
export const auditSentTo = (database: Db): number | null =>
	getSetting('audit_export_state', database)?.sent ?? null;

/**
 * Brings the log back within its bound; answers how many lines went. The bound holds for lines that
 * still wait for a log server as well, or one that is away for good would fill the disk: those are
 * counted, and told (`audit-export.ts`).
 */
export async function trimAudit(database: Db = getDb(), max = AUDIT_ROWS_MAX): Promise<number> {
	// counted as they go, against what was sent by then: a count before and after took lines for lost
	// that another trim had counted, or that were sent meanwhile
	const going = (ids: number[]): void => {
		const state = getSetting('audit_export_state', database);
		const lost = state ? ids.filter((id) => id > state.sent).length : 0;
		if (state && lost > 0)
			setSetting('audit_export_state', { ...state, lost: (state.lost ?? 0) + lost }, database);
	};
	let gone = await keepNewest(database, auditLog, max, going);
	const guestMax = Math.min(AUDIT_GUEST_ROWS_MAX, Math.max(1, Math.floor(max / 10)));
	for (const action of GUEST_ACTIONS) {
		// read off the index of the action, newest first: nothing is counted
		const edge = database.get<{ id: number }>(
			sql`SELECT id FROM ${auditLog} WHERE action = ${action} ORDER BY id DESC LIMIT 1 OFFSET ${guestMax}`
		);
		if (edge)
			gone += await deleteInChunks(
				database,
				auditLog,
				sql`action = ${action} AND id <= ${edge.id}`,
				{ going }
			);
	}
	if (gone > 0) log.warn({ gone, max }, 'the audit log was over its bound: the oldest lines went');
	return gone;
}

let told: (() => void) | null = null;
/** Who is told of every new line (audit-export.ts). */
export const onAudit = (fn: () => void): void => {
	told = fn;
};

type NewLine = WaitingLine;
/** Lines the database refused, oldest first, with the time they are of; `lost`: how many went. */
const refused = new WeakMap<Db, { lines: NewLine[]; lost: number }>();
/** Past this many the oldest waiting ones go; the journal of the panel has them. */
const WAITING_MAX = 1000;
export const auditRetry = { ms: 30_000 };
/** How many lines are not in the log, those that wait to be written and those that went. */
export function unwrittenAudit(database: Db = getDb()): number {
	const r = refused.get(database);
	return r ? r.lines.length + r.lost : 0;
}

/**
 * Writes one line. It never throws: the line tells of something that has happened, and a database
 * that refuses it does not undo that. Thrown, it made a finished change answer as a failed one, and
 * a job that runs came back without its id. A refused line goes to the journal of the panel, waits in
 * memory and on the disk, and is written as soon as the database takes it, before any newer one.
 */
export function audit(
	actor: string,
	action: string,
	target?: string,
	detail?: Record<string, unknown>,
	ip?: string,
	database?: Db
): void {
	const line: NewLine = {
		at: new Date().toISOString(),
		actor,
		action,
		target: target ?? null,
		detail: detail === undefined ? null : JSON.stringify(detail),
		ip: ip ?? null
	};
	let db: Db | undefined;
	try {
		db = database ?? getDb();
		writeWaiting(db);
		write(line, db);
	} catch (err) {
		log.error({ err, ...line }, 'audit line not written');
		if (db) wait(line, db);
	}
}
function wait(line: NewLine, database: Db): void {
	const r = refused.get(database) ?? { lines: [], lost: 0 };
	if (!refused.has(database)) {
		refused.set(database, r);
		lookAgain(database);
	}
	r.lines.push(line);
	if (r.lines.length <= WAITING_MAX) return onDiskToo.has(database) ? noteWaiting(line) : undefined;
	r.lines.shift();
	r.lost++;
	if (onDiskToo.has(database)) keepWaiting(r.lines);
}
/** Of the panel's own log the lines that wait are on the disk as well (audit-waiting.ts). */
const onDiskToo = new WeakSet<Db>();
type Told = typeof auditLog.target | typeof auditLog.detail | typeof auditLog.ip;
const same = (column: Told, value: string | null) =>
	value === null ? isNull(column) : eq(column, value);
/** Start of the panel: the lines the last run could not write any more, before any new one. */
export function writeLeftAudit(database: Db = getDb()): void {
	onDiskToo.add(database);
	// one that got in just before the panel ended is there already
	const left = leftWaiting();
	const known = (l: WaitingLine): boolean =>
		database
			.select({ id: auditLog.id })
			.from(auditLog)
			.where(
				and(
					eq(auditLog.at, l.at),
					eq(auditLog.actor, l.actor),
					eq(auditLog.action, l.action),
					same(auditLog.target, l.target),
					same(auditLog.detail, l.detail),
					same(auditLog.ip, l.ip)
				)
			)
			.get() !== undefined;
	let lines = left;
	try {
		lines = left.filter((l) => !known(l));
	} catch (err) {
		// better twice than not at all
		log.warn({ err }, 'whether waiting audit lines are written already could not be read');
	}
	if (lines.length === 0) return keepWaiting([]);
	const r = refused.get(database);
	if (r) r.lines.unshift(...lines);
	else {
		refused.set(database, { lines, lost: 0 });
		lookAgain(database);
	}
	writeWaiting(database);
}
function lookAgain(database: Db): void {
	setTimeout(() => {
		try {
			writeWaiting(database);
		} catch {
			lookAgain(database);
		}
	}, auditRetry.ms).unref();
}
/** Writes the lines that wait, in order; throws while the database still refuses. */
function writeWaiting(database: Db): void {
	const r = refused.get(database);
	if (!r) return;
	for (let next = r.lines[0]; next; next = r.lines[0]) {
		// what could not be kept is said in the log itself, before the lines that came after
		if (r.lost > 0)
			write(
				{
					...{ at: next.at, actor: 'panel', action: 'system.audit_lost' },
					detail: JSON.stringify({ lines: r.lost }),
					target: null,
					ip: null
				},
				database
			);
		r.lost = 0;
		write(next, database);
		r.lines.shift();
	}
	refused.delete(database);
	if (onDiskToo.has(database)) keepWaiting([]);
}
function write(line: NewLine, database: Db): void {
	database.insert(auditLog).values(line).run();
	// the first line after a start looks too: the bound holds across restarts
	const count = (written.get(database) ?? LOOK_EVERY - 1) + 1;
	written.set(database, count % LOOK_EVERY);
	if (count % LOOK_EVERY === 0)
		void trimAudit(database).catch((err: unknown) =>
			log.warn({ err }, 'the audit log was not brought within its bound')
		);
	// open pages (other tabs, other admins) show the change without a reload
	publishScopes(scopesOfAction(line.action));
	told?.();
}
