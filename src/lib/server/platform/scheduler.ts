// One minute tick for every cron-driven task in the panel (backups, checks, later notifications).
// Tasks register a cron expression and a function; a matched minute runs once even across DST
// repeats, and a task still running from its previous match is skipped with a log line. Minutes
// the tick did not see (the event loop was held, the panel restarted during an update) are caught
// up, up to CATCH_UP_MS back: a task that matched in them runs once, late, instead of not at all.
// Every run's start and end is written down (a `Ledger`): a run the panel's end cut short is found
// on the next start; a task that is safe to repeat runs again at once, any other is reported.
import { errMessage } from '#lib/shared/error-message.js';
import { log } from '#lib/server/log.js';
import { closedToChanges } from '#lib/server/platform/new-work.js';
import {
	cronMatches,
	minuteKey,
	parseCron,
	skippedMatch,
	type Cron
} from '#lib/server/platform/cron.js';

type Task = {
	name: string;
	cron: Cron | null;
	expr: string;
	run: () => Promise<unknown>;
	lastKey: string | null;
	/** Running it again after a run was cut short does no harm (checks, prunes). */
	rerun: boolean;
	/** See `schedule`. */
	light: boolean;
};

/** Where runs are written down, so a run cut short by the panel's end is known on the next start. */
export type Ledger = {
	/** Several records in one write. */
	together(work: () => void): void;
	started(task: string, at: Date): void;
	finished(task: string, at: Date, error: string | null): void;
	/**
	 * The tasks whose last run never ended, marked as interrupted, with those marked before and not
	 * dealt with yet: a second stop before they were repeated or reported loses none of them.
	 */
	interrupted(): string[];
	/** A run that has not ended for `STUCK_HOURS`: the admin is told; its end mends it. */
	stuck(task: string, since: Date): void;
	/** A task cut short that is not repeated on its own: the admin is told, the run marked failed. */
	cutShort(task: string): void;
};
const noLedger: Ledger = {
	together: (work) => work(),
	started: () => undefined,
	finished: () => undefined,
	interrupted: () => [],
	stuck: () => undefined,
	cutShort: () => undefined
};
let ledger: Ledger = noLedger;
/** Tasks cut short at the last end of the panel, handled once they are registered. */
const cut = new Set<string>();
/**
 * The run in progress per task name. Kept apart from the task: a task registered again while it
 * runs (its settings changed) is a new object, and the run that ends must clear what it set, not
 * leave the new one "running" for good (every later match skipped).
 */
type Run = { since: number; told: boolean };
const active = new Map<string, Run>();
/**
 * A run going on for this long is told. Every later match of its task is skipped while it runs, and
 * a promise that never settled left the task undone with one line in the log for each.
 * Long enough for a first backup of a large server.
 */
export const STUCK_HOURS = 12;
const tasks = new Map<string, Task>();
let timer: ReturnType<typeof setTimeout> | null = null;
let lastTick: Date | null = null;
/**
 * How far back missed minutes are looked at: over a week, so that a server that was off for a
 * weekend makes its nightly backup and its weekly check when it is back, and not a night or a week
 * later. Each task runs once, however many of its turns went by.
 */
export const CATCH_UP_MS = 8 * 24 * 3600_000;
const MINUTE = 60_000;

/** Registers or replaces a task; an invalid or empty expression disables it. */
export function schedule(
	name: string,
	expr: string,
	run: () => Promise<unknown>,
	/**
	 * `rerun: false` for a task whose repeat after a cut-short run could do harm: it is reported
	 * instead. `light` for a small task of every minute: its start and end are written a moment
	 * later, together with the others of that minute (before: each wrote twice, thirty writes a
	 * minute on a server with nothing to do). A stop in between loses only a line about a run the
	 * next minute repeats anyway.
	 */
	{ rerun = true, light = false }: { rerun?: boolean; light?: boolean } = {}
): void {
	let cron: Cron | null = null;
	try {
		cron = expr.trim() ? parseCron(expr) : null;
	} catch (e) {
		log.warn({ task: name, expr, err: (e as Error).message }, 'invalid cron, task disabled');
	}
	const prev = tasks.get(name);
	tasks.set(name, {
		name,
		cron,
		expr,
		run,
		lastKey: prev?.lastKey ?? null,
		rerun,
		light
	});
}

export function unschedule(name: string): void {
	tasks.delete(name);
}

export function scheduledTasks(): { name: string; expr: string; valid: boolean }[] {
	return [...tasks.values()].map((t) => ({ name: t.name, expr: t.expr, valid: t.cron !== null }));
}

/**
 * Runs every task whose cron matches `now`, or any minute after `since` that was not ticked
 * (at most CATCH_UP_MS back); each task once. Exported for tests.
 */
export function tick(now = new Date(), since: Date | null = null): string[] {
	const key = minuteKey(now);
	const minutes: Date[] = [];
	if (since) {
		const from = Math.max(since.getTime(), now.getTime() - CATCH_UP_MS);
		for (
			let m = Math.floor(from / MINUTE) * MINUTE + MINUTE;
			m < now.getTime() - (now.getTime() % MINUTE);
			m += MINUTE
		)
			minutes.push(new Date(m));
	}
	minutes.push(now);
	const started: string[] = [];
	for (const t of tasks.values()) {
		if (!t.cron || t.lastKey === key) continue;
		const cron = t.cron;
		if (!minutes.some((m) => cronMatches(cron, m) || skippedMatch(cron, m))) continue;
		t.lastKey = key;
		if (active.has(t.name)) {
			log.warn({ task: t.name }, 'scheduled task still running, skipped');
			continue;
		}
		begin(t, now);
		started.push(t.name);
	}
	for (const [name, run] of active) {
		if (run.told || now.getTime() - run.since < STUCK_HOURS * 3600_000) continue;
		run.told = true;
		log.warn({ task: name, hours: STUCK_HOURS }, 'scheduled task has not ended');
		note(() => ledger.stuck(name, new Date(run.since)));
	}
	// runs the panel's last end cut short: once their task is registered, repeated or reported
	for (const name of [...cut]) {
		const t = tasks.get(name);
		if (!t) continue;
		cut.delete(name);
		if (!t.rerun) {
			log.warn({ task: name }, 'scheduled task was cut short by the panel stopping');
			note(() => ledger.cutShort(name));
		} else if (!active.has(name)) {
			log.info({ task: name }, 'scheduled task cut short last time, running it again');
			begin(t, now);
			started.push(name);
		}
	}
	return started;
}

/** Writing a run down must never stop the run or the tick. */
function note(fn: () => void): void {
	try {
		fn();
	} catch (e) {
		log.warn({ err: (e as Error).message }, 'scheduled run not written down');
	}
}

/** How long the records of light tasks wait for each other. */
export const LIGHT_WAIT_MS = 5000;
const waiting: (() => void)[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
/** Writes down what light tasks left waiting. Exported for tests. */
export function flushLight(): void {
	if (flushTimer) clearTimeout(flushTimer);
	flushTimer = null;
	const records = waiting.splice(0);
	if (records.length) note(() => ledger.together(() => records.forEach((r) => note(r))));
}
function record(t: Task, fn: () => void): void {
	if (!t.light) return note(fn);
	withLightRecords(fn);
}
/**
 * A small write of every minute that may wait a moment: it goes to the database in the one
 * transaction of the light tasks' records (the scheduler's own stamp, the panel's sample of
 * itself). Each was a transaction of its own, every minute. A stop of the
 * scheduler writes what waits.
 */
export function withLightRecords(fn: () => void): void {
	waiting.push(fn);
	flushTimer ??= setTimeout(flushLight, LIGHT_WAIT_MS).unref();
}

function begin(t: Task, now: Date): void {
	const run: Run = { since: now.getTime(), told: false };
	active.set(t.name, run);
	record(t, () => ledger.started(t.name, now));
	// a task that throws before its first `await` (or is no async function at all) fails like any
	// other: thrown out of here it ended the tick, and out of the timer the panel, at every minute
	// for as long as the cause lasted
	let running: Promise<unknown>;
	try {
		running = Promise.resolve(t.run());
	} catch (e) {
		running = Promise.reject(e instanceof Error ? e : new Error(String(e)));
	}
	void running
		.then(
			() => {
				const at = new Date();
				record(t, () => ledger.finished(t.name, at, null));
			},
			(e: unknown) => {
				log.error({ task: t.name, err: e }, 'scheduled task failed');
				const at = new Date();
				record(t, () => ledger.finished(t.name, at, errMessage(e)));
			}
		)
		.finally(() => {
			if (active.get(t.name) === run) active.delete(t.name);
		});
}

/**
 * Ticks just after each minute starts, timed again every time so it never drifts. `saved` is where
 * the last tick is kept across restarts: the minutes the panel was down are caught up on boot.
 */
export function startScheduler(
	saved: { load: () => Date | null; save: (at: Date) => void } = {
		load: () => null,
		save: () => undefined
	},
	runs: Ledger = noLedger
): void {
	if (timer) return;
	ledger = runs;
	lastTick = saved.load();
	try {
		for (const name of ledger.interrupted()) cut.add(name);
	} catch (e) {
		log.warn({ err: (e as Error).message }, 'interrupted scheduled runs not read');
	}
	const next = (): void => {
		timer = setTimeout(
			() => {
				// what falls due during an update, also one this panel did not start, is caught up after it
				if (closedToChanges()) return next();
				const now = new Date();
				try {
					tick(now, lastTick);
				} catch (e) {
					// nothing thrown in a tick may leave the timer: the next minute is tried as usual
					log.error({ err: e }, 'scheduler tick failed');
				} finally {
					lastTick = now;
					try {
						// with the records of this minute's light tasks, in their one write
						withLightRecords(() => saved.save(now));
					} catch (e) {
						log.warn({ err: (e as Error).message }, 'scheduler tick not saved');
					}
					next();
				}
			},
			MINUTE - (Date.now() % MINUTE) + 500
		);
		timer.unref();
	};
	next();
}

export function stopScheduler(): void {
	flushLight();
	if (timer) clearTimeout(timer);
	timer = null;
	lastTick = null;
	tasks.clear();
	cut.clear();
	active.clear();
	ledger = noLedger;
}
