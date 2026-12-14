// One minute tick for every cron-driven task in the panel (backups, checks, later notifications).
// Tasks register a cron expression and a function; a matched minute runs once even across DST
// repeats, and a task still running from its previous match is skipped with a log line.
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
let timer: ReturnType<typeof setInterval> | null = null;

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

/** Runs every task whose cron matches `now` (exported for tests). */
export function tick(now = new Date()): string[] {
	const key = minuteKey(now);
	const started: string[] = [];
	for (const t of tasks.values()) {
		if (!t.cron || t.lastKey === key || !cronMatches(t.cron, now)) continue;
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

export function startScheduler(): void {
	if (timer) return;
	const align = 60_000 - (Date.now() % 60_000) + 500;
	setTimeout(() => {
		tick();
		timer = setInterval(() => tick(), 60_000);
		timer.unref();
	}, align).unref();
}

export function stopScheduler(): void {
	if (timer) clearInterval(timer);
	timer = null;
	tasks.clear();
}
