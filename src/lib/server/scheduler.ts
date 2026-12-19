// One minute tick for every cron-driven task in the panel (backups, checks, later notifications).
// Tasks register a cron expression and a function; a matched minute runs once even across DST
// repeats, and a task still running from its previous match is skipped with a log line. Minutes
// the tick did not see (the event loop was held, the panel restarted during an update) are caught
// up, up to CATCH_UP_MS back: a task that matched in them runs once, late, instead of not at all.
import { log } from '#lib/server/log.js';
import { cronMatches, minuteKey, parseCron, type Cron } from '#lib/server/cron.js';

type Task = {
	name: string;
	cron: Cron | null;
	expr: string;
	run: () => Promise<unknown>;
	running: boolean;
	lastKey: string | null;
};
const tasks = new Map<string, Task>();
let timer: ReturnType<typeof setTimeout> | null = null;
let lastTick: Date | null = null;
/** How far back missed minutes are looked at. */
export const CATCH_UP_MS = 6 * 3600_000;
const MINUTE = 60_000;

/** Registers or replaces a task; an invalid or empty expression disables it. */
export function schedule(name: string, expr: string, run: () => Promise<unknown>): void {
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
		running: prev?.running ?? false,
		lastKey: prev?.lastKey ?? null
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
		if (!minutes.some((m) => cronMatches(cron, m))) continue;
		t.lastKey = key;
		if (t.running) {
			log.warn({ task: t.name }, 'scheduled task still running, skipped');
			continue;
		}
		t.running = true;
		started.push(t.name);
		void t
			.run()
			.catch((e: unknown) => log.error({ task: t.name, err: e }, 'scheduled task failed'))
			.finally(() => (t.running = false));
	}
	return started;
}

/**
 * Ticks just after each minute starts, timed again every time so it never drifts. `saved` is where
 * the last tick is kept across restarts: the minutes the panel was down are caught up on boot.
 */
export function startScheduler(
	saved: { load: () => Date | null; save: (at: Date) => void } = {
		load: () => null,
		save: () => undefined
	}
): void {
	if (timer) return;
	lastTick = saved.load();
	const next = (): void => {
		timer = setTimeout(
			() => {
				const now = new Date();
				try {
					tick(now, lastTick);
				} finally {
					lastTick = now;
					try {
						saved.save(now);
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
	if (timer) clearTimeout(timer);
	timer = null;
	lastTick = null;
	tasks.clear();
}
